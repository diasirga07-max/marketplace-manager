'use strict';

// Copyright notice for every card (section settings, editable):
//  • a bilingual text block always at the end of the description (exactly once);
//  • a copyright sheet image always as the LAST photo (Kaspi gets at most 9 product photos + the sheet = 10).

const DEFAULT_TEXT = 'Тауар карточкасындағы суреттер авторлық құқықпен қорғалған. Суреттерді құқық иесінің рұқсатынсыз көшіруге, таратуға және пайдалануға тыйым салынады.\n'
  + 'Изображения в карточке товара защищены авторским правом. Копирование, распространение и использование изображений без разрешения правообладателя запрещено.';
// ?v= changes when the default sheet image changes, so browsers and Kaspi do not reuse a cached copy.
const DEFAULT_IMAGE_PATH = '/cards-copyright.jpg?v=2';
const MAX_PHOTOS = 9; // + the copyright sheet = 10

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Regex for a text block that tolerates any whitespace/line breaks between words.
function blockRe(text) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean).map(escapeRe);
  return words.length ? new RegExp(words.join('\\s+'), 'g') : null;
}

// Every known variant of the block (current + earlier texts from settings) is removed,
// then the current text is appended once, separated by an empty line.
function stripBlock(description, texts) {
  let d = String(description || '');
  for (const t of texts) {
    const re = blockRe(t);
    if (re) d = d.replace(re, '');
    // also each line of a multi-line block separately (when someone kept only one language)
    for (const line of String(t || '').split('\n')) {
      const lr = line.trim().length > 40 ? blockRe(line) : null;
      if (lr) d = d.replace(lr, '');
    }
  }
  return d.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Kaspi descriptions: at most 250 words in total (description + the copyright block).
const MAX_WORDS = 250;

function countWords(text) {
  return (String(text || '').match(/[^\s]+/g) || []).length;
}

// Cuts a text to `max` words, preferably at the end of a sentence; keeps paragraphs.
function limitWords(text, max = MAX_WORDS) {
  const s = String(text || '').trim();
  if (countWords(s) <= max) return s;
  const re = /[^\s]+/g;
  let m; let n = 0; let end = 0;
  while ((m = re.exec(s)) && n < max) { n += 1; end = m.index + m[0].length; }
  let cut = s.slice(0, end);
  const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '), cut.lastIndexOf('.\n'), cut.lastIndexOf('!\n'), cut.lastIndexOf('?\n'));
  if (lastStop > cut.length * 0.6) cut = cut.slice(0, lastStop + 1);
  else if (/[.!?…]$/.test(cut)) cut = cut.trim();
  else cut = `${cut.replace(/[,;:—–-]+$/, '').trim()}…`;
  return cut.trim();
}

function applyBlock(description, settings) {
  const text = String((settings && settings.copyrightText) || DEFAULT_TEXT).trim();
  const known = [text, DEFAULT_TEXT, ...((settings && settings.previousTexts) || [])];
  const body = limitWords(stripBlock(description, known), Math.max(20, MAX_WORDS - countWords(text)));
  return body ? `${body}\n\n${text}` : text;
}

function sheetUrl(settings, origin) {
  return (settings && settings.copyrightImage) || `${origin}${DEFAULT_IMAGE_PATH}`;
}

// Product photos without the sheet. All of them are kept on the draft (every WB photo is copied,
// the user deletes the extra ones); Kaspi gets at most MAX_PHOTOS — checked before publishing.
function productPhotos(images, settings) {
  const sheet = settings && settings.copyrightImage;
  return (Array.isArray(images) ? images : []).filter((u) => u && u !== sheet && !String(u).includes('/cards-copyright.jpg'));
}

module.exports = {
  MAX_WORDS, countWords, limitWords, DEFAULT_IMAGE_PATH, DEFAULT_TEXT, MAX_PHOTOS, applyBlock, productPhotos, sheetUrl, stripBlock };
