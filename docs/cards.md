# Копирование карточек с МП (WB → Kaspi)

Раздел сайта `/cards` (кнопка «📋 Копирование карточек с МП»). Код: `vercel-site/public/gb-cards.js` (UI), `vercel-site/lib/cards/*` (сервер, `module=cards` в `api/data.js`).

- WB: `card.json` с basket-NN (номер ищется перебором 01…80 и кэшируется по vol), фото `images/big/{i}.webp` (до 10), цена — `card.wb.ru` v4/v2 (необязательно).
- Kaspi: категории, атрибуты и значения справочников (кэш 24 ч), импорт `POST /shop/api/products/import`, статус `GET /shop/api/products/import?i=` и `/import/result?i=`. Токен — `KASPI_API_TOKEN`, только на сервере.
- Фото: WB webp → JPG (sharp, q90, ≤2000px) → Vercel Blob (`BLOB_READ_WRITE_TOKEN`). Без Blob фото отдаются публичным конвертером `/api/data?module=cards&op=img&u=…` (только wbbasket.ru).
- AI: Vercel AI Gateway (`AI_GATEWAY_API_KEY` или OIDC), модель `CARDS_AI_MODEL` (по умолчанию `anthropic/claude-sonnet-5.5`). Без AI — подбор по ключевым словам.
- Хранение: скрытый лист `GB_Cards` в таблице GRANTS BOOK (как у остальных разделов).
- Cron каждые 15 мин: статусы карточек «На проверке Kaspi».
- После «Опубликован» — кнопка «Добавить в прайс Kaspi»: строка в «Прайс KASPI» (A–I значения, формулы J–Q копируются из строки выше, W=2) только после подтверждения, затем проверка SKU в XML `grants-book-kaspi.vercel.app/api/kaspi`.
