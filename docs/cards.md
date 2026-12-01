# Копирование карточек с МП (WB → Kaspi)

Раздел сайта `/cards` (кнопка «📋 Копирование карточек с МП»). Код: `vercel-site/public/gb-cards.js` (UI), `vercel-site/lib/cards/*` (сервер, `module=cards` в `api/data.js`).

- WB: `card.json` с basket-NN (номер ищется перебором 01…80 и кэшируется по vol), фото `images/big/{i}.webp` (до 10), цена — `card.wb.ru` v4/v2 (необязательно).
- Kaspi: категории, атрибуты и значения справочников (кэш 24 ч), импорт `POST /shop/api/products/import`, статус `GET /shop/api/products/import?i=` и `/import/result?i=`. Токен — `KASPI_API_TOKEN`, только на сервере.
- Фото: WB webp → JPG (sharp, q90, ≤2000px) → Vercel Blob (`BLOB_READ_WRITE_TOKEN`). Без Blob фото отдаются публичным конвертером `/api/data?module=cards&op=img&u=…` (только wbbasket.ru).
- AI: Google Gemini API (`GEMINI_API_KEY`), самая дешёвая Flash-Lite (`GEMINI_MODEL` переопределяет; при 404 берётся следующая: 3.5 → 3.1 → 2.5). Без ключа/при лимите — «AI недоступен», перенос с WB и подбор по ключевым словам работают.
- Хранение: Vercel Blob (`lib/cards/blob-store.js`), лист `GB_Cards` — фоновая копия для истории.
- Авторское право (настройки раздела, ⚙): текстовый блок в конце каждого описания (один раз) и лист-картинка всегда последним фото (с WB не больше 9). По умолчанию — `public/cards-copyright.jpg`.
- Подписи характеристик и значений — по-русски: название Kaspi → словарь (`lib/cards/mapping.js`) → перевод Gemini (кэш в Blob, ключ `labels`). В Kaspi уходят исходные коды.
- Cron каждые 15 мин: статусы карточек «На проверке Kaspi».
- После «Опубликован» — кнопка «Добавить в прайс Kaspi»: строка в «Прайс KASPI» (A–I значения, формулы J–Q копируются из строки выше, W=2) только после подтверждения, затем проверка SKU в XML `grants-book-kaspi.vercel.app/api/kaspi`.
