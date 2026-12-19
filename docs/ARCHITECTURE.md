# Карта проекта Kyko

Обзор для нового разработчика и для ИИ-агента: из чего состоит Kyko, с какими внешними системами
он говорит, как проходят данные, как собрать, проверить, задеплоить и выпустить приложение.
Подробные правила бизнес-логики (цены, склад, поставщики, возвраты) — в [CLAUDE.md](../CLAUDE.md)
и [README.md](../README.md); здесь карта и ссылки на них. Машиночитаемая версия этого графа —
[knowledge-graph.json](knowledge-graph.json) (узлы и связи с путями к файлам).

Секретов здесь нет и быть не должно: только имена переменных окружения и где они задаются.

## 1. Одним абзацем

Kyko — магазин парфюмерии в Казахстане (розница, опт, крупный опт) на домене **kyko.kz**. Один
бэкенд **FastAPI + PostgreSQL** отдаёт API; сайт **Next.js** (витрина и админка `/admin`) —
единственный origin для браузера и прокси `/api`, `/media` к бэкенду; мобильное приложение
**Expo** (iOS `kz.kyko.shop`, Android `kz.kyko.parfums`) ходит в тот же API через сайт. Всё живёт на одном
**VPS в Казахстане** (Docker Compose: PostgreSQL + all-in-one образ + Caddy с HTTPS), куда
**GitHub Actions** деплоит `main` после зелёного CI. Заказы, оплата и доставка договариваются в
**WhatsApp**.

## 2. Граф системы

```mermaid
flowchart LR
  subgraph clients["Клиенты"]
    browser["Браузер<br/>покупатель / владелец"]
    app["Приложение Expo<br/>iOS + Android<br/>mobile/"]
  end

  subgraph vps["VPS в Казахстане · deploy/vps/compose.yml"]
    caddy["Caddy<br/>HTTPS, kyko.kz,<br/>www → kyko.kz,<br/>заголовки безопасности"]
    subgraph allinone["all-in-one образ · Dockerfile + deploy/start.sh"]
      next["Next.js 16<br/>витрина + /admin<br/>frontend/"]
      api["FastAPI<br/>/api/*<br/>backend/app/"]
    end
    pg[("PostgreSQL 16")]
    media[("том media<br/>фото без R2")]
    backup["backup.sh<br/>cron 03:15"]
    decants["decants-nightly.sh<br/>systemd timer 03:50"]
  end

  subgraph ext["Внешние сервисы"]
    r2["Cloudflare R2<br/>фото товаров"]
    tg["Telegram Bot API<br/>новые заказы"]
    expo_push["Expo Push → FCM / APNs"]
    smtp["SMTP (Brevo)<br/>письма клиентам"]
    sentry["Sentry<br/>ошибки"]
    mig["mig.kz<br/>курс доллара"]
    parfumo["Parfumo (+ ссылка Fragrantica)<br/>фото и ноты для новых карточек"]
    ga["Яндекс Метрика / GA4"]
    wa["WhatsApp<br/>заказы и вопросы"]
    uptime["UptimeRobot<br/>/api/health"]
    gdrive["Google Диск<br/>шифр. копии базы"]
    hc["healthchecks.io<br/>пинг ночной копии<br/>(необязательно)"]
  end

  subgraph delivery["Сборка и выпуск"]
    gh["GitHub<br/>alisher-15/kyko_parfums"]
    ci["GitHub Actions CI<br/>Backend · Frontend ·<br/>Mobile · Playwright"]
    deploy["Deploy VPS<br/>ssh → deploy.sh"]
    eas["EAS Build / Update"]
    stores["App Store Connect<br/>Google Play Console"]
  end

  browser -->|HTTPS| caddy --> next
  app -->|"HTTPS /api через сайт"| caddy
  next -->|"rewrite /api, /media"| api
  api --> pg
  api --> media
  api -->|boto3| r2
  next -->|"оптимизатор картинок"| r2
  api -->|"фон. задача"| tg
  api -->|"фон. задача"| expo_push --> app
  api -->|"фон. задача"| smtp
  api --> sentry
  next -->|"/api/client-errors"| api
  api -->|"GET раз в 3 ч"| mig
  api -->|"по нажатию в админке"| parfumo
  browser --> ga
  browser --> wa
  app --> wa
  uptime --> caddy
  backup --> pg
  backup -->|"раз в неделю, если есть файлы"| media
  backup -->|"gpg + rclone, каждую ночь"| gdrive
  backup -->|"вторая шифр. копия"| r2
  backup -->|"копия не удалась"| tg
  backup -->|"пинг / fail"| hc
  decants -->|"картинки распивов"| r2
  decants -->|"attach --apply"| pg
  api -->|"картинка распива сразу после сохранения<br/>(decant_composite.py, до ночного рендера)"| r2

  gh --> ci -->|"зелёный main"| deploy -->|"git pull, compose up --build"| vps
  gh --> eas -->|"сборка .apk/.aab/.ipa"| stores --> app
  eas -->|"OTA-обновление JS"| app
```

## 3. Компоненты

| Компонент | Где | Стек | Что делает |
|---|---|---|---|
| Backend API | `backend/app/` | Python 3.11, FastAPI, SQLAlchemy 2, Alembic, Pydantic 2, PyJWT, Pillow, openpyxl, boto3 | Все данные и правила: каталог, цены, заказы, склад, поставщики, аналитика. Swagger на `/docs`. |
| База | PostgreSQL 16 | `pg_trgm`, своя plpgsql `search_fold` | 37 таблиц (`backend/app/models.py`) и `schema_compat`, миграции `backend/alembic/versions/` (0001–0037); `test_the_models_match_the_migrations` (`alembic check`) держит модели и миграции вместе. |
| Сайт | `frontend/` | Next.js 16 (App Router), React 19, Tailwind 4 | Витрина и админка `/admin` в одном приложении; цены рисует браузер, потому что они зависят от роли; то, что от роли не зависит (карточка товара без цен, заголовки разделов, JSON-LD, sitemap), сервер берёт из публичного API как гость. |
| Мобильное приложение | `mobile/` | Expo SDK 58, Expo Router, React Native 0.88, React Query | Витрина и вся админка для сотрудников; своего бэкенда нет. |
| Браузерные тесты | `e2e/` | Playwright | 99 сценариев на сайте и API с чистой базой `kyko_e2e`. |
| Деплой | `Dockerfile`, `deploy/`, `docker-compose.yml`, `render.yaml` | Docker, Caddy | All-in-one образ (боевой VPS, Render) и раздельные образы (локальный compose). |
| Данные | `data/` | Excel | Исходные прайсы и каталог; в git только README. |

### Бэкенд изнутри

```mermaid
flowchart TB
  subgraph routers["routers/ (HTTP)"]
    pub["Публичные и покупатель:<br/>auth.py · catalog.py · orders.py<br/>analytics.py · meta.py"]
    adm["Только сотрудники: admin/*<br/>catalog · categories · users · orders · system<br/>store (касса) · warehouse · promotions · creatives<br/>currency · telegram · suppliers · analytics"]
  end
  subgraph core["Правила"]
    pricing["pricing.py<br/>3 уровня цен, чистые функции"]
    perms["permissions.py<br/>роли и зоны"]
    avail["availability.py<br/>«Осталось мало»"]
  end
  subgraph services["services/"]
    orders_s["orders"] --> stock_s["stock.move_stock<br/>журнал stock_movements"]
    warehouse_s["warehouse<br/>приёмка, пересчёт"] --> stock_s
    suppliers_s["suppliers + price_lists"] --> markups_s["markups"]
    suppliers_s --> ph["price_history<br/>before_flush hook"]
    importer_s["importer / sheets"] --> ph
    promo_s["promotions"]
    search_s["search"]
    integr["telegram · push · email · rates<br/>storage (R2/диск) · images · bottles<br/>creatives · analytics · throttle"]
  end
  pub --> pricing & promo_s & search_s & orders_s
  adm --> perms
  adm --> orders_s & warehouse_s & suppliers_s & importer_s & promo_s & integr
  orders_s --> pricing
```

Ключевые инварианты (подробно в CLAUDE.md):

- **Цены считает только сервер** (`POST /api/cart/quote`, `POST /api/orders`); розница и гости
  никогда не видят оптовые цены (`visible_tiers`). Строка заказа хранит снимок цены.
- **Любое изменение остатка** идёт через `services/stock.move_stock` с блокировкой строк.
  Минус — это нормальный предзаказ, его нельзя стирать.
- **Изменение цены** пишется в `price_changes` хуком; вызывайте `price_history.label(...)` перед ним.
- **Миграция** обязана объявить `backward_compatible = True/False`.
- **API, которым пользуется приложение, меняется только обратно совместимо**: старые версии
  приложения на телефонах продолжают звать старую форму.

## 4. Внешние системы

| Система | Зачем | Кто вызывает | Код | Настройка (имена переменных) |
|---|---|---|---|---|
| **VPS в Казахстане** | Боевой сервер kyko.kz (закон о персданных: база в РК) | GitHub Actions по SSH | `deploy/vps/` | `deploy/vps/.env`: `DOMAIN`, `POSTGRES_PASSWORD`, `JWT_SECRET`, … |
| **Caddy + Let's Encrypt** | HTTPS, редирект www; HSTS, `nosniff`, `Referrer-Policy` на всех ответах (и `/api`, `/media`, куда не доходят заголовки Next), без `Server`/`Via`; песочница-CSP для `/media/*` | — | `deploy/vps/Caddyfile` | `DOMAIN` |
| **GitHub Actions** | CI на каждый PR и `main`; деплой | GitHub | `.github/workflows/ci.yml`, `deploy.yml` | Секреты репозитория `VPS_HOST`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS` |
| **Cloudflare R2** | Хранилище фото (S3-совместимое) и вторая зашифрованная копия базы (`kyko-backups/`) | бэкенд (boto3); сайт показывает через оптимизатор | `services/storage.py`, `services/bottles.py`, `frontend/next.config.ts` | `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PUBLIC_URL` (последний и как build arg сайта) |
| **Telegram Bot API** | Новые онлайн-заказы владельцу и сотрудникам; сообщение, если ночная копия базы не удалась | бэкенд, фоновая задача; `backup.sh` (при настроенном `OFFSITE_REMOTE`) | `services/telegram.py`, `routers/admin/telegram.py`, `deploy/vps/backup.sh` | `TELEGRAM_BOT_TOKEN`; получатели — в админке «Настройки» |
| **Expo Push** (→ FCM на Android, APNs на iOS) | Пуши о заказах: сотрудникам о новых, покупателю о статусе | бэкенд | `services/push.py`, `mobile/src/lib/notifications.ts` | `EXPO_PUSH_URL`, `EXPO_ACCESS_TOKEN`; ключ FCM V1 на EAS, `mobile/google-services.json`; APNs-ключ EAS создаст при первой iOS-сборке |
| **SMTP** (Brevo) | Сброс пароля, письма о заказе | бэкенд, фоновая задача | `services/email.py` | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `SMTP_TLS` |
| **Sentry** | Ошибки бэкенда и браузера (без PII) | бэкенд; браузер через `/api/client-errors` | `app/main.py`, `components/ErrorReporter.tsx` | `SENTRY_DSN`, `SENTRY_ENVIRONMENT` |
| **mig.kz** | Курс доллара для переключателя ₸/$ | бэкенд, по запросу, раз в 3 ч | `services/rates.py` | `rate_source_url` (пусто = не читать) |
| **Parfumo** (и фото Fragrantica по ссылке, fimgs.net; ноты для ссылки Fragrantica — с того же аромата на Parfumo) | Подсказанная карточка для ненайденной строки прайса и для нового товара в «Товарах»: фото, ноты, аккорды, год; описание пишем своим шаблоном. Список ароматов из sitemap раз в неделю (`fragrance_refs`), страница — по нажатию владельца, 1 запрос/с, кешируется (`fragrance_pages`) | бэкенд, по запросу из админки | `services/fragrance_source.py`, `services/card_suggestions.py`, `services/fragrance_text.py` | `FRAGRANCE_SOURCE_URL` (пусто = не спрашивать) |
| **Яндекс Метрика, GA4** | Источники трафика | браузер | `components/Analytics.tsx` | `NEXT_PUBLIC_YM_ID`, `NEXT_PUBLIC_GA_ID` (build args) |
| **Своя аналитика** | Визиты и их источник (utm, сайт-источник), просмотры, поиски, «искали, но не нашли», нажатия WhatsApp; заказы по платформам | сайт и приложение → `POST /api/events`; оформление заказа → `orders.platform/source` | `services/analytics.py`, `lib/analytics.ts` | — |
| **WhatsApp** | Заказы, оплата, доставка, консультации | покупатель по ссылке | `WhatsAppButton.tsx`, `lib/contacts.ts`, `lib/order-messages.ts` | номер в коде (`contacts.ts`) |
| **Expo / EAS** | Облачные сборки, OTA-обновления, подпись | сборки вручную, OTA iOS — workflow «App update» (`EXPO_TOKEN`) | `mobile/eas.json`, `mobile/app.json` | проект EAS `1be8691a-…`; каналы `preview`, `production` |
| **Google Play Console** | Публикация Android | разработчик | — | аккаунт «Kyko»; закрытый тест 14 дней с 12 тестерами |
| **App Store Connect** | Публикация iOS | разработчик | — | индивидуальный аккаунт Apple Developer; только iPhone |
| **Android App Links** | Ссылки `kyko.kz/products/…` открываются в приложении | Android при установке | `frontend/public/.well-known/assetlinks.json`, `app.json` `intentFilters`, `mobile/src/app/+native-intent.tsx` | SHA-256 ключа EAS (и ключа Google Play после публикации) |
| **iOS Universal Links** | То же на iPhone (WhatsApp, Telegram, Safari) | iOS при установке; нужна сборка с `associatedDomains` | `frontend/public/.well-known/apple-app-site-association`, `app.json` `ios.associatedDomains`, `+native-intent.tsx` | appID `Q62U23A52P.kz.kyko.shop` |
| **UptimeRobot** | Мониторинг доступности | внешний | `GET /api/health` (503, если база упала) | — |
| **Google Диск** | Зашифрованная ночная копия базы вне сервера (30 дней) | `backup.sh` через rclone (`drive.file`) | `deploy/vps/backup.sh`, `offsite-setup.sh` | `OFFSITE_REMOTE`, `OFFSITE_KEEP_DAYS`; пароль шифрования в `/root/.kyko-backup-passphrase` |
| **healthchecks.io** (необязательно) | Тревога, если ночная копия не запустилась вовсе | `backup.sh`: адрес после удачной копии, `<адрес>/fail` после неудачной | `deploy/vps/backup.sh` | `HEALTHCHECK_URL` в `deploy/vps/.env` |
| **Render** (запасной) | Бесплатный деплой для теста | Render | `render.yaml` | Blueprint; диск стирается при деплое |

## 5. Потоки данных

### Покупка на сайте или в приложении

```mermaid
sequenceDiagram
  participant C as Покупатель (сайт / приложение)
  participant N as Next.js
  participant A as FastAPI
  participant DB as PostgreSQL
  participant T as Telegram
  participant P as Expo Push
  participant M as SMTP
  C->>N: GET /api/products, /api/cart/quote
  N->>A: rewrite /api/*
  A->>DB: цены по роли + акции (pricing, promotions)
  A-->>C: цены (оптовые только оптовикам)
  C->>N: POST /api/orders (request_key)
  N->>A: rewrite
  A->>DB: lock_variants → заказ, снимок цен, move_stock (можно в минус),<br/>order_notifications (что отправить) — одна транзакция
  A-->>C: заказ (гостю — guest_key)
  par фоновая задача после ответа (notifications.deliver: 4 попытки, 5 с / 30 с / 2 мин)
    A->>T: сообщение о заказе
    A->>P: пуш сотрудникам
    A->>M: письмо «заказ оформлен»
  end
  Note over A,DB: не ушло → повтор при следующем старте (resend_pending, до 3 дней, до 8 попыток);<br/>ушедшее помечено sent_at и не повторяется
  Note over C: дальше — WhatsApp: оплата и доставка
```

### Остальные потоки

- **Касса (POS)**: `/admin/pos` на сайте или «Касса» в приложении → `routers/admin/store.py` →
  заказ канала `store` сразу «доставлен», скидка кассира ≤ `max_store_discount_percent`,
  проверка `expected_total`; чек на сайте хранится в `sessionStorage` до проведения.
  Скидка округляется до целого тенге (`pricing.promo_price`); № фискального чека — простой текст.
- **Заказ из WhatsApp / Instagram / по телефону**: `/admin/orders/new` (только сайт, владелец и
  кассир) → `POST /admin/orders/quote` и `POST /admin/orders` → те же `orders.quote_items` и
  `take_lines`, что и оформление на сайте; канал `online` + `taken_via`, без уведомлений.
- **Оплата заказа с сайта**: `POST /admin/orders/{id}/payment` (владелец и кассир; снять —
  `DELETE`, только владелец) → `paid_at`, способ, сумма, № фискального чека → «Итоги смены» по дню
  оплаты (`store._shift`). Оплаченный заказ не отменяется, пока отметку не снимут.
- **Возврат**: только владелец и кассир, способ возврата обязателен, `request_key` против
  двойного проведения, сайт и приложение переспрашивают перед проведением.
- **Склад**: сканер (камера `expo-camera` / клавиатурный сканер) → штрихкод (`services/barcodes.py`,
  UPC-A = EAN-13) → приёмка (`warehouse.py`, средняя себестоимость) или инвентаризация.
- **Прайсы поставщиков** (Канат — главный, формат 1С; Эрик — по штрихкоду): Excel →
  `POST /admin/suppliers/{id}/price-list` (по умолчанию `dry_run`) → сопоставление →
  `supplier_prices` → себестоимость → цены по запомненной наценке, никогда не ниже текущих.
- **Товары владельца** (`routers/admin/catalog.py`): «Не продаётся» (`decants.not_sold_reason` /
  `not_on_sale`: включённые товары без видимого покупателю объёма с ценой > 0),
  `POST /admin/products/bulk`, цены распивов от показанного флакона
  (`services/decant_prices.py`, `POST /admin/products/{id}/decant-prices` и
  `POST /admin/products/decant-prices` с `dry_run`), объединение брендов
  `POST /admin/brands/{id}/merge`; касса открывается с объёмом по `GET /admin/store/variants/{id}`.
  Разбор несопоставленных строк меняет отчёт в клиенте (`lib/price-review.ts` на сайте и в
  приложении), файл проверяется снова только по «Обновить отчёт» и перед «Применить».
- **Заказ поставщику** (владелец): `GET /admin/supplier-orders/{id}` (`services/supplier_orders.py`:
  минус и остаток ниже «Пополнять до», поставщик — по правилу себестоимости) → Excel
  (`…/export`) или черновик приёмки (`POST …/receipt`); сам заказ не хранится.
- **Пересчёт**: строка помнит остаток + отложенное на момент скана (`baseline`), проведение
  прибавляет «посчитано − baseline», так продажа между сканом и проведением не теряется.
  «Что не отсканировано» — `GET /admin/counts/{id}/missing` по бренду или
  разделу (`warehouse.missing_from_count`), «Добавить их с 0» — `POST …/zero-lines`.
- **Каталог из Excel**: «Импорт Excel» или `python -m app.cli import-catalog` → `services/importer.py`;
  экспорт `GET /admin/products/export` импортируется обратно без изменений. В админке импорт —
  только после проверки того же файла, остатки из файла — только по галочке, с которой идёт и
  проверка (`stock=true`/`false` текстом).
- **Удаление и показ**: объём с остатком или историей (склад, заказы, приёмки, пересчёты;
  `stock.variant_history`, им же проверяет «Отменить» карточки из прайса) и его товар не
  удаляются (409) — их скрывают; покупатель видит только отмеченный объём с ценой > 0
  (`decants.customer_visible`), касса не продаёт объём с ценой 0.
- **Фото**: загрузка в админке → `services/images.py` (600×600, белый квадрат) →
  `services/storage.py` → R2 или том `media` → сайт отдаёт через оптимизатор Next.
- **Курс**: `GET /api/currency` → устаревший курс обновляется с mig.kz; цены хранятся и
  оплачиваются только в тенге.
- **Вход**: JWT access + refresh (`ver` = `token_version`, `sid` = сеанс входа, проходит через
  обновления); на сайте в localStorage, в приложении в Keychain/Keystore; Face ID —
  `POST /auth/device-login`. «Выйти» вызывает `POST /auth/logout`: сеанс попадает в
  `revoked_sessions` (миграция 0035), его refresh- и access-токены больше не работают.
- **Лимиты** (`services/throttle.py`, в памяти процесса, числа — `LIMIT_*` в `config.py`):
  неверные пароли по паре (адрес, email), по адресу и по email (`LIMIT_LOGIN_FAILURES_PER_EMAIL`,
  100 за 15 минут; сверх него закрыт вход только адресам, которые сами ошибались с этим email),
  регистрации по адресу, гостевые заказы по телефону и адресу (и общий потолок), заказы аккаунта, события статистики по адресу. Адрес
  клиента: Caddy (VPS) или балансировщик Render ставит `X-Forwarded-For`, Next передаёт его
  FastAPI без изменений, uvicorn `--proxy-headers` доверяет только 127.0.0.1
  (`FORWARDED_ALLOW_IPS`) и кладёт адрес в `request.client`. Браузерные тесты поднимают лимиты
  по адресу (`e2e/scripts/start-backend.sh`).

## 6. Роли

| Роль | Видит | Зоны админки (`app/permissions.py`) |
|---|---|---|
| гость | розничные цены, может заказать | — |
| `retail` | розничные цены | — |
| `wholesale` | оптовые + тизер крупного опта | — |
| `bulk_wholesale` | цены крупного опта | — |
| `cashier` | розница на витрине | касса + заказы (деньги по заказам: новый заказ, оплата, возврат); покупателя ищет (от 3 символов, до 10), списка нет |
| `warehouse` | розница на витрине | склад + заказы (без денег: ни оплаты, ни возвратов); без закупочных цен, себестоимости и цен поставщиков |
| `admin` (владелец) | всё | всё |

Роли и зоны продублированы в `backend/app/permissions.py`, `frontend/src/lib/staff.ts`,
`mobile/src/lib/staff.ts` — меняйте все три вместе.

## 7. Где что лежит

| Нужно поменять… | Смотрите |
|---|---|
| Правило цены, уровня, акции | `backend/app/pricing.py`, `services/promotions.py` (SQL `price_expr` держать в шаге с `deal_price`) |
| Фильтры списка заказов, «день магазина», календарь дат | `frontend/src/lib/orders-list.ts`, `mobile/src/lib/admin-periods.ts`, `mobile/src/components/admin/date-picker.tsx` |
| Отчёты админки (обзор, «Продажи», итоги смены) | `routers/admin/system.py` (`/admin/stats?days=`), `services/analytics.sales_report`, `routers/admin/store.py` (`/admin/store/summary`) |
| Схему БД | `backend/app/models.py` + новая миграция `backend/alembic/versions/YYYYMMDD_NNNN_*.py` |
| Публичный API | `backend/app/routers/{auth,catalog,orders}.py`, схемы `backend/app/schemas/`; затем типы `frontend/src/lib/types.ts` и `mobile/src/lib/types.ts` |
| Админский API | `backend/app/routers/admin/*.py`; типы `frontend/src/lib/types.ts`, `mobile/src/lib/admin-types.ts` |
| Страницу сайта | `frontend/src/app/…`, общие компоненты `frontend/src/components/` |
| Экран приложения | `mobile/src/app/…` (вкладки в `(tabs)/`, админка в `admin/`), компоненты `mobile/src/components/` |
| API-клиент | `frontend/src/lib/api.ts`, `mobile/src/lib/api.ts` (адрес — `mobile/src/lib/config.ts`) |
| Тексты юр. страниц | `frontend/src/app/{offer,privacy,contacts}`, `frontend/src/lib/legal.ts` |
| CSP, прокси, хосты картинок | `frontend/next.config.ts` |
| Переменные окружения | `backend/app/config.py`, `backend/.env.example`, `deploy/vps/compose.yml`, `render.yaml` |
| Лимиты запросов, адрес клиента | `backend/app/services/throttle.py`, `LIMIT_*` в `backend/app/config.py`, `e2e/scripts/start-backend.sh` |

**Правило зеркала**: сайт и приложение не должны расходиться. Изменили экран, текст, поток или
поле API на сайте — то же в `mobile/` в том же PR.

## 8. Как работать

### Локально

```bash
# backend/  (нужен PostgreSQL с базами kyko и kyko_test, владелец kyko/kyko)
pip install -r requirements-dev.txt && cp .env.example .env
python -m app.cli migrate && python -m app.cli seed-demo
uvicorn app.main:app --reload                       # :8000, Swagger /docs

# frontend/
npm run dev                                         # :3000, /api → :8000

# mobile/
npx expo start                                      # Expo Go, по умолчанию боевой kyko.kz
EXPO_PUBLIC_SITE_URL=http://localhost:3000 npx expo start --web

# всё сразу
docker compose up -d --build
```

### Проверки (как в CI)

| Задача CI | Команды |
|---|---|
| Backend (ruff, pytest) | `cd backend && ruff check . && ruff format --check . && pytest` |
| Frontend (eslint, tsc, build) | `cd frontend && npm run lint && npm run typecheck && npm run build` |
| Mobile (tsc, eslint, prettier, bundles) | `cd mobile && npm run typecheck && node --test tests/*.test.mjs && npm run lint && npm run format:check && npx expo export --platform ios --platform android` |
| Browser tests (Playwright) | `cd e2e && npx playwright test` (собранный сайт + API на базе `kyko_e2e`) |

### Путь изменения до пользователей

```mermaid
flowchart LR
  br["ветка + PR в main"] --> ci["CI: 4 задачи зелёные"] --> merge["merge в main"]
  merge --> dep["Deploy VPS (автоматически):<br/>ssh с SHA, прошедшим CI → backup →<br/>ровно этот коммит → compose up --build<br/>→ ждёт /api/health → откат, если не поднялся"]
  dep --> site["kyko.kz обновлён<br/>миграции на старте контейнера"]
  site --> q{"изменился mobile/?"}
  q -- да --> fp{"fingerprint совпал<br/>с установленной сборкой?"}
  fp -- да --> ota["App update (автоматически):<br/>eas update iOS production"]
  fp -- "нет, нативное<br/>(пакет, app.json, плагин)" --> build["вручную: eas build<br/>→ Play / App Store"]
```

- **Сайт и API** выкатываются сами после зелёного CI на `main` (проверка «Deploy to the VPS» на
  merge-коммите): на сервер уходит ровно коммит, на котором прошёл CI (его SHA — команда ssh,
  `deploy.sh` читает `$SSH_ORIGINAL_COMMAND` и принимает только коммит из `origin/main`), ручной
  запуск — только коммит с зелёным CI. Если сайт после обновления не ответил, `deploy.sh`
  возвращает предыдущий коммит (только когда миграции не менялись) и задание всё равно падает.
  Перед обновлением `deploy.sh` делает дамп базы; ночные копии — `backup.sh` (раз в неделю ещё и
  папка фото `media`, если в ней есть файлы), зашифрованные копии уходят на Google Диск и в R2.
  Откат и восстановление — в [deploy/vps/README.md](../deploy/vps/README.md).
- **Приложение (iOS)** обновляется по воздуху само: после того как коммит `main`, менявший
  `mobile/`, прошёл CI и «Deploy VPS» выложил его на сервер, workflow «App update»
  (`.github/workflows/app-update.yml`, секрет `EXPO_TOKEN`) публикует JS на канал `production`
  (сборка из App Store). Перед публикацией он сверяет `npx expo-updates fingerprint:generate
  --platform ios` с runtime version установленной сборки (`INSTALLED_RUNTIMES` в workflow, сейчас
  `964e085…`) или готовых сборок канала; не совпало (нативные изменения) → ничего не публикует,
  задача красная, нужна новая сборка `eas build`. Вручную — кнопка «Run workflow» у «App update»
  или из `mobile/`: `EXPO_PUBLIC_SITE_URL=https://kyko.kz npx eas-cli@latest update --channel production --environment production --platform ios --message "…"`.
  Android workflow пока не публикует.
  OTA публикуется **после** выката API (поэтому workflow ждёт «Deploy VPS»): новые экраны админки зовут новые адреса
  (`/admin/orders/counts`, `/admin/store/summary`, `PATCH /admin/promotions/{id}`,
  `/admin/analytics/sales`, `dry_run` правки заказа), на старом API они только покажут ошибку.
- **Старые сборки приложения до OTA** (админка заказов и отчётов): «Продажи в магазине сегодня»
  читают `store_revenue_today` в прежнем смысле (продажи дня минус все возвраты дня; новые
  клиенты показывают `store_sales_net_today` и отдельно `store_refunds_today_older`). Акцию,
  у которой охват — только разделы, старое приложение показывает как «0 товаров» и разделов в
  форме не видит; если там сменить охват на бренды или товары, сервер разделы сохранит
  (`category_ids` не прислан), и новая форма на сайте и в приложении покажет их блоком «Акция
  также действует на разделы».

## 9. Подводные камни

- Next.js 16 и Expo SDK 58 новее обучающих данных моделей: читайте
  `frontend/node_modules/next/dist/docs/` и [mobile/AGENTS.md](../mobile/AGENTS.md), а не память.
- Rewrites Next.js вычисляются при сборке: `BACKEND_URL`, `SITE_URL`, `R2_PUBLIC_URL`,
  `NEXT_PUBLIC_*` — build args, их смена требует пересборки.
- Enum в базе — VARCHAR + CHECK: новое значение требует миграции.
- e2e-тесты делят одну базу: каждый тест создаёт своих пользователей и штрихкоды.
- Новый домен приложения требует новой сборки (intent filter и `EXPO_PUBLIC_SITE_URL` зашиты).
- Telegram-бот: локально используйте отдельного бота, иначе два сервера отнимают друг у друга
  `getUpdates`.
- Парсер курса mig.kz намеренно строгий; не ослабляйте его.
