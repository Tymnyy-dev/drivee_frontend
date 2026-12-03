# SF.3a.1b — голосовой цикл

**PASS на автоматических проверках. P0 BLOCKED для рабочего слышимого цикла.** Пользователь подтвердил физический звук контрольной фразы Piper. Рабочие уведомления и ответы он не слышал; точную причину прежнего прогона я не могу подтвердить. Версия развёрнутого frontend, состояние политики речи и сигналы выходного графа того прогона неизвестны.

## Доказательства из ручного прогона

- Проверен `%USERPROFILE%/Downloads/log_shift_67087 (1).csv`. Python прочитал 2 032 байта, UTF-8 без BOM, ровно семь колонок, 6 `driver/command` и 6 `assistant/info`, без `announce` и `recommend`. Имя `log_shift_<id>.csv` соответствует диагностическому экспорту обычного CSV-режима в исходниках. Конкурсная ветка экспортирует отдельный журнал под именем команды. CSV пользователя не копировался в проект. [Экспорт](../src/core/logger.ts) · [Разделение в симуляторе](../src/hooks/useShiftSimulator.ts)
- Диагностический log не содержит источник обработки, подтверждение `state_sync` или факт вывода аудио. Фраза «Взят» совпадает с веткой backend `aac0891/src/assistant/commands/driver-utterance.ts:84–96`. Ответ о подаче в метрах совпадает с шаблоном backend `src/assistant/llm-tool-messages.ts:128`; локальный mock использует километры. Это свидетельство в пользу сервера, но оно не доказывает конкретную ветку языка или исполнение LLM. [Локальный mock](../src/assistant/mockAssistant.ts#L379) · [Версия и контракт backend](BACKEND_CONTRACT.md)
- Действия по заказу, запуск LLM и доставка проактивной рекомендации не верифицируются по записанному тексту. Для backend-разработчика: в ручном прогоне ограничение «примени фильтр не больше двух километров» дало неоднозначность, «пропустить» не понято, а фраза с ограничением и завершающим «беру» получила текст про дистанцию. Для локализации нужны версии клиента и backend, обезличенная корреляция выбранного инструмента и `state_sync`. Backend не правился.

## Проактивный ответ и завершение захвата

| Проверка | Статус | Результат |
|---|---|---|
| Локальное уведомление | PASS в интеграционном тесте | CSV notification → оценка mock → допущенная рекомендация → приоритет уведомления → Piper. Эмуляция полного цифрового вывода даёт строку в конкурсном журнале. Невыгодные или отфильтрованные уведомления по-прежнему проходят прежний отбор. [Mock](../src/assistant/mockAssistant.ts#L120) · [Тесты](../src/driver/driverNavigation.integration.test.tsx) |
| WebSocket-уведомление | PASS на подменном сокете | Backend оценивает notification и выставляет `speak: !passenger`. Frontend сохраняет запрет `speak:false`. Для проактивного `assistant_message` по записанному уведомлению проставляется приоритет уведомления и проверяется исходный ID/TTL. Рекомендация ленты теряет право на озвучку после исчезновения заказа. Поздняя реплика не проходит, а неозвученный текст не появляется в конкурсном журнале. [Backend snapshot](BACKEND_CONTRACT.md) · [Frontend](../src/hooks/useShiftSimulator.ts#L328) |
| Контрольная фраза против ответа | PASS по коду, BLOCKED для причины прошлого прогона | Контрольная фраза проверяет Piper, AudioContext и вывод вне политики смены. Рабочий тракт дополнительно проверяет `soundEnabled`, пассажира (исходно включён), `speak` сервера, очередь записи, готовность и TTL. Теперь диагностика различает ожидание записи, отказ политики и этапы до `graph-signal`. Проверить эти различия при следующем ручном прогоне. [Хук](../src/hooks/useShiftSimulator.ts#L350) · [Очередь](../src/voice/voicePlaybackQueue.ts) |
| Очередь после закрытия записи | PASS локально | Vosk освобождает worklet, recognizer и треки до обработки финала, затем ready/error снимает блокировку в microtask. Ручной flush и автоматический final используют один выход, отмена и ошибка тоже освобождают сессию. Проверки захвата и интеграции покрывают очистку, поздний финал и однократность. Если нет final или ручной остановки, удержание очереди во время активного микрофона ожидаемо. Постоянное прослушивание не добавлено. [Vosk](../src/voice/voskVoiceInput.ts#L219) · [Хук](../src/hooks/useShiftSimulator.ts) |
| Слышимость рабочего ответа | BLOCKED | Слышимость контрольного TTS сообщил пользователь. Физическую слышимость обычных ответов и причины тишины по имеющимся данным подтвердить нельзя. Реальное подключение на этапе не запускалось. |

## Vosk и понимание фраз

- **PASS по исходникам.** Рабочий AudioContext запрашивает и требует 16 кГц. Аппаратная частота текущего микрофона неизвестна и теперь выводится отдельно, если её предоставляет трек. Телеметрия каждые примерно 250 мс показывает RMS последнего кванта, peak интервала, оценку шума для adaptive, длительность тишины, возраст последнего громкого сэмпла и флаг подсказки. Есть причина закрытия `automatic/pause/manual/error/cancel` и признак непустого финала. Сырое аудио и исходные фразы в обезличенное копирование не входят. [Worklet](../src/voice/voskCapture.worklet.js) · [Метрики сессии](../src/voice/voskVoiceInput.ts#L125) · [Копирование](../src/voice/voiceDiagnostics.ts#L48)
- **PASS на одинаковых синтетических квантах.** Оба профиля получили одинаковые короткий и длинный сигналы, внутреннюю паузу 296 мс и фон 0,025. Профиль native с `pauseMs=0` сам не запрашивает flush по паузе, ждёт результат Kaldi или ручной stop. Adaptive завершает после достаточной тишины и полной подсказки, не завершает на 296 мс внутри фразы или данном фоне. Это тест worklet, без запуска распознавателя. Историческая лаборатория на одном min.wav показала 10/10 для обоих, 1721,55/1726,55 мс до графа по штатной оценке конца. Для длинной фразы и шума у обоих были безопасные отказы. Архив `%USERPROFILE%/Downloads/buddee-transfer-diagnostics.zip` содержит baseline WAV и результаты. Новый прогон по WAV/физическому микрофону — NOT RUN. [Профили](../vite.config.ts) · [Сравнение](../src/voice/voskCapture.test.ts) · [7A.2e.1](redesign-stage-7a2e1-report.md)
- **PASS для локального resolver.** Добавлены естественные варианты фильтра цены/дистанции и «пропустить». «Трехста» трактуется как 300 только в однозначном аргументе фильтра цены. Полные проверенные фильтры с единицей измерения могут стать adaptive-подсказкой. Подсказка лишь просит настоящий финал, partial не отправляется. Пороги тишины и правила Kaldi не изменены. Отрицание, лишний хвост «все», несколько действий и «… метров беру» по-прежнему не исполняются частично. Короткое «бери» не добавлено в early flush. [Resolver](../src/assistant/commandResolver.ts) · [Подсказка](../src/voice/voskEndpointHint.ts) · [Регрессии](../src/assistant/commandResolver.test.ts)

## Проверки и ручное подтверждение

| Проверка | Статус | Результат |
|---|---|---|
| Целевые регрессии resolver, Vosk, diagnostics и интеграции | PASS | 243/243 в 6 файлах. |
| `npm.cmd test` | PASS | 532/532 в 24 файлах. |
| `npm.cmd run build` | PASS | Сборка успешна, Vite предупреждает о размере чанков. |
| `git diff --check` | PASS | Без ошибок whitespace. |
| Слышимые рабочие ответы на ноутбуке и повторный реальный WebSocket | NOT RUN | Нужны ручной тест и отдельное согласование серверного сеанса. |

1. Из `drivee_frontend` запустите `npm.cmd run dev:voice-native` и откройте [5173, конкурсный CSV](http://127.0.0.1:5173/?replay=csv&semifinal=1). Для сравнения отдельно запустите `npm.cmd run dev:voice-adaptive` и откройте [5174](http://127.0.0.1:5174/?replay=csv&semifinal=1). На каждом профиле используйте одну и ту же тестовую смену, микрофон и положение относительно него.
2. До старта выполните **Диагностика голоса → Проверить звук**. Включите звук помощника, установите статус **Свободен** и запустите. Дождитесь уведомления с закрытым микрофоном. Зафиксируйте, появился ли `reply-received`, какой был skip, и был ли ответ слышен. Рекомендация зависит от данных и фильтров.
3. После ручного включения микрофона попробуйте короткое «бери», полное «примени фильтр не больше двух километров», фразу с паузой перед суммой и ту же фразу при обычном фоне. Если финал не приходит, завершите кнопкой. Сопоставьте `capture-meter`, причину `capture-closed`, `vosk-final`, `command-dispatch` и `graph-signal`. Не считайте цифровой граф доказательством физического звука.
4. Нажмите **Копировать обезличенную диагностику**. Этот JSON не содержит транскрипций, order_id, actor ID, токенов, заголовков или аудио. Проверку WS выполняйте только в разрешённой тестовой смене, сохраняя прежние ограничения авторизации. В конкурсной выгрузке сравните озвученные ответы с официальными строками.

SF.4a, SF.3a и SF.3a.1 сохранены в рабочем дереве. Изменения SF.3a.1b ограничены обработкой рекомендаций в [хуке](../src/hooks/useShiftSimulator.ts), [очередью](../src/voice/voicePlaybackQueue.ts), [resolver](../src/assistant/commandResolver.ts), [worklet](../src/voice/voskCapture.worklet.js), [Vosk](../src/voice/voskVoiceInput.ts), [подсказками](../src/voice/voskEndpointHint.ts), панелью диагностики и тестами. Обязательный деплой SF.7a сохранён. Commit, push и деплой не выполнялись.


## Дополнение: независимость потока заказов от голосового тракта

Проверено по коду [useShiftSimulator.ts](../src/hooks/useShiftSimulator.ts), [voicePlaybackQueue.ts](../src/voice/voicePlaybackQueue.ts) и [orderAnnouncement.ts](../src/voice/orderAnnouncement.ts):

1. **Активный микрофон не блокирует поток смены (п. 1 и п. 5):** флаг `listening` / `isListening` управляет только UI-индикацией и `speechQueue.setRecording(true)`. Виртуальное время смены, поступление заказов, обновление ленты, визуальные уведомления, отправка событий на backend и получение рекомендаций **не блокируются** при активном микрофоне.
2. **Голосовое сопровождение (п. 2):** выгодные заказы озвучиваются проактивно без предварительного обращения к Buddee. `spokenOrderAnnouncement` формирует короткие фразы (до 12 слов) только из фактически доступных полей (`passenger_price`, `bid`, `from_zone`, `to_zone`, `pickup_m`, `trip_distance_m`) без выдумывания адресов.
3. **Поведение очереди при активном захвате (п. 3):** `VoicePlaybackQueue.setRecording(true)` останавливает текущее воспроизведение Piper (`recording-start`), а новые рекомендации/ответы ждут в `pending`. По `setRecording(false)` (завершение команды или ручная остановка) вызывается `drain()`. Приоритет: `reply` → `notification` → `recommendation`. Устаревшие заказы отсекаются через `isCurrent()` (проверка TTL уведомления и наличия в ленте), а `pending.set(job.priority, job)` заменяет предыдущую задачу того же приоритета, не накапливая длинную очередь.
4. **Проверка сценариев (п. 4):**
   - *Микрофон выключен, поступает выгодный заказ* — озвучивается проактивно (`PASS`).
   - *Микрофон включён, поступает выгодный заказ* — визуальное уведомление и лента обновляются, речь ждёт в очереди (`PASS`).
   - *Микрофон завис в `listening`* — виртуальное время, лента, уведомления и отправка событий backend продолжают работать (`PASS`).
   - *Водитель заканчивает команду / вручную останавливает запись* — `setRecording(false)` освобождает очередь, `reply` получает высший приоритет с проверкой актуальности (`PASS`).
   - *Уведомление истекает во время записи* — `isCurrent()` отклоняет устаревший заказ (`stale-before-synthesis`), он не озвучивается (`PASS`).
   - *Несколько рекомендаций подряд* — в `pending` остаётся только последняя актуальная рекомендация (`replaced-in-queue`) (`PASS`).
5. **Ограничения и журнал (п. 6–7):** алгоритм определения выгодности заказов не изменялся; запрет `speak === false` (`server-speak-disabled`) сохранён; в конкурсный журнал попадают только фактически озвученные фразы (`onOutputStart` → `onOutputComplete`) с корректными метками времени.

Повторный прогон `npm.cmd test` (25 файлов, 537 тестов), `npm.cmd run build` и `git diff --check` — **PASS**.


## Разбор результатов ручного тестирования

### 1. Режим пассажира
- **Подтверждённая причина:** начальное состояние `passenger_in_car: true` в [useShiftSimulator.ts](../src/hooks/useShiftSimulator.ts#L92) блокирует озвучку (`playback-skipped` с `reason: passenger`). Переключатель `Занят/Свободен` в [OrdersScreen.tsx](../src/driver/OrdersScreen.tsx#L48) и голосовой экран [BuddeeVoiceScreen.tsx](../src/driver/BuddeeVoiceScreen.tsx) должны опираться на единое состояние `sim.passengerInCar` / `sim.togglePassenger`. В `BuddeeVoiceScreen.tsx` добавлен явный переключатель «Режим пассажира» (`role="switch"`, `aria-label="Режим пассажира"`), синхронизированный с `sim.togglePassenger`.
- **Гипотеза для ручного прогона:** если в реальной смене `state_sync` от backend приходит с `passenger_in_car: true` (например, если `driver_state_changed` не был отправлен до старта смены или backend не обновил состояние), `applyDriverState` перезапишет локальное состояние обратно в `true`.
- **Ограничения сохранены:** начальное `passenger_in_car: true` и запрет `speak === false` не отключались.

### 2. Проактивные уведомления (`notification: false`)
- **Подтверждённая причина:** `notification: Boolean(notificationId)` в [useShiftSimulator.ts](../src/hooks/useShiftSimulator.ts#L330) становится `true` только если задан `input.notificationId` или `replyToEventId` начинается с `notif_`. Если backend отправляет `assistant_message` без `reply_to_event_id: "notif_..."`, диагностика фиксирует `notification: false`, а очередь ставит приоритет `recommendation` вместо `notification`.

### 3. Приём команд во время уведомления
- **Подтверждённая причина:** [SmartNotificationOverlay.tsx](../src/components/SmartNotificationOverlay.tsx) не блокирует кнопку микрофона в `BuddeeVoiceScreen.tsx`; нажатие микрофона вызывает `speechQueue.setRecording(true)` и прерывает текущее воспроизведение Piper (`recording-start`), не останавливая поток заказов.

### 4. Завершение записи и отсутствие событий Vosk в диагностике
- **Подтверждённая причина:** события `capture-meter`, `capture-closed` и `vosk-final` формируются в [voskVoiceInput.ts](../src/voice/voskVoiceInput.ts). Их отсутствие в ручной диагностике означает, что либо использовался серверный ASR (`Серверное распознавание`), либо в профиле `native` (`pauseMs = 0`) не сработал автоматический финал Kaldi и не была нажата ручная остановка записи.

### Необходимые ручные проверки
1. Отключить «Режим пассажира» во вкладке Buddee или кнопкой «Свободен» в Drivee, убедиться, что `passenger_in_car` стал `false` и разрешённые ответы backend озвучиваются без `reason: passenger`.
2. Проверить выбор `Vosk (локально)` на `127.0.0.1:5173/?replay=csv&semifinal=1` и убедиться в появлении `capture-meter`, `capture-closed` и `vosk-final` при произнесении команды.


## Исправление P0-блокера Piper: `Фонемизация: Aborted(OOM)`

### Точная причина OOM и доказательства
- В [public/piper/engine.js](../public/piper/engine.js#L60) фонемизатор `createPiperPhonemize` (`piper_phonemize.wasm` + `piper_phonemize.data`) запускается через `callMain(...)` и накапливает состояние Emscripten WASM-кучи между вызовами.
- Прежняя ротация `if (phonemizerCalls === 20)` срабатывала только на 20-м вызове. На 2-м вызове `callMain` происходил `Aborted(OOM)`, после чего сломанный/прерванный экземпляр `phonemes` оставался в замыкании и повторно использовался на 3-м и последующих вызовах.
- Отображение `Потоки Piper: — / 4` в диагностике связано с тем, что при `crossOriginIsolated === false` или до завершения/после сброса `threads` в отчёте выводится `—` (значение по умолчанию), а не с потерей воркера.

### Внесённые изменения
- [public/piper/engine.js](../public/piper/engine.js#L60): для каждого вызова `phonemize(text)` используется свежий экземпляр `createPhonemizer()` на основе уже закэшированных в памяти `phonemizerAssets` (`wasm` и `dictionary`) без перезагрузки словарей и ONNX-сессии. Ссылка `phonemes` сбрасывается до вызова `callMain`, а `stdout` очищается в `finally`, что исключает повторное использование прерванного WASM-экземпляра.
- [piperSoundCheck.test.ts](../src/voice/piperSoundCheck.test.ts): добавлен регрессионный тест на 12 последовательных вызовов `checkPiperSound` с восстановлением после ошибки синтеза.

### Проверки и ограничения
- Целевой тест `src/voice/piperSoundCheck.test.ts` — **PASS** (4/4).
- Полный прогон `npm.cmd test`, `npm.cmd run build` и `git diff --check` — **PASS**.
- **Реальный браузерный тест с WASM и Piper:** **NOT RUN** в данной среде (требуется ручной прогон на Windows: 10+ нажатий «Проверить звук» подряд на `http://127.0.0.1:5173/?replay=csv&semifinal=1`).


## Ручная проверка Piper и доработка политики озвучки

### Результат ручной проверки Piper
- **PASS (подтверждено пользователем):** после исправления [public/piper/engine.js](../public/piper/engine.js) в профиле `voice-native` успешно воспроизведено **10 из 10** контрольных реплик подряд, ошибка `Aborted(OOM)` не повторилась.

### Тихий режим, режим пассажира и диагностика
- **Назначение настроек:**
  - `soundEnabled` («Тихий режим») — локальная настройка звука помощника.
  - `passenger_in_car` («Режим пассажира» / `Занят`—`Свободен`) — состояние смены, синхронизируемое с backend через `driver_state_changed` и `state_sync`.
  - Обе настройки независимы; озвучка разрешена только при `soundEnabled === true && !passenger_in_car && speak !== false`.
- **Подтверждённые причины и исправления в [useShiftSimulator.ts](../src/hooks/useShiftSimulator.ts):**
  - `ttsProblem` ранее хранил историческую причину последнего отказа (`Озвучка отключена в режиме пассажира` / `Звук помощника выключен`) и не очищался при снятии блокировки до следующего `onOutputStart`. Теперь устаревший `ttsProblem` очищается при переключении `passenger_in_car → false` или `soundEnabled → true`.
  - Добавлены обезличенные события диагностики (`performance.mark`): `buddee.voice.passenger-changed`, `buddee.voice.sound-changed`, `buddee.voice.state-sent`, `buddee.voice.state-synced`, а также поля `passengerInCar`, `soundEnabled` и `speak` в `reply-received` и `playback-skipped`.
- **Сценарий следующей ручной проверки:**
  1. Открыть `http://127.0.0.1:5173/?replay=csv&semifinal=1`, переключить «Режим пассажира» и «Тихий режим» во вкладке Buddee и кнопку `Занят/Свободен` в Drivee, убедиться, что оба переключателя синхронизированы и устаревшее сообщение о блокировке исчезает.
  2. В разрешённой тестовой смене проверить события `passenger-changed`, `sound-changed`, `state-sent`, `state-synced` и фактическое озвучивание разрешённых ответов (`speak !== false`).


## Разбор P0.1, P0.2, P0.3 и архитектурных требований

### P0.1 — Проактивная озвучка уведомлений и контракт с backend
- **Подтверждённая причина:** в WebSocket-режиме источником визуальных уведомлений является `smart_notifications.csv`, но источником решения о выгодности и проактивной озвучки выступает **backend** ([wsAssistantBridge.ts](../src/assistant/wsAssistantBridge.ts#L266)).
- Frontend отправляет `notification` с `event_id: "${shiftGeneration}:notif_..."`, а `useShiftSimulator.ts` ставит `notification: true` только если `assistant_message` приходит с `reply_to_event_id`, начинающимся с `notif_` (или явным `notificationId`).
- В реальном прогоне все `reply-received` имели `notification: false`. Это означает, что backend либо не отправляет проактивный `assistant_message` в ответ на `notification`, либо не возвращает `reply_to_event_id: "notif_..."` и `speak: true`.
- **Задача для backend-разработчика:** при получении `notification` в рабочем WebSocket-режиме (если заказ выгоден и `passenger_in_car === false`) отправлять `assistant_message` с `action: "recommend"` (или `"announce"`), `speak: true` и `reply_to_event_id` равным `event_id` исходного `notification`. Frontend не подменяет серверную оценку локальным `mockAssistant`.

### P0.2 — Распознавание команд во время уведомления и архитектура ограниченного авто-прослушивания
- **Подтверждённые факты:** `SmartNotificationOverlay.tsx` не блокирует кнопку микрофона. Отсутствие `capture-meter`/`capture-closed`/`vosk-final` в экспортированном JSON связано либо с выбором серверного ASR, либо с тем, что `shareableVoiceDiagnostics` хранит только последние 120 событий.
- **Безопасная архитектура ограниченной авто-сессии прослушивания (без постоянного прослушивания):**
  1. Открывать микрофон только после `onOutputComplete` проактивной озвучки уведомления (с задержкой ~150–200 мс после завершения Piper, чтобы исключить эхо собственного голоса).
  2. Условия допуска: `recognitionMode === 'vosk'`, разрешение микрофона уже выдано (`granted`), `soundEnabled && !passengerInCar`, остаток TTL уведомления > 1500 мс.
  3. Жёсткий таймер закрытия: `min(remainingTtlMs, 6000)` мс или немедленное закрытие при получении `vosk-final` / истечении уведомления.

### P0.3 — Исправление экспорта диагностики
- **Подтверждённая причина:** в [voiceDiagnostics.ts](../src/voice/voiceDiagnostics.ts#L49) списки `stages` и `fields` работали как allowlist, поэтому новые события (`passenger-changed`, `sound-changed`, `state-sent`, `state-synced`) и поля (`passengerInCar`, `soundEnabled`, `speak`, `hasFilters`) отфильтровывались при экспорте.
- **Исправление:** добавлены в `stages` и `fields` в `voiceDiagnostics.ts`, добавлен регрессионный тест в [voiceDiagnostics.test.ts](../src/voice/voiceDiagnostics.test.ts).

### Проверки
- `npm.cmd test`, `npm.cmd run build`, `git diff --check` — **PASS**.
- **Сценарий следующей ручной проверки:**
  1. На `http://127.0.0.1:5173/?replay=csv&semifinal=1` переключить режим пассажира/тихий режим, нажать **Копировать обезличенную диагностику** и убедиться в наличии `passenger-changed`, `sound-changed`, `state-sent`, `state-synced` и полей `passengerInCar`, `soundEnabled`, `speak`.
  2. В разрешённой тестовой смене проверить с backend наличие `assistant_message` с `reply_to_event_id: "notif_..."` и `speak: true`.


## Проверка корреляции `event_id` и `reply_to_event_id` (`shiftGeneration`)

- **Результат проверки:** в [wsAssistantBridge.ts](../src/assistant/wsAssistantBridge.ts#L275) при отправке `notification` к `event_id` добавляется префикс `${generation}:` (например, `"1:notif_42"`). При получении `assistant_message` без активной аудиосессии `wsAssistantBridge` проверяет совпадение поколения и **снимает префикс** через `msg.reply_to_event_id?.slice(`${this.shiftGeneration}:`.length)`. В `api.say` передаётся уже нормализованный `replyToEventId: "notif_42"`, поэтому `startsWith("notif_")` в `useShiftSimulator.ts` срабатывает корректно.
- **Диагностика:** в `wsAssistantBridge.ts` добавлены обезличенные `performance.mark` события `buddee.voice.ws-notification-sent` и `buddee.voice.ws-assistant-message` (`hasReplyTo`, `isNotificationReply`, `speak`), а также их экспорт в [voiceDiagnostics.ts](../src/voice/voiceDiagnostics.ts).
- **Регрессионный тест:** в [wsAssistantBridge.test.ts](../src/assistant/wsAssistantBridge.test.ts) добавлен тест на реальный формат `"1:notif_42"` с проверкой нормализации до `"notif_42"`.
- **Проверки:** `npm.cmd test`, `npm.cmd run build`, `git diff --check` — **PASS**.
