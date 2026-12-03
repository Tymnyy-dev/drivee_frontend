# SF.4a — браузерная авторизация SERVICE_TOKEN

**PASS в локальных тестах.** Обычный токен водителя остался режимом по умолчанию. Сервисная авторизация добавлена в существующий клиент. **NOT RUN** — подключения к развёрнутому серверу, LLM и серверный ASR. Реальный токен не использовался.

## Проверенный контракт

Прочитан `%USERPROFILE%/Downloads/buddee_backend-main (5).zip`, ZIP-комментарий `aac0891e4de22f1f0169b9bdd09ea84a1f3ac625`, SHA-256 `CEA5FFB2CBDC04C7443E1045CB7662920600C3B3BA892D95C69835F6278BDA56`. Серверные пути ниже относительны корню архива. Развёртывание ревизии, разрешение двух Origins, включение LLM и допуск тестовых смен сообщил backend-разработчик. Эти сведения не подтверждались сетевым вызовом. [Сводка контракта](BACKEND_CONTRACT.md)

| Проверка по исходникам | Результат |
|---|---|
| Браузерный handshake | `wss://tymnyy.tw1.ru/ws/shift`, подпротоколы `buddee.driver.v1` и `bearer.<SERVICE_TOKEN>`, сервер выбирает `buddee.driver.v1`. Backend проверяет allowlist Origin. Браузерская ветка при запрещённом Origin возвращает 403, при некорректной авторизации в этой ветке — 401. Обычный driver Bearer сохраняется. Источники `src/server.ts:27–33,86–145`, `src/server/auth.ts:31–36,69–72,106–110`, `docs/mobile-api.md:143–174`, `test/service.test.mjs:81–142`. |
| Личность и сообщения | Сервисные запросы требуют верхнеуровневый `driver_id` — строку после trim от 1 до 80 символов без управляющих символов. Строки `"701"` и `"driver-701"` — разные actor ID. Числовой `shift_start.payload.driver_id` остаётся значением из CSV. Ответы после маршрутизации помечены actor ID. Ошибки до маршрутизации могут быть без него. Источники `src/assistant/driver-id.ts:5–39`, `src/assistant/socket.ts:39–66,94–126`, `src/assistant/commands/shift-start.ts:6–14`. |
| Сессия и аудио | Backend закрепляет бинарный поток за actor из последнего `audio_start` на соединении и направляет кадры в соответствующую DriverSession. `audio_start`, `audio_end`, `audio_cancel` — JSON с actor ID, бинарные Opus-кадры остаются прежними. После `audio_end` ожидаются `transcript` и ответы с его `reply_to_event_id`. Распознавание само передаёт текст в обработку команды. Источники `src/assistant/socket.ts:69–92,116–123`, `src/assistant/driver-session.ts:244–305`, `docs/mobile-api.md:117–141`. |
| Движок ASR | Backend выбирает Whisper или GigaAM посредством `ASR_ENGINE`. `WHISPER_ENABLED=1` включает серверный голос в целом. Возможен быстрый путь через Vosk. Распознавание на UI называется «Серверное распознавание», переключателя провайдера нет. Источники `src/assistant/speech/gigaam-client.ts:5–9`, `src/assistant/speech/transcribe.ts:3–7,206`, `src/assistant/commands/audio.ts:41–73`. |

## Реализация

- В CSV-режиме выберите **WebSocket → Авторизация → Сервисный токен**. Если поле **ID серверного водителя** пустое, используется строковое представление `driver_id` выбранной CSV-смены. Если backend выдал отдельную форму actor ID, введите её явно. Без валидного значения подключение отключено. Числовой payload смены берётся отдельно из CSV. При смене CSV-водителя, от которого зависел actor ID, старое соединение закрывается. [Валидация](../src/assistant/wsConfig.ts#L17) · [Смена CSV-личности](../src/hooks/useShiftSimulator.ts#L604)
- Сервисные JSON, включая снимки reconnect, маркируются одним actor ID. Ответы с чужим или отсутствующим ID отбрасываются до обработки аудио и состояния. Неадресованные ранние ошибки показывают только общую диагностику. `event_id`, проверка поколения и `reply_to_event_id` сохранены. Активное уведомление восстанавливается с исходной временной меткой и остатком TTL. Команды и записи с неизвестным исходом не повторяются. [Кодирование](../src/assistant/shiftProtocol.ts#L118) · [Мост](../src/assistant/wsAssistantBridge.ts#L123) · [Входящий фильтр](../src/assistant/wsAssistantBridge.ts#L227)
- Токен остаётся в памяти приложения и активного транспорта. Смена типа авторизации и уход из WebSocket-режима очищают сервисный токен. Отключение соединения оставляет форму в памяти текущей страницы для ручного переподключения. После перезагрузки форма сбрасывается. Токен не отправляется в JSON, настройки или логи. Транспорт отбрасывает ответ, содержащий исходный токен, включая Unicode-экранирование. [Форма](../src/demo/SimulationControls.tsx#L113) · [Смена режима](../src/hooks/useShiftSimulator.ts#L1213) · [Фильтр чувствительных ответов](../src/assistant/shiftSocket.ts#L129)
- Лента и уведомления в конкурсном режиме по-прежнему передаются по исходным событиям. Сервисный `state_sync` не удаляет заказ из снимка и не блокирует повторное записанное уведомление. [Регрессия конкурсного прогона](../src/driver/driverNavigation.integration.test.tsx#L261)

## Изменённые файлы

| Файлы | Изменение |
|---|---|
| [wsConfig.ts](../src/assistant/wsConfig.ts), [shiftProtocol.ts](../src/assistant/shiftProtocol.ts), [wsAssistantBridge.ts](../src/assistant/wsAssistantBridge.ts), [shiftSocket.ts](../src/assistant/shiftSocket.ts) | Сервисная идентификация, конверты и restore, фильтрация входящих сообщений. |
| [useShiftSimulator.ts](../src/hooks/useShiftSimulator.ts), [SimulationControls.tsx](../src/demo/SimulationControls.tsx) | Выбор авторизации, привязка CSV, конфигурация в памяти, нейтральные подписи ASR. |
| [wsConfig.test.ts](../src/assistant/wsConfig.test.ts), [wsAssistantBridge.test.ts](../src/assistant/wsAssistantBridge.test.ts), [driverNavigation.integration.test.tsx](../src/driver/driverNavigation.integration.test.tsx), [replayUi.test.tsx](../src/replay/replayUi.test.tsx) | Негативные ID и чужие ответы, подпротоколы, Opus и transcript, reconnect, отсутствие сохранения токена и конкурсный поток. |
| [AI_HANDOFF.md](AI_HANDOFF.md), [SEMIFINAL_PLAN.md](SEMIFINAL_PLAN.md), [BACKEND_CONTRACT.md](BACKEND_CONTRACT.md) | Состояние реализации и передача этапа SF.4b. |

## Приёмка

| Проверка | Статус | Результат |
|---|---|---|
| Стартовый Git | PASS | Чистая ветка `main`, HEAD `9c03f44`, основной checkpoint `fd5d052`, `ahead 2` относительно локальной ссылки `origin/main`. |
| Целевые тесты | PASS | 165/165 в 5 файлах. `npm.cmd test -- src/assistant/wsConfig.test.ts src/assistant/wsAssistantBridge.test.ts src/driver/driverNavigation.integration.test.tsx src/voice/whisperAudioSession.test.ts src/replay/replayUi.test.tsx`. |
| `npm.cmd test` | PASS | 497/497 в 22 файлах, на 6 больше базовых 491. |
| `npm.cmd run build` | PASS | TypeScript и Vite завершились с кодом 0. Vite предупредил о чанках больше 500 kB. |
| `git diff --check` | PASS | Без ошибок. |
| Развёрнутый backend, ASR и браузер с микрофоном | NOT RUN | Проверки выполнялись с подменным сокетом и синтетическими токенами. Выбор движка и доступность обоих серверных ASR независимо не подтверждены. |
| Условие конкурса | BLOCKED при отсутствии `driver_id` | Неизвестно, есть ли ID в официальном комплекте. Текущий импорт без `shifts.csv` требует ID в событиях, а legacy `shift_start` требует числовой ID в payload. При отсутствии поля сначала согласовать метаданные и отдельное изменение загрузчика. Введённая строка actor это условие не восполняет. |

Pricing, рекомендации, формат журнала, голосовой контекст заказа и соседние репозитории сохранены. Gateway не добавлен. Рабочие изменения SF.4a оставлены без commit/push.

## Ручная инструкция для SF.4b

Выполнять после отдельного разрешения на SF.4b. Нужны согласованные тестовый CSV, числовой driver ID, серверный actor ID и токен.

1. В PowerShell из корня `drivee_frontend` запустите `npm.cmd run dev:voice-native`. Откройте [режим CSV на 127.0.0.1:5173](http://127.0.0.1:5173/?replay=csv). Для второго профиля используйте `npm.cmd run dev:voice-adaptive` и [127.0.0.1:5174](http://127.0.0.1:5174/?replay=csv). Эти Origins указал backend-разработчик.
2. Загрузите разрешённую тестовую смену. Выберите **WebSocket → Сервисный токен**. Оставьте actor пустым только если команде подтверждён десятичный ID из CSV как серверная личность. Иначе введите точный согласованный actor ID. Введите токен в поле **SERVICE_TOKEN** только в открытом приложении.
3. Нажмите **Подключить**. Дождитесь статуса **Подключено**, затем запустите тестовую смену. Проверьте текстовую команду без ставки, например запрос текущих фильтров. Запишите только статус и обезличенные типы ответа. Снимки handshake-заголовков и сетевые дампы не сохраняйте.
4. Выберите **Серверное распознавание**, разрешите микрофон, произнесите контрольную фразу и завершите запись. Проверьте одну транскрипцию и связанные ответы. Отдельно проверьте отмену до `audio_end` и разрыв на безопасной команде без повторной отправки. Движок подтвердите по серверной конфигурации или диагностике, согласованной с разработчиком.
5. Остановите тест, отключите WebSocket и закройте страницу. После осознанного запуска SF.4b документируйте runtime отдельно от проверок SF.4a.
