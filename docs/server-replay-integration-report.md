# Buddee: интеграция общего серверного прогона — этап 1

Реализовал первый этап интеграции общего серверного прогона в `drivee_frontend`. Buddee показывает подготовленную смену и статус прогона. Существующая кнопка **«Начать смену»** отправляет `POST /api/replay`. События проходят валидацию и учитываются по порядку, а экран показывает их счётчик. Лента заказов и уведомления остаются на прежнем источнике данных. [Экран Buddee](../src/driver/BuddeeScreen.tsx) · [Клиент replay](../src/replay/replayClient.ts)

### Запуск и восстановление

Публичный watcher подключается без токена через `buddee.replay.watch.v1`. При переподключении он передаёт последний непрерывно применённый `sequence` для своего `runId`. Дубликаты пропускаются, разрыв последовательности вызывает повторную подписку, новый прогон получает собственную историю. Клиент блокирует двойной клик, сохраняет события, пришедшие до ответа `202`, и при `409` или неопределённом сетевом результате заново запрашивает состояние через watcher. POST автоматически не повторяется. [Клиент](../src/replay/replayClient.ts) · [Декодер](../src/replay/replayProtocol.ts)

Серверный прогон открывается по умолчанию. CSV-демо доступно через `?replay=csv` или ссылку в управлении симуляцией. В нём сохранены загрузка CSV, локальная скорость, пауза и перемотка. Сохранены навигация, голосовой интерфейс, WebSocket помощника, авторизация, действия с заказами и формат `log.csv`. Догоняющие replay-события не передаются на озвучку. [Разделение режимов](../src/layout/ResponsiveShell.tsx) · [Панель управления](../src/demo/SimulationControls.tsx)

### Что подтвердили исходники

- Из `buddee_web` взял схему подписки с курсором из `ReplayPanel` и запуск по `selectionId` через POST на том же origin из `StartShiftForm`. `driverReplayStream` использует отдельную авторизованную подписку `replay_subscribe`, а `shiftReplayStream` запускает независимый `replay_run`. Эти механизмы не понадобились для общего прогона. [ReplayPanel](../../buddee_web-main/src/features/home/screens/home/replay-panel.tsx#L62) · [StartShiftForm](../../buddee_web-main/src/features/home/screens/home/start-shift-form.tsx#L11) · [API-обработчик](../../buddee_web-main/src/app/api/replay/route.ts#L36) · [driverReplayStream](../../buddee_web-main/src/features/driver/api/driver-replay-stream.ts#L9) · [shiftReplayStream](../../buddee_web-main/src/features/driver/api/shift-replay-stream.ts#L6)
- В `buddee_backend` подтверждены резервирование подготовленного выбора, `409` при конфликте и восстановление по `runId` и `after`. В `buddee_sim` подтверждены отдельная команда `publish_prepare`, запуск фонового прогона, публикация событий и управление скоростью в симуляторе. [Подписка и публикация](../../buddee_backend-main/src/server/replay-broadcast.ts#L128) · [POST запуска](../../buddee_backend-main/src/server/replay-http.ts#L136) · [Симулятор](../../buddee_sim-main/src/simulator/http.ts#L416) · [Публикация](../../buddee_sim-main/src/simulator/publisher.ts#L48)
- **Расхождения с контрактом.** В локальных исходниках ID для HTTP `202` и ID общего WS-прогона генерируются отдельно. Клиент использует `broadcast_state.runId` для истории и восстановления. В архиве бэкенда также есть `DELETE /api/replay`, которого нет в приложенном контракте. Управление остановкой в Buddee не добавлено. Контракт (`mobile-api (1).md`, строка 243) · [ID WebSocket](../../buddee_backend-main/src/server/replay-broadcast.ts#L97) · [ID HTTP](../../buddee_sim-main/src/simulator/http.ts#L546) · [DELETE в архиве](../../buddee_backend-main/src/server/replay-http.ts#L219)

### Изменённые файлы

| Что изменилось | Файлы |
|---|---|
| Протокол, транспорт и React-подключение | [replayProtocol.ts](../src/replay/replayProtocol.ts), [replayClient.ts](../src/replay/replayClient.ts), [useServerReplay.ts](../src/replay/useServerReplay.ts) |
| Экран и переключение режимов | [BuddeeScreen.tsx](../src/driver/BuddeeScreen.tsx), [DriverApp.tsx](../src/driver/DriverApp.tsx), [ResponsiveShell.tsx](../src/layout/ResponsiveShell.tsx), [SimulationControls.tsx](../src/demo/SimulationControls.tsx) |
| Маршрут запуска для dev и preview | [vite.config.ts](../vite.config.ts) |
| Автоматические проверки | [replayClient.test.ts](../src/replay/replayClient.test.ts), [replayUi.test.tsx](../src/replay/replayUi.test.tsx) |

**Проверка.** `npm test` прошёл, Vitest сообщил **306 тестов в 16 файлах**. `npm run build` прошёл вместе с проверкой TypeScript. Vite предупредил о чанках больше 500 кБ после минификации. Отдельной команды линтера в `package.json` нет. Commit и push не выполнялись. [Скрипты проекта](../package.json)

### Ручная проверка

1. В [панели `/sim/`](https://tymnyy.tw1.ru/sim/) выберите водителя, историческую смену и скорость, затем подготовьте выбор.
2. Откройте Buddee по адресу без `?replay=csv`, перейдите на вкладку Buddee и проверьте ID выбранной смены. До получения актуального выбора кнопка запуска должна быть недоступна.
3. Нажмите **«Начать смену»** один раз. В DevTools проверьте один POST `/api/replay` с `selectionId`, ответ `202`, переход статуса и рост счётчика событий.
4. Кратко отключите сеть и восстановите её. Проверьте `watch_replay` с прежним `runId` и последним `after`, затем убедитесь, что счётчик продолжил расти без повторного учёта событий.
5. Откройте `?replay=csv`, загрузите демо-смену и проверьте локальный старт, паузу и перемотку.

**Условия развёртывания.** Для статической production-сборки размещение должно направлять `POST /api/replay` с origin фронтенда на бэкенд. Vite делает это в dev и preview. Origin страницы должен быть разрешён для watcher. История на клиенте хранится в памяти, а контракт не предоставляет отдельного маркера окончания догоняющего потока. Я не могу подтвердить конфигурацию и поведение production: автоматические тесты использовали моки WebSocket и `fetch`, реальный прогон не запускался. [Vite proxy](../vite.config.ts) · [Маршрутизация WebSocket бэкенда](../../buddee_backend-main/src/server.ts#L56) · Контракт восстановления (`mobile-api (1).md`, строка 243)
