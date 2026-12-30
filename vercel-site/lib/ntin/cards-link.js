'use strict';

// Связка «Копирование карточек WB → Kaspi» ↔ «🏷 NTIN / Штрихкоды».
//   черновик создан        → поиск в НКТ (ISBN / штрихкод → название), результат хранится в карточке: card.nkt
//   карточка опубликована  → cron раздела NTIN переносит найденный NTIN в свои записи (adopt) и пишет его в Kaspi,
//                            когда товар появился в кабинете.
// До публикации записей в разделе NTIN нет: артикул черновика ещё можно поменять, а товара в Kaspi не существует.

const { updateList } = require('../cards/update');
const isbnLib = require('../cards/isbn');
const codes = require('./codes');

const SEARCH_AGE_MS = 14 * 86_400_000; // опубликованные раньше без card.nkt cron сам не ищет
const SEARCH_PER_RUN = 8;
const MAX_TRIES = 3;

function bad(message) {
  return Object.assign(new Error(message), { code: 'bad_request', status: 400 });
}

const option = (options, re) => {
  const o = (Array.isArray(options) ? options : []).find((x) => re.test(String((x && x.name) || '')));
  return o ? String(o.value || '').trim() : '';
};

// Карточка → запись для поиска. ISBN берётся только с WB или введённый вручную: сгенерированный (978-601…) не настоящий,
// а найденный по названию в Google Books может быть от другого издания.
function toRecord(card, code = '') {
  const wb = card.wb || {};
  const own = ['wb', 'manual'].includes(card.isbnSource) ? codes.toEan13(card.isbn) : '';
  return {
    sku: card.sku || '',
    name: card.title || wb.title || '',
    title: card.title || wb.title || '',
    author: isbnLib.authorFrom(wb.options),
    publisher: option(wb.options, /издательств/i) || card.brand || '',
    language: option(wb.options, /^язык/i),
    country: option(wb.options, /страна производ|^страна/i),
    isbn: code || own,
    isbnSource: own ? card.isbnSource : '',
    isBook: isbnLib.isBookWb(wb) || /^WBBOOK/i.test(card.sku || ''),
    images: (card.images || []).slice(0, 1),
    photo: (card.images || [])[0] || '',
    status: 'no_barcode',
    enrichedAt: Date.now(), // данные уже есть — не ходить за ними в Kaspi и WB
  };
}

// Несколько похожих → сам привязывается тот, у кого выше схожесть (при равной — совпал автор, затем порядок НКТ).
// Сам — только от 60 %: «Нужен выбор» в разделе NTIN начинается с 50 % (match.MIN_SCORE), но кандидат 50–59 %
// у новой карточки остаётся на выбор, а не уходит в Kaspi автоматически.
const AUTO_PICK_MIN = 0.6;
function pickBest(nkt) {
  if (!nkt || nkt.status !== 'need_choice') return nkt;
  const score = (c) => (c.score == null ? -1 : Number(c.score) || 0);
  const best = (nkt.candidates || []).filter((c) => c && codes.validNtin(c.ntin) && score(c) >= AUTO_PICK_MIN)
    .sort((a, b) => score(b) - score(a) || (b.authorOk === true) - (a.authorOk === true))[0];
  if (!best) return nkt;
  return { ...nkt, status: 'found', ntin: best.ntin, name: best.name || '', url: best.url || '', source: 'best', score: best.score == null ? null : best.score, error: '' };
}

// Результат поиска → то, что хранится в карточке.
function fromRecord(rec, tries = 0) {
  return pickBest({
    status: ['found', 'need_choice', 'not_in_nkt'].includes(rec.status) ? rec.status : 'error',
    ntin: rec.status === 'found' ? rec.ntin : '',
    name: rec.status === 'found' ? rec.ntinName || '' : '',
    url: rec.status === 'found' ? rec.ntinUrl || '' : '',
    source: rec.matchSource || '',
    score: rec.matchScore == null ? null : rec.matchScore,
    candidates: (rec.candidates && rec.candidates.length ? rec.candidates : rec.autoCandidates || []).slice(0, 6),
    error: rec.lastError || '',
    tries: tries + 1,
    at: Date.now(),
  });
}

function createCardsLink({ store, search }) {
  const all = async () => {
    const list = await store.getValue('cards', [], { fresh: true });
    return Array.isArray(list) ? list : [];
  };

  async function patch(id, fn) {
    return updateList(store, 'cards', (list) => {
      const c = list.find((x) => x.id === id);
      if (c) fn(c);
      return c || null;
    });
  }

  // Поиск для одной карточки. code — штрихкод, введённый вручную (для товаров, у которых на WB его нет).
  async function find({ id, code = '' }) {
    const card = (await all()).find((c) => c.id === id);
    if (!card) throw bad('Карточка не найдена');
    let gtin = '';
    if (String(code || '').trim()) {
      gtin = codes.toEan13(code);
      if (!gtin) throw bad('Штрихкод — 13 цифр с правильной контрольной цифрой');
    }
    const before = card.nkt || null;
    const nkt = fromRecord(await search(toRecord(card, gtin)), (before && before.tries) || 0);
    if (gtin) nkt.code = gtin;
    const saved = await patch(id, (c) => {
      // пока шёл поиск, NTIN могли выбрать вручную — не затираем
      if (c.nkt && c.nkt.source === 'manual' && c.nkt.at !== (before && before.at)) return;
      c.nkt = nkt;
    });
    if (!saved) throw bad('Карточка не найдена');
    return { nkt: saved.nkt, sku: saved.sku };
  }

  async function choose({ id, ntin }) {
    const value = String(ntin || '').replace(/\s+/g, '');
    if (!codes.validNtin(value)) throw bad('NTIN — 13 цифр с правильной контрольной цифрой');
    const saved = await patch(id, (c) => {
      const was = c.nkt || {};
      const cand = (was.candidates || []).find((x) => x.ntin === value);
      c.nkt = { ...was, status: 'found', ntin: value, name: cand ? cand.name || '' : '', url: cand ? cand.url || '' : '', source: 'manual', score: cand && cand.score != null ? cand.score : null, error: '', at: Date.now(), adoptedAt: 0 };
    });
    if (!saved) throw bad('Карточка не найдена');
    return { nkt: saved.nkt, sku: saved.sku };
  }

  // Cron: недавно опубликованные карточки, которые ещё не искали (или поиск упал).
  async function searchMissing({ hasTime = () => true, skip = () => false } = {}) {
    const now = Date.now();
    const due = (await all()).filter((c) => c.status === 'published' && c.sku && !skip(c.sku) && now - (c.publishedAt || 0) < SEARCH_AGE_MS
      && (!c.nkt || (c.nkt.status === 'error' && (c.nkt.tries || 0) < MAX_TRIES))).slice(0, SEARCH_PER_RUN);
    let done = 0;
    for (const c of due) {
      if (!hasTime()) break;
      try { await find({ id: c.id }); done += 1; } catch (error) { console.warn('[NTIN] карточка', c.sku, error.message); }
    }
    return done;
  }

  // Опубликованные карточки с найденным NTIN, которые раздел NTIN ещё не забрал.
  async function ready() {
    let cards = await all();
    // карточки, найденные до автовыбора и ждущие «Это мой товар»
    if (cards.some((c) => pickBest(c.nkt) !== c.nkt)) {
      await updateList(store, 'cards', (list) => { for (const c of list) if (c.nkt) c.nkt = pickBest(c.nkt); });
      cards = await all();
    }
    return cards.filter((c) => c.status === 'published' && c.sku && c.nkt && c.nkt.status === 'found' && codes.validNtin(c.nkt.ntin) && !c.nkt.adoptedAt);
  }

  async function markAdopted(cards) {
    if (!cards.length) return;
    const ntins = new Map(cards.map((c) => [c.id, c.nkt.ntin]));
    await updateList(store, 'cards', (list) => {
      for (const c of list) if (c.nkt && ntins.has(c.id) && c.nkt.ntin === ntins.get(c.id)) c.nkt.adoptedAt = Date.now();
    });
  }

  return { choose, find, markAdopted, ready, searchMissing };
}

module.exports = { createCardsLink, fromRecord, pickBest, toRecord };
