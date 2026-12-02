# kaspi-xml-proxy

Исходники отдельного Vercel-проекта **grants-book-kaspi**, который отдаёт XML-прайс для Kaspi:
<https://grants-book-kaspi.vercel.app/api/kaspi>

Эта папка **не входит** в сборку grants-book-kaspi-assistant (тот собирает только `vercel-site/`)
и не деплоится автоматически. Она лежит здесь, чтобы код не потерялся и чтобы деплой
с любой машины не откатил подмену цен из «Демпинга».

## Что делает `/api/kaspi`

1. Загружает XML из Apps Script (`APPS_SCRIPT_URL`), проверяет `</kaspi_catalog>` и ≥ 4000 офферов,
   иначе отвечает 503.
2. Запрашивает фид демпинга `DEMPING_FEED_URL`
   (по умолчанию `https://grants-book-kaspi-assistant.vercel.app/api/demping?op=feed`)
   с заголовком `Authorization: Bearer $DEMPING_FEED_SECRET`, таймаут 3 с.
3. Только при `mode === "live"` подменяет `<price>` (и все `<cityprice>`, если есть `<cityprices>`)
   в офферах из `prices`. Цена должна быть целым числом больше 0 и попадать в 50–150% от каждой текущей
   цены оффера, иначе артикул пропускается и пишется в лог `[DEMPING] skip …`.
4. Любая ошибка фида или несовпадение числа офферов после подмены → исходный XML без изменений.

Формат фида: `{ "mode": "live", "prices": { "SKU": 1990 } }` или
`{ "mode": "live", "prices": [ { "sku": "SKU", "price": 1990 } ] }`.

Заголовки ответа: `X-Kaspi-Offers`, `X-Demping-Applied`, `X-Demping-Status: ok | skipped | error`.

## Переменные окружения (Vercel → grants-book-kaspi)

| Переменная | Обязательна | Назначение |
|---|---|---|
| `APPS_SCRIPT_URL` | да | Apps Script web app, источник XML |
| `DEMPING_FEED_SECRET` | да, для демпинга | то же значение, что в grants-book-kaspi-assistant |
| `DEMPING_FEED_URL` | нет | адрес фида, если отличается от адреса по умолчанию |

## Тесты

```bash
cd kaspi-xml-proxy && npm test
```

## Деплой (Vercel CLI, без Git)

```bash
cd kaspi-xml-proxy
mkdir -p .vercel
printf '%s\n' '{"orgId":"team_Dx3XUvYUtwzMyAED4jd8Cusl","projectId":"prj_LqzUwF1KTrv2uMtWbLBRYFs8T81n"}' > .vercel/project.json
npx vercel deploy --prod
```

`.vercel/` не коммитить. После деплоя проверить заголовки и число офферов:

```bash
curl -sS -D - -o /dev/null https://grants-book-kaspi.vercel.app/api/kaspi | grep -i -E '^x-(kaspi|demping)'
```

В текущем прод-деплое есть ещё старые файлы, которые функция не использует: `lib/stock*.js`,
`test/stock.test.js`, `*.bak`, `README_DEPLOY.txt`. Деплой из этой папки их не перенесёт,
на работу `/api/kaspi` это не влияет.
