# Buddee — передача разработки на Windows

Buddee — веб-интерфейс водителя и симулятор смены. Он воспроизводит CSV-ленту и смарт-уведомления на виртуальной шкале времени, принимает текстовые и голосовые команды и выгружает журнал. Локальный Mock даёт воспроизводимый режим демонстрации. Продолжать работу можно с этого документа и исходников.

## Окружение и восстановление

1. Установите Git for Windows, Node.js и npm, desktop Chrome и PowerShell. На исходном ПК проверки выполнялись с Node.js **24.15.0** и npm **11.12.1**. Для скриптов голосовых ресурсов нужны Windows `tar.exe`, `curl.exe`, `Resolve-DnsName`, `Expand-Archive` и доступ к официальным источникам по HTTPS. Python нужен для отдельных CSV-инструментов, обычный запуск работает без него.
2. В PowerShell клонируйте ветку `main` из [GitHub](https://github.com/Tymnyy-dev/drivee_frontend). Если GitHub запросит вход, пройдите его штатным способом на новом ПК. Голос и встроенный CSV не требуют токена.

```powershell
git clone --branch main https://github.com/Tymnyy-dev/drivee_frontend.git tymnyy.dev
Set-Location tymnyy.dev
npm ci
npm test
npm run build
git diff --check
```

3. Для локального голоса запустите подготовку ресурсов. Если модель Vosk уже восстановлена из архива, эту загрузку можно пропустить.

```powershell
.\scripts\prepare-vosk.ps1
.\scripts\prepare-piper.ps1
```

Vosk скачивает ZIP `vosk-model-small-ru-0.22`, сверяет SHA-256 и перепаковывает в `public/voice-models/vosk-model-small-ru-0.22.tar.gz`. Для офлайн-подготовки принимает `-ModelZip <путь-к-оригинальному-ZIP>`. Piper использует зафиксированные публикации, сверяет размер и SHA-256 каждого файла по манифесту и размещает файлы в `public/piper/assets`. Для офлайн-подготовки `-SourceAssets <каталог>` требует полный набор из манифеста. При ограничениях сети согласуйте доступ к npm registry, Hugging Face и Alpha Cephei либо подготовьте проверенные исходные файлы на разрешённом компьютере. Чистое восстановление на другом ПК в рамках передачи не выполнялось. [Vosk](../scripts/prepare-vosk.ps1) · [Piper](../scripts/prepare-piper.ps1) · [манифест](../scripts/piper-assets-sha256.json) · [лицензии](../public/piper/THIRD-PARTY-NOTICES.md).

4. Выберите один профиль запуска. Для ручной голосовой проверки предпочтителен localhost в Chrome. Откройте встроенный набор заказов, оставьте Mock и проверьте текстовый ввод, затем предоставьте разрешение на микрофон. В тестовой панели подготовьте голос, дождитесь готовности обоих движков и повторите команды. Сохраняйте экспорт диагностики локально, он может содержать транскрипции.

| Команда | Адрес | Профиль |
| --- | --- | --- |
| `npm run dev` | вывод Vite | обычный dev, штатный endpoint |
| `npm run dev:voice-native` | `http://127.0.0.1:5173` | штатный Vosk, Piper запрашивает 4 потока |
| `npm run dev:voice-adaptive` | `http://127.0.0.1:5174` | адаптивный Vosk, Piper запрашивает 4 потока |

Четыре потока требуют cross-origin isolation, иначе используется один. Проверку скорости начинайте с 1.0x. Для ручной регрессии подходят «минимум тысяча», «не больше двух километров», «исключи зону», затем «тридцать семь», «пассажир в салоне», «выключи режим пассажира». Дополнительно проверьте ручное завершение записи, отключение звука и переход через TTL с открытым микрофоном. [Команды npm](../package.json) · [Vite](../vite.config.ts) · [панель диагностики](../src/components/VoiceDiagnostics.tsx).

## Стек

Версии из lockfile: React и React DOM 19.3.1, TypeScript 5.9.3, Vite 6.4.6, Vitest 3.2.7, Papa Parse 5.7.1, Motion 14.14.0, Lucide React 0.511.0, `vosk-browser` 0.0.8. Piper использует `@diffusionstudio/piper-wasm` 1.0.0 для фонемизации, ONNX Runtime Web 1.17.3 и `ru_RU-denis-medium` из закреплённой ревизии. [Lockfile](../package-lock.json) · [подготовка Piper](../scripts/prepare-piper.ps1).

## Карта фронтенда

| Область | Где продолжать работу |
| --- | --- |
| Точка входа, контекст симулятора и адаптивная оболочка | [App](../src/App.tsx), [SimulatorProvider](../src/simulation/SimulatorProvider.tsx), [ResponsiveShell](../src/layout/ResponsiveShell.tsx) |
| Навигация водителя, лента, помощник, оверлей и действия | [DriverApp](../src/driver/DriverApp.tsx), [OrdersScreen](../src/driver/OrdersScreen.tsx), [BuddeeScreen](../src/driver/BuddeeScreen.tsx), [SmartNotificationOverlay](../src/components/SmartNotificationOverlay.tsx), [DriverInputBar](../src/components/DriverInputBar.tsx) |
| Импорт CSV, таймлайн, фильтры и выгрузка | [csvLoader](../src/core/csvLoader.ts), [timeline](../src/core/timeline.ts), [driverState](../src/core/driverState.ts), [logger](../src/core/logger.ts), [EventStream](../src/demo/EventStream.tsx) |
| Владелец смены и связь подсистем | [useShiftSimulator](../src/hooks/useShiftSimulator.ts) |
| Локальные команды | [commandResolver](../src/assistant/commandResolver.ts), [mockFilterCommands](../src/assistant/mockFilterCommands.ts), [MockAssistant](../src/assistant/mockAssistant.ts) |
| Сетевой режим | [wsConfig](../src/assistant/wsConfig.ts), [shiftSocket](../src/assistant/shiftSocket.ts), [wsAssistantBridge](../src/assistant/wsAssistantBridge.ts), [shiftProtocol](../src/assistant/shiftProtocol.ts), [shiftReplies](../src/assistant/shiftReplies.ts) |

Используйте [встроенный CSV](../public/sample-shift/) для первой проверки. Доступ к исходным и производным CSV заказчика и закрытым документам запрашивается отдельно. Схема выгрузки `ts,speaker,order_id,action,bid,text,real_ts`. Resolver получает исходную команду, его нормализация служит интерпретации. На вход WS-сериализатора и в журнал передаётся исходный текст команды. [Логгер](../src/core/logger.ts) · [сериализатор и тесты](../src/assistant/shiftProtocol.test.ts) · [хук](../src/hooks/useShiftSimulator.ts).

## Mock и WebSocket

Mock включён по умолчанию. Чистый Resolver выделяет намерение, числа, единицы, направление ограничения и отрицание. Есть поддержка тысяч, словесных числительных, фильтров цены и подачи, зоны назначения, режима пассажира, тихого режима и отдельного переключателя звука. Зона отправления и неоднозначное «ставь триста» не применяют фильтр. Состояние уточнения живёт в MockAssistant до 15 секунд реального времени. Оно очищается при ответе, отмене, новой самостоятельной команде и сбросе контекста симулятора. Уточнения не используются для принятия заказа или ставки. [Resolver](../src/assistant/commandResolver.ts) · [MockAssistant и тесты](../src/assistant/mockAssistant.test.ts) · [хук](../src/hooks/useShiftSimulator.ts).

Тестируемый сетевой режим воспроизводит события CSV через `/ws/shift`. Адрес настраивается через `VITE_BUDDEE_WS_URL` или UI. Подключение инициируется пользователем. Исходящие события сериализует `shiftProtocol`, входящие разбирает `shiftReplies`, транспорт и восстановление обрабатывают `shiftSocket` и `wsAssistantBridge`. Разрыв останавливает воспроизведение, после восстановления смену продолжают вручную. Голосовые команды не переотправляются. Публичное описание приложения и его тесты покрывают текущий клиент. Для изменений протокола получите у команды бэкенда актуальный закрытый контракт и подтверждение серверной семантики. `/ws` для авторизованного режима реальных заказов и CSV-режим используют разные идентификаторы и сценарии. Авторизация водителя остаётся отдельной задачей. [Публичный WS-документ](ws-contract.md) · [тесты транспортного моста](../src/assistant/wsAssistantBridge.test.ts).

## Голос и срочные уведомления

- Vosk работает локально через браузерный WASM и AudioWorklet с блоками по 512 отсчётов. Штатный endpoint остаётся базовым. Фиксированная пауза `VITE_VOSK_PAUSE_MS` и адаптивный `VITE_VOSK_ADAPTIVE_ENDPOINT=1` используются для экспериментов. В команду попадает финальная транскрипция. [Vosk](../src/voice/voskVoiceInput.ts) · [AudioWorklet](../src/voice/voskCapture.worklet.js).
- При старте записи фиксируется контекст показанного заказа. Замена уведомления или истечение TTL не переносит «бери» на другой заказ. Применимость цели проверяется перед действием. Модель симулятора хранит одно активное уведомление. Семантика одновременно активных уведомлений требует согласования с бэкендом. [Контекст](../src/voice/voiceOrderContext.ts) · [хук](../src/hooks/useShiftSimulator.ts).
- Очередь озвучки отдаёт приоритет ответу на команду, затем уведомлению, затем рекомендации. Начало записи останавливает активный звук. Перед синтезом и воспроизведением проверяется актуальность. Режим пассажира и выключенный звук подавляют озвучку. Текст и журнал сохраняют полное содержание, когда Mock озвучивает краткий вариант уведомления. [Очередь](../src/voice/voicePlaybackQueue.ts) · [политика ответов](../src/voice/voiceReplyPolicy.ts) · [Mock](../src/assistant/mockAssistant.ts).
- Piper синтезирует PCM в worker и применяет скорость через `length_scale / speechRate`. Ключ кеша включает скорость. Доступные тестовые значения: 1.0x, 1.15x, 1.25x, 1.35x, 1.5x. Значение по умолчанию 1.0x. Метки первого PCM и графа измеряют разные этапы и не измеряют момент звука из динамика. [Управление Piper](../src/voice/piperSpeechOutput.js) · [worker](../public/piper/engine.js).

## Проверено и что остаётся

На исходном ПК для передаваемого состояния прошли **285 тестов в 14 файлах**, `npm run build` и `git diff --check`. Vite предупреждает о чанках свыше 500 кБ. Повторить на новом ПК. Физический микрофон и разборчивость при разных скоростях в рамках переноса не проверялись. Практический рубеж задержки менее секунды и качество на мобильных устройствах требуют отдельных измерений. Для демонстрации в первую очередь проверяйте Chrome на Windows и адаптивный интерфейс.

Открытые вопросы к бэкенду: разрешённые браузерные Origin, изолированное окружение и допуск исторического CSV-прогона, жизненный цикл уведомлений при одинаковом времени и после реконнекта, правила корреляции ответов и безопасного тестирования авторизации. До разрешения используйте Mock и локальный тестовый сокет. Дальнейшие задачи: физическая регрессия на новом ПК, подтверждённая интеграция с бэкендом, финальный дизайн и подготовка демонстрации. Локальные диагностические отчёты и архив передаются отдельно от репозитория.
