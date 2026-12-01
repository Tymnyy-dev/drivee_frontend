# Сценарий чекпоинта на Windows

## Подготовка и запуск в PowerShell

Откройте Docker Desktop и проверьте Docker Engine командой docker info. Заполните локальные .env обоих серверных каталогов по их .env.example. Для нового тома нужны POSTGRES_USER и POSTGRES_PASSWORD администратора, для существующего — действующие реквизиты. Задайте DB_USER и DB_PASSWORD отдельно для backend и sim. Инструкция по разделению ролей и настройке среды приведена в [shared-postgres.md](../../../buddee_backend-main/docs/shared-postgres.md).

Из корня hackathon:

```powershell
Push-Location .uddee_sim-main
docker compose up -d postgres
Pop-Location

Push-Location .uddee_backend-main
npm.cmd ci
# При первой подготовке общей базы задайте BUDDEE_ADMIN_DATABASE_URL в окружении.
# Этот шаг создаёт роли и базы, и может обновить пароли уже существующих ролей.
# Выполняйте его только для нового окружения или после согласования изменений.
# node scripts/provision-postgres.mjs ..uddee_sim-main\.env
docker compose up -d --build backend
Invoke-RestMethod http://127.0.0.1:8080/api/health
Pop-Location

Push-Location .	ymnyy.dev
npm.cmd ci
npm.cmd run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Если история ещё не загружена, для подготовленной базы импортируйте её по инструкции из [README симулятора](../../../buddee_sim-main/README.md) и выполните из каталога бэкенда docker compose exec backend node src/pricing/import-history.mjs. Перед импортом в существующую базу согласуйте изменения. Для отдельного инфраструктурного прогона выполните docker compose up -d --build simulator в buddee_sim-main, откройте http://127.0.0.1:8090 и задайте старт по диапазону истории. Остановите воспроизведение CSV во фронтенде на время прогона. Источники [общая БД](../../../buddee_backend-main/docs/shared-postgres.md), [README бэкенда](../../../buddee_backend-main/README.md).

## Прогон фронтенда и помощника

1. Для серверной рекомендации укажите VITE_BUDDEE_ECONOMICS в .env.local фронтенда перед стартом Vite. Значение — JSON с фактическими commissionRate (доля), costPerKm, targetHourlyIncome и additionalCosts, опционально roundingStep. Для ненулевой подачи загрузите CSV с дополнительной колонкой pickup_duration_s. В feed_snapshots.csv это список через точку с запятой в порядке order_ids, в smart_notifications.csv — число секунд. Пустая ячейка означает неизвестную величину. Подтвердите, что подготовлена история цен. Демо-CSV подходит для локального прогона и проверки текстовых решений.
2. Откройте http://127.0.0.1:5173. В управлении симуляцией загрузите CSV. Выберите WebSocket, введите ws://127.0.0.1:8080/ws/shift, нажмите «Подключить». В DevTools → Network → WS проверьте Upgrade 101.
3. Нажмите «Старт», дождитесь ленты и исходящего shift_start с feed_update. На карточке и в репликах покажите одно входящее assistant_message с action recommend и тем же bid.
4. Поставьте прогон на паузу при наличии трёх заказов и отправьте «Бери заказ ID», «Ставь 400 заказ ID» и «Пропусти заказ ID» на разных ID, либо используйте кнопки карточек. Покажите state_sync с accept, bid=400, skip и сопоставьте их с локальными решениями.
5. Возобновите смену до конца и проверьте исходящий shift_end. Скачайте log.csv, откройте log_shift_<id>.csv, покажите заголовок, команды и реплики, а также виртуальное и реальное время.
6. В отдельном прогоне на тестовом экземпляре после старта выполните docker compose stop backend в каталоге бэкенда. Проверьте паузу и сообщение об обрыве. Выполните docker compose start backend, подключитесь вручную и проверьте повторную отправку shift_start и текущего снимка перед продолжением.

Где делать снимки — в [списке кадров](screenshots/README.md).
