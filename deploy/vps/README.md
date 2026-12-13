# Kyko на своём сервере в Казахстане

Для домена `.kz` и по закону о персональных данных сайт и база должны работать на сервере в
Казахстане. Этот комплект поднимает всё на одном VPS любого казахстанского хостинга (ps.kz,
hoster.kz и т. п.): PostgreSQL, сайт (тот же образ, что на Render) и Caddy, который сам получает
и продлевает HTTPS-сертификат.

## Что нужно

- VPS: Ubuntu 24.04, 2 vCPU, 4 ГБ памяти, от 25 ГБ диска.
- Домен (например, `kyko.kz`), у которого A-запись указывает на IP сервера; если нужен `www`,
  ещё A-запись `www` на тот же IP.

## Первый запуск

Одна команда под root, на чистом сервере или рядом с другим проектом:

```bash
curl -fsSL https://raw.githubusercontent.com/alisher-15/kyko_parfums/main/deploy/vps/install.sh | bash
```

`install.sh` сначала смотрит на сервер (память, диск, кто занял порты 80/443). Если порты
держит другая программа, он ничего не меняет и говорит, какая. Иначе он:

1. добавляет подкачку 4 ГБ, если её нет (сборке сайта нужно ~2 ГБ памяти);
2. ставит Docker и git;
3. скачивает код в `/opt/kyko`;
4. пишет `deploy/vps/.env` с новыми паролями базы и JWT, спрашивая только email и пароль
   владельца;
5. собирает и запускает сайт, базу и Caddy (10–15 минут, лог в `/var/log/kyko-install.log`);
6. проверяет, что сайт отвечает, и ставит ночную копию базы.

Без домена магазин открывается на `https://<ip-через-дефисы>.sslip.io` с настоящим сертификатом.
Когда A-записи домена (`@` и `www`) укажут на сервер, та же команда переводит магазин на него
(проверка: `getent hosts kyko.kz` отвечает IP сервера). Приложение ходит на адрес, с которым
собрано: после смены домена нужна новая сборка.

```bash
curl -fsSL https://raw.githubusercontent.com/alisher-15/kyko_parfums/main/deploy/vps/install.sh | DOMAIN=kyko.kz bash
```

Почта, Telegram, Sentry, аналитика и R2 — в `/opt/kyko/deploy/vps/.env` (образец —
`.env.example`), затем `cd /opt/kyko/deploy/vps && docker compose up -d --build`.

## Наполнение магазина из Excel

База пустая: каталог, цены и связи с прайсами возвращаются из файлов, остатки — пересчётом.
Сначала фото флаконов — в R2, чтобы все фото магазина были в одном месте (нужны `R2_*` в `.env`):

```bash
docker compose exec -w /app/backend app python -m app.cli photos-to-r2
```

Затем войдите в админку владельцем и по порядку:

1. **«Импорт Excel»** → последняя выгрузка каталога («Экспорт в Excel» из админки). Сначала
   проверка без сохранения, затем загрузка. Вернутся товары, объёмы, тестеры, три цены и
   себестоимость, штрихкоды, описания и ссылки на фото — такими, какими были на дату выгрузки.
2. **«Поставщики»** → Канат → загрузить файл сопоставления, затем прайс → проверить → «Применить».
   То же для Эрика. Вернутся связи строк прайса с товарами, цены поставщиков и актуальные цены.
3. **«Инвентаризация»** — пересчитать остатки со сканером: в выгрузке остатков нет.
4. **«Настройки»** — пороги цен, получатели Telegram, курс; **«Акции»** — заново. Оптовым
   клиентам — зарегистрироваться снова, роли поставить в «Пользователях».

Ссылки на фото из выгрузки продолжают работать: загруженные через админку уже в R2 (впишите в
`.env` те же `R2_*`, что на Render), а `/bottles/…` импорт сам заменяет на копии в R2.

## Обновление

**Само, после каждого мерджа в `main`.** Когда проверки CI на `main` прошли, GitHub Actions
(`.github/workflows/deploy.yml`, «Deploy VPS») заходит на сервер по ключу деплоя и запускает
`deploy.sh`: копия базы, `git pull`, сборка, ожидание, пока сайт ответит. Результат — на вкладке
Actions в GitHub. Ключ настраивается один раз:

```bash
sh /opt/kyko/deploy/vps/setup-deploy-key.sh
```

Скрипт выведет три значения; добавьте их в GitHub: Settings → Secrets and variables → Actions →
New repository secret, с именами `VPS_HOST`, `VPS_KNOWN_HOSTS`, `VPS_SSH_KEY`. Ключ умеет только
запускать `deploy.sh` (forced command в `authorized_keys`): ни входа в консоль, ни других команд.

**Вручную** (то же самое):

```bash
/opt/kyko/deploy/vps/deploy.sh
```

Миграции применяются при старте. Если новая версия не стартует, верните предыдущую:
`git checkout <прошлый коммит> && docker compose up -d --build` — база останется совместимой
(см. «Миграции и откат неудачного деплоя» в основном README).

## Резервные копии

`backup.sh` делает дамп базы в `/var/backups/kyko` и хранит последние 14 ночных; перед каждым обновлением `deploy.sh` делает ещё и `kyko-deploy-*.dump` (последние 10 хранятся отдельно, частые обновления не вытесняют ночные копии). Каждую ночь в 3:15:

```bash
crontab -e
15 3 * * * /opt/kyko/deploy/vps/backup.sh >> /var/log/kyko-backup.log 2>&1
```

**Фото.** Фото, загруженные, пока R2 не был настроен, лежат не в базе, а в томе Docker `media`
(`kyko_media`). Ночной `backup.sh` раз в неделю (`MEDIA_EVERY_DAYS` в `.env`, по умолчанию 7)
складывает эту папку в `kyko-media-<дата>.tar` рядом с дампами (хранятся последние 4) и
отправляет зашифрованную копию туда же, куда дамп (ниже). Если в папке нет файлов — обычный
случай, когда фото в R2, — архива нет, в логе «media: … holds no files». Дамп базы делается и
уходит первым: если с фото что-то не так (например, не хватает места на диске), копия базы всё
равно уже есть, а ночь отмечается как неудачная (Telegram, `HEALTHCHECK_URL`). Перед обновлением
(`backup.sh deploy`) фото не копируются. Фото в самом R2 бэкап не копирует: у бакета своя
надёжность.

Восстановление фото (сайт остановлен):

```bash
docker compose stop app
tar -xf kyko-media-<дата>.tar -C "$(docker volume inspect -f '{{ .Mountpoint }}' kyko_media)"
docker compose up -d app
```

Копия на том же сервере не спасёт, если сервер пропадёт, поэтому ночная копия ещё и уходит на
Google Диск и в Cloudflare R2 (см. ниже). Раз в месяц всё равно скачивайте «Экспорт в Excel» из админки.
Восстановление дампа (сайт остановлен):

```bash
docker compose stop app
docker compose exec -T db pg_restore -U kyko -d kyko --clean --if-exists < kyko-<дата>.dump
docker compose up -d app
```

### Копии вне сервера: Google Диск и Cloudflare R2

Каждую ночь `backup.sh` шифрует дамп (gpg, AES-256) и кладёт его в папку `kyko-backups` на
Google Диске магазина; копии старше 30 дней (`OFFSITE_KEEP_DAYS`) удаляются. В дампе данные
покупателей, поэтому незашифрованным он сервер не покидает. rclone получает доступ только к
файлам, которые создал сам (`drive.file`): остальной Диск ему не виден. Пароль от Google-аккаунта
нигде не нужен и не хранится.

Вторая копия, такая же зашифрованная, кладётся в Cloudflare R2: в бакет фото (или
`OFFSITE_R2_BUCKET`), в папку `kyko-backups/`, теми же ключами `R2_*`, что уже есть в `.env`.
Бакет фото публичный, но файл без пароля шифрования — бесполезный набор байтов; отдельный
закрытый бакет можно указать в `OFFSITE_R2_BUCKET` и запустить `offsite-setup.sh` ещё раз.
Если одна из копий не ушла, вторая всё равно отправляется.

Настройка один раз:

1. На своём компьютере: `brew install rclone` (Mac) и
   `rclone authorize "drive" "eyJzY29wZSI6ImRyaXZlLmZpbGUifQ"`. Откроется браузер: войдите в
   Google-аккаунт магазина и разрешите доступ. В терминале появится длинная строка между
   «Paste the following into your remote machine --->» и «<---End paste» (у старых rclone —
   JSON `{"access_token":…}`); скопируйте её целиком. Это ключ к Диску: никому не пересылайте.
2. На сервере: `/opt/kyko/deploy/vps/offsite-setup.sh '<эта строка>'`. Скрипт поставит rclone,
   создаст пароль шифрования в `/root/.kyko-backup-passphrase` и **один раз покажет его — сохраните
   его в менеджере паролей**: без него копию с Диска не открыть. Затем он сделает первую копию
   и покажет её в списке.

Восстановление с Диска (на любом компьютере с gpg):

```bash
gpg --decrypt kyko-<дата>.dump.gpg > kyko-<дата>.dump    # спросит пароль шифрования
```

Затем `pg_restore`, как выше. Архив фото `kyko-media-<дата>.tar.gpg` расшифровывается так же
(`gpg --decrypt … > kyko-media-<дата>.tar`) и распаковывается, как выше. Копии фото вне сервера
удаляются через те же `OFFSITE_KEEP_DAYS`, что и дампы (при недельном архиве это 4–5 копий).
Что копия ушла, видно в `/var/log/kyko-backup.log` («off-site copy …»; при ошибке — «off-site
copy FAILED»).

**Пароль шифрования и `.env` — ещё и в менеджере паролей.** Если сервер пропадёт, вместе с ним
пропадут `/root/.kyko-backup-passphrase` и `/opt/kyko/deploy/vps/.env` (пароль базы, `JWT_SECRET`,
ключи R2, SMTP, Telegram). Без пароля шифрования копии на Диске и в R2 не открыть, а без
`JWT_SECRET` после переезда разлогинятся все и перестанут открываться гостевые ссылки на заказы.
Сохраните оба (содержимое `.env` — как защищённую заметку) и обновляйте запись, когда меняете `.env`.

### Свой ключ Google для Диска

rclone ходит на Диск через общий ключ (client_id), который Google отключает в 2026 году; в логе об
этом пишет `NOTICE: … shared Google Drive client_id`. Когда он перестанет работать, копии на Диск
остановятся (придёт сообщение в Telegram). Свой ключ делается один раз, бесплатно:

1. [console.cloud.google.com](https://console.cloud.google.com) под аккаунтом магазина → новый проект
   «Kyko backups» → «APIs & Services» → «Library» → **Google Drive API** → Enable.
2. «OAuth consent screen» (Google Auth Platform): тип **External**, имя «Kyko backups», почта
   поддержки и разработчика — почта магазина. В «Data access» добавить область
   `.../auth/drive.file` (она не «чувствительная», проверка Google не нужна). В «Audience» нажать
   **Publish app** (статус In production): у приложения в статусе Testing вход истекает через 7 дней.
3. «Clients» → «Create client» → тип **Desktop app** → скопировать Client ID и Client secret.
4. На сервере: `/opt/kyko/deploy/vps/drive-client.sh '<Client ID>' '<Client secret>'`. Скрипт покажет
   команду `rclone authorize …` для Mac; после входа в Google вставьте её ответ на сервере. Он сам
   сделает копию и покажет её на Диске; если что-то не так, вернёт прежнюю настройку.

С областью `drive.file` новый ключ не видит файлы, сделанные старым, поэтому на Диске появится
вторая папка `kyko-backups`; старую через месяц можно удалить вручную.

### Если копия не удалась: сообщение в Telegram

Когда ночная копия не получилась (дамп базы, архив фото, шифрование, копия на Диск или в R2, или
нет пароля шифрования), `backup.sh` пишет об этом в Telegram тем же ботом, что присылает заказы
(`TELEGRAM_BOT_TOKEN` в `.env`), всем получателям из админки («Настройки» → Telegram). В
сообщении — что именно не так; подробности в `/var/log/kyko-backup.log`. Сообщение уходит, только
когда настроены копии вне сервера (`OFFSITE_REMOTE` в `.env`): без них в логе пишется «alert NOT
sent: OFFSITE_REMOTE is empty». Копия перед обновлением (`backup.sh deploy`) не пишет: если она не
удалась, обновление и так останавливается с ошибкой в GitHub Actions. Проверить, что сообщение
доходит (сделает лишний ночной дамп и нарочно «не найдёт» пароль):

```bash
cd /opt/kyko/deploy/vps && OFFSITE_PASSPHRASE_FILE=/nonexistent ./backup.sh; echo "код $?"
```

Должно прийти «Kyko: ночная копия базы или фото не удалась…», код — 1.

**Если копия не запустилась вовсе** (cron сломался, сервер выключен), Telegram промолчит. Это
ловит `HEALTHCHECK_URL` (необязательно): заведите бесплатную проверку на healthchecks.io
(Period — 1 day, Grace — 2 hours), впишите её адрес в `.env`:

```bash
echo 'HEALTHCHECK_URL=https://hc-ping.com/<uuid>' >> /opt/kyko/deploy/vps/.env
```

Пересборка не нужна: `backup.sh` читает `.env` сам. После удачной ночной копии он открывает этот
адрес, после неудачной — `<адрес>/fail`; если за сутки с запасом не пришло ни того, ни другого,
healthchecks.io напишет на почту или в Telegram.

### Учения: восстановление раз в квартал

Копия, которую ни разу не открывали, — не копия. Раз в три месяца проверьте всю цепочку на
сервере: последняя копия с Google Диска → расшифровка паролем **из менеджера паролей** → отдельная
база `kyko_restore_check` рядом с боевой (магазин не останавливается) → сравнение числа заказов.

```bash
cd /opt/kyko/deploy/vps
mkdir -p -m 700 /root/kyko-restore && cd /root/kyko-restore
LATEST=$(rclone lsf gdrive:kyko-backups --include 'kyko-*.dump.gpg' | sort | tail -n 1)
echo "$LATEST"                                   # дата в имени — прошлая ночь
rclone copy "gdrive:kyko-backups/$LATEST" .
gpg --pinentry-mode loopback --decrypt -o restore.dump "$LATEST"   # введите пароль из менеджера
cd /opt/kyko/deploy/vps
docker compose exec -T db createdb -U kyko kyko_restore_check
docker compose exec -T db pg_restore -U kyko -d kyko_restore_check --no-owner < /root/kyko-restore/restore.dump
docker compose exec -T db psql -U kyko -d kyko_restore_check -Atc 'select count(*) from orders'
docker compose exec -T db psql -U kyko -d kyko -Atc 'select count(*) from orders'
docker compose exec -T db dropdb -U kyko kyko_restore_check
rm -rf /root/kyko-restore                        # расшифрованный дамп с данными покупателей
```

В копии заказов столько же, сколько в боевой базе, или чуть меньше (заказы, пришедшие после 3:15).
Если `gpg` не принял пароль, `pg_restore` упал или заказов в копии заметно меньше — копии
испорчены: разберитесь сразу, не дожидаясь, пока понадобятся. То же для R2: `r2:<бакет>/kyko-backups`
вместо `gdrive:kyko-backups`.

## Картинки распивов с бутылкой (ночью)

Новая карточка парфюмерии сразу получает распивы 3/5/10 мл с обычной картинкой размера. Картинку
с бутылкой рядом с флаконом рисует Chromium, которого в образе сайта нет, поэтому её делает ночной
таймер systemd: `decants-nightly.sh` запускает `decants.sh upload` (рисует только те товары, у
которых изменилось фото или шаблон, и кладёт новые файлы в R2), потом `decants.sh attach --apply`
(привязывает картинки к вариантам-распивам). Картинки, поставленные вручную, он не трогает; товары,
чьё фото не одинокий флакон на белом, остаются с обычной картинкой (список в
`/opt/kyko-decants/report.md`). Повторный запуск без изменений ничего не делает.

Один раз под root:

```bash
bash /opt/kyko/deploy/vps/decants-timer-setup.sh
```

Проверка без записи (ничего не загружается в R2 и не меняется в базе):

```bash
bash /opt/kyko/deploy/vps/decants-nightly.sh --check
```

Когда сработает и что вышло: `systemctl list-timers kyko-decants.timer` (каждую ночь около 3:50, после
бэкапа), `journalctl -u kyko-decants.service -n 50 --no-pager`. Запустить сейчас:
`systemctl start kyko-decants.service`. Выключить: `systemctl disable --now kyko-decants.timer`.
Telegram об ошибке молчит: упавший запуск виден в `systemctl status kyko-decants.service`.

## Мониторинг

UptimeRobot на `https://<домен>/api/health` (см. основной README): если сайт или база упадут,
придёт письмо или сообщение в Telegram. Логи: `docker compose logs --tail 200 app`.
