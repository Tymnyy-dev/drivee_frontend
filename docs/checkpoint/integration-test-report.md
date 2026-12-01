# Отчёт интеграционной проверки Buddee

Дата проверки — 30 ноября 2026 года. PASS относится к уровню проверки в таблице. Для всех серверных сценариев через браузер требуется работающий PostgreSQL.

## Окружение и команды

| Проверка | Наблюдение |
| --- | --- |
| node -v, npm.cmd -v | v24.15.0 и 11.12.1. |
| docker version, docker compose version | Клиент 29.4.1, Compose v5.1.3. Движок не ответил даже после запуска Docker Desktop через исполняемый файл. Ошибка: отсутствует npipe:////./pipe/dockerDesktopLinuxEngine. |
| docker network ls | Та же ошибка. Фактическое наличие buddee_shared я не могу подтвердить. Ожидаемое имя, PostgreSQL 17 и порт 5432 заданы в [Compose симулятора](../../../buddee_sim-main/compose.yaml). |
| Файлы конфигурации | В серверных каталогах обнаружены .env.example. Рабочие .env отсутствовали. Доступ к БД, роли и подготовленность истории я не могу подтвердить. Оба Compose требуют DB_PASSWORD, PostgreSQL также требует POSTGRES_PASSWORD. |
| Порты | На финальной проверке Get-NetTCPConnection обнаружил слушатель на 5173; слушателей на 5432, 8080 и 8090 в выводе не было. |
| npm.cmd ci в server и sim | Первые попытки внутри песочницы завершились EPERM для backend и Exit handler never called для sim. Повтор с разрешением установил зависимости в обоих каталогах. |
| npm.cmd run build | PASS для всех трёх проектов. npm.cmd run check для backend также PASS. |
| npm.cmd test во фронтенде | PASS, 6 тестов из одного файла. [Тесты CSV и шкалы](../../src/core/__tests__/simulatorCore.test.ts). |
| node --test test/pricing.test.mjs test/zone-analytics.test.mjs | PASS, 10 тестов прошли, 1 пропущен из 11. [Pricing](../../../buddee_backend-main/test/pricing.test.mjs), [зоны](../../../buddee_backend-main/test/zone-analytics.test.mjs). |
| npm.cmd --prefix tymnyy.dev run dev -- --host 127.0.0.1 --port 5173 --strictPort | Vite сообщил ready и адрес http://127.0.0.1:5173/. Встроенный браузер получил ERR_CONNECTION_TIMED_OUT. Повторный старт на том же порту получил Port 5173 is already in use. Прямой curl без прокси завершился кодом 000 и ошибкой подключения. |
| PostgreSQL, backend, simulator | BLOCKED до восстановления Docker Engine и рабочих реквизитов. Compose up и миграции не выполнялись. |

## Сценарии

| Сценарий | Статус | Фактическое доказательство |
| --- | --- | --- |
| Старт Vite | PASS | Вывод Vite: ready in 1021 ms; порт 5173 стал слушаться. |
| Открытие фронтенда во встроенном браузере | FAIL | ERR_CONNECTION_TIMED_OUT. Управление Windows Chrome затем остановлено инструментом проверки URL. |
| GET /api/health, Upgrade /ws/shift | BLOCKED | Backend не запущен. Импорт модуля БД при запуске требует DATABASE_URL и доступных прикладных таблиц. [Инициализация БД](../../../buddee_backend-main/src/server/database.ts). |
| Начало смены | PASS / BLOCKED | Прямой вызов shiftStart установил active=true. WebSocket-прогон ждёт живой сервер. |
| Появление заказов | PASS / BLOCKED | Автотесты фронтенда проверили построение событий и изменение ленты. Появление в браузере не подтверждено. |
| Получение рекомендации | BLOCKED | Нужен сервер с опубликованной историей, входом economics и длительностью подачи для ненулевой дистанции. В демо feed_snapshots.csv колонка pickup_duration_s отсутствует. |
| «Бери» | PASS / BLOCKED | Прямой вызов вернул state_sync с order_id=101, decision=accept, bid=350 и «Беру заказ». Сетевой тест заблокирован. |
| «Ставь 400» | PASS / BLOCKED | Прямой вызов вернул state_sync с order_id=102, decision=bid, bid=400 и «Ставлю 400 рублей». Сетевой тест заблокирован. |
| «Пропусти» | PASS / BLOCKED | Прямой вызов вернул state_sync с order_id=103, decision=skip, bid=null, дополнительно orders_skipped и «Пропускаю заказ». Сетевой тест заблокирован. |
| Окончание смены | PASS / BLOCKED | Прямой вызов shiftEnd установил active=false и очистил ленту. Исходящий браузерный кадр не подтверждён. |
| Скачивание log.csv | PASS / BLOCKED | Тест сериализации CSV прошёл. Реальная загрузка браузером не подтверждена. |
| Отключение и повторное подключение | BLOCKED | Для проверки остановки сервера во время воспроизведения нужен живой backend и браузер. [Шаги проверки](demo-script.md#прогон-фронтенда-и-помощника). |
| buddee_sim | BLOCKED | Фактическую готовность исторической базы не удалось проверить. |

Прямые проверки выполнялись через node --input-type=module после npm.cmd run build в buddee_backend-main. Скрипт импортировал AssistantContext, shiftStart, driverUtterance и shiftEnd из dist/assistant, активировал смену, добавлял тестовые записи в контекст с пассажирской ценой 350 и делал assert.deepEqual для каждого state_sync. Это запуск реальных обработчиков в памяти с тестовыми входами. Транспорт, история PostgreSQL и исполнение ставки этим способом не проверялись. Источники [начало](../../../buddee_backend-main/src/assistant/commands/shift-start.ts), [команды](../../../buddee_backend-main/src/assistant/commands/driver-utterance.ts), [окончание](../../../buddee_backend-main/src/assistant/commands/shift-end.ts).
