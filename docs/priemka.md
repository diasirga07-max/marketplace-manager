# «Приёмка заказов»

Раздел сайта (`vercel-site/public/gb-priemka.js`, пункт меню «📥 Приёмка заказов» в группе «Заказы»):
предзаказы Kaspi Доставки, которые ждут товар, по дням **планируемой даты прибытия**.

## Данные (сервер, только чтение)

`/api/data?module=priemka` — за кодом доступа (`lib/priemka/`):

- `op=list[&force=1]` — дни: просрочено / сегодня / дальше, количество и сумма заказов.
- `op=day&day=YYYY-MM-DD|overdue|undated` — заказы дня с товарами и сводка «что должно прийти».

Ждёт товар = `preOrder`, `state=KASPI_DELIVERY`, `status=ACCEPTED_BY_MERCHANT`, без накладной и без
передачи курьеру. Kaspi Shop API не отдаёт «Планируемую дату прибытия» отдельным полем: это день перед
`kaspiDelivery.courierTransmissionPlanningDate` (Алматы). Проверено на заказе 1167905152 (передача
14 дек 20:00 → прибытие 13 дек, как в кабинете).

## Перенос даты прибытия (расширение 1.6.0+)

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
