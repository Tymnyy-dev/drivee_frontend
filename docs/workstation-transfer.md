# Buddee — перенос на новый Windows-ПК

Репозиторий — [Tymnyy-dev/drivee_frontend](https://github.com/Tymnyy-dev/drivee_frontend), ветка `main`. Архив `buddee-assets.zip` содержит только ресурсы Vosk/Piper, отсутствующие в чистом checkout. Файлы `buddee-assets.manifest.json` и `buddee-assets.zip.sha256` нужны для проверки. [Загрузка Vosk](../src/voice/voskVoiceInput.ts#L68) · [Загрузка Piper](../public/piper/engine.js)

## 1. Получить точный checkpoint

Для воспроизведения использовались Windows, Node.js 24.15.0 и npm 11.12.1. Установите эти версии или совместимую среду, которую проверите командами ниже. Понадобится Git с доступом на чтение репозитория. В PowerShell:

```powershell
git clone --branch main https://github.com/Tymnyy-dev/drivee_frontend.git
Set-Location drivee_frontend
$checkpoint = git log origin/main -1 --format=%H --fixed-strings '--grep=chore: checkpoint Buddee replay and voice integration'
if (-not $checkpoint) { throw 'Checkpoint не найден на origin/main' }
Write-Output $checkpoint
git switch -c buddee-workstation $checkpoint
node -v
npm -v
npm ci
```

Команда `git log` выводит точный SHA checkpoint. Сверьте его с отчётом перед работой. Документ находится внутри самого checkpoint, поэтому SHA собственной ревизии определяется из Git, а числовое значение после публикации фиксируется в отчёте `workstation-transfer-report.md`.

## 2. Восстановить и проверить ресурсы

Положите ZIP, JSON-манифест и файл контрольной суммы в одну папку вне клона. Подставьте фактический путь вместо `C:\Transfer\Buddee`. Запустите из корня клона:

```powershell
$transfer = 'C:\Transfer\Buddee'
$zip = Join-Path $transfer 'buddee-assets.zip'
$manifest = Get-Content -Raw -Encoding UTF8 (Join-Path $transfer 'buddee-assets.manifest.json') | ConvertFrom-Json
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash -ine $manifest.archive.sha256) {
    throw 'SHA-256 архива не совпадает'
}
$expected = (Get-Content -LiteralPath (Join-Path $transfer 'buddee-assets.zip.sha256')).Split(' ')[0]
if ($expected -ine $manifest.archive.sha256) { throw 'Два источника SHA-256 не совпадают' }
Expand-Archive -LiteralPath $zip -DestinationPath (Get-Location).Path
foreach ($entry in $manifest.files) {
    $file = Get-Item -LiteralPath $entry.path -ErrorAction Stop
    if ($file.Length -ne $entry.bytes -or
        (Get-FileHash -Algorithm SHA256 -LiteralPath $file.FullName).Hash -ine $entry.sha256) {
        throw "Файл не совпадает с манифестом: $($entry.path)"
    }
}
npm test
npm run build
npm run dev
```

ZIP распаковывается поверх корня клона с каталогом `public/`. Не добавляйте модельные файлы в Git. `npm ci` восстанавливает зависимости из lock-файла, а `npm run build` создаёт новый `dist`. [Исключения Git](../.gitignore) · [Скрипты проекта](../package.json)

## 3. Проверить Buddee

1. **CSV/mock.** Откройте [локальный CSV-режим](http://localhost:5173/?replay=csv). В меню смены оставьте **Buddee → Локальный**, нажмите **«Открыть демо-смену»**, затем **«Старт»**. Проверьте ленту и диалог. Встроенный образец входит в Git. [Загрузчик](../src/core/csvLoader.ts#L240) · [Панель](../src/demo/SimulationControls.tsx)
2. **Vosk и Piper.** В CSV/mock откройте Buddee или панель диалога. Подготовьте Vosk и разрешите микрофон при записи. Для слышимого ответа включите озвучку и выключите «Пассажир в салоне». Используйте нейтральную тестовую фразу. На телефоне потребуется HTTPS и разрешение микрофона, а `localhost` относится к тому устройству, где работает браузер. [Голосовой тракт](../src/hooks/useShiftSimulator.ts#L910) · [Политика звука](../src/voice/voiceReplyPolicy.ts#L1)
3. **Общий replay.** Откройте [корневой URL](http://localhost:5173/). На вкладке Buddee видны статус подключения и выбор, если он подготовлен. Watcher анонимный. Локальный Vite направляет кнопку запуска на общий сервер, поэтому не запускайте чужой или рабочий прогон для проверки одного лишь отображения. Для теста запуска нужна выделенная подготовленная смена. [Режимы](../src/replay/useServerReplay.ts#L5) · [Маршрут POST](../vite.config.ts#L8)
4. **Авторизованный WS.** В разделе **Buddee → WebSocket** введите ID и токен в поля формы. Фактический адрес помощника — `wss://tymnyy.tw1.ru/ws/shift`. Значения хранятся в памяти вкладки и исчезают при перезагрузке. Не переносите их через `.env`, конфигурационные файлы или сетевые экспорты. Подключение зависит от разрешённого Origin. Для проверки голоса или текста используйте отдельную учётную запись и среду без рабочих мутаций. [Авторизация](driver-websocket-auth-report.md) · [Риски демонстрации](buddee-final-readiness-audit.md)
5. **Whisper.** Подтверждена совместимость Opus с декодером в desktop Chrome/Edge на синтетическом PCM. Готовность production Whisper, физический микрофон и мобильные браузеры следует проверять отдельно. После возможной отправки `audio_end` при неопределённом результате не повторяйте потенциально выполненное действие без проверки состояния. [Проверка Opus](whisper-opus-compatibility-report.md) · [Инструкция 3C](whisper-ui-integration-report.md)

## 4. Продолжить работу в Codex

Откройте в Codex папку нового клона и проверьте `git status --short --branch` и `git log -1 --oneline`. Начните чат в этом проекте и дайте ссылку на нужный отчёт в `docs`. Состояние прежних локальных чатов, настройки Codex, системные профили, секреты и разрешения браузера этим переносом не восстанавливаются.

В перенос не входят backend/simulator/web, прототип Piper, сторонние приватные данные, локальные диагностики, кэши, старый ZIP и результаты сборки. Ссылки на соседние архивы исходников и приложенный контракт в отчётах служат доказательной базой предыдущих аудитов. Для автономной проверки Opus скрипту дополнительно нужны соответствующий архив бэкенда и тестовая копия его декодера, как указано в [отчёте 3B.1](whisper-opus-compatibility-report.md). Для обычного запуска фронтенда и `npm test` эти архивы не требуются.
