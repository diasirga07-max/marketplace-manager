# «Приёмка заказов»

Раздел сайта (`vercel-site/public/gb-priemka.js`, пункт меню «📥 Приёмка заказов» в группе «Заказы»):
предзаказы Kaspi Доставки, которые ждут товар, по дням **планируемой даты прибытия**.

## Данные (сервер, только чтение)

`/api/data?module=priemka` — за кодом доступа (`lib/priemka/`):

- `op=list[&force=1]` — дни: просрочено / сегодня / дальше, количество и сумма заказов.
- `op=day&day=YYYY-MM-DD|overdue|undated` — заказы дня с товарами и сводка «что должно прийти».

Ждёт товар = `preOrder`, `state=KASPI_DELIVERY`, `status=ACCEPTED_BY_MERCHANT`, без накладной и без
передачи курьеру. Kaspi Shop API не отдаёт «Планируемую дату прибытия», поэтому она читается из кабинета
через воркер: `POST /orders/arrival {codes}` → `orderDetail.delivery.plannedPointDeliveryDate` (GraphQL
кабинета `getOrderDetails`). Кэш — 5 минут, «Обновить» читает заново. `op=arrivals` отдаёт те же даты
разделу «Даты принятия».

Если воркер не ответил, дата расчётная — день перед `kaspiDelivery.courierTransmissionPlanningDate`, раздел
показывает предупреждение и «≈». Перед праздниками расчёт неверен: заказ 1197911260 — прибытие 28 дек,
передача 12 янв.

## Перенос даты прибытия

Основной путь — **без расширения, через сайт**: `POST /api/data?module=priemka&op=dates {codes}` и
`op=postpone {code, days, date}` (за кодом доступа) → воркер входа в кабинет `kaspi-cabinet-worker`
(`KASPI_WORKER_URL`, `Authorization: Bearer <секрет>`) → `POST /postpone/dates` и `POST /postpone` →
`src/postpone.js` выполняет запросы внутри открытой страницы kaspi.kz/mc (`page.evaluate`).
Работает с компьютера и с телефона. Пока на Vercel нет `KASPI_WORKER_URL`, раздел показывает,
как подключить воркер, и может работать через расширение (ниже).

### Через расширение 1.6.0+ (запасной путь)

В Kaspi Shop API переноса нет. Кнопка «Изменить» в карточке заказа кабинета вызывает внутренний API:

- `GET https://mc.shop.kaspi.kz/mc/api/order/postpone/availableDates/<код>?_m=<merchantUid>` →
  `{"1":"2026-12-14T18:59:50.000+00:00", …}` — ключ = на сколько дней, `{}` = переносить нельзя.
- `POST https://mc.shop.kaspi.kz/mc/api/order/postpone/<код>?days=<N>&_m=<merchantUid>`

Заголовок `X-Auth-Version: 3`, куки сессии кабинета (`withCredentials`), `merchantUid` — из
`localStorage` страницы kaspi.kz. Поэтому запросы делает расширение (`chrome-extension/kaspi-date/kaspi-postpone.js`)
в мире страницы вкладки kaspi.kz/mc (`chrome.scripting.executeScript`, `world: 'MAIN'`).

Канал сайт → расширение: `gb-priemka.js` пишет `<html data-gb-kaspi-req='{"id","op",…}'>`,
`grants-bridge.js` передаёт в background, ответ — `data-gb-kaspi-res='{"id",…}'`.
Перед записью расширение ещё раз читает список дат и не пишет, если Kaspi его изменил.
