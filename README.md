# Drivee — Симулятор смены водителя и интерфейс ИИ-помощника

Адаптивное веб-приложение (ПК + телефон) для проигрывания смен из CSV-данных кейса Drivee в реальном времени с подключением ИИ-помощника, голосовым вводом/озвучкой и выгрузкой `log.csv`.

## Быстрый старт (Frontend)

```bash
npm install
npm run dev
```

Приложение откроется на `http://localhost:5173`.
Для проверки интерфейса без больших CSV нажмите **«Открыть демо-смену»** (в `public/sample-shift/` лежит тестовая смена в финальном формате).

> **Важно для телефона:** браузеры разрешают микрофон только на `localhost` или `https://` (`wss://` для WebSocket). При демонстрации с телефона открывайте приложение через HTTPS.

## Нарезка смены из полных CSV (`scripts/prepare_shift.py`)

Скрипт читает большие таблицы (`feed_snapshots.csv`, `orders.csv`, `smart_notifications.csv`, `bids.csv`) кусками (`--chunksize`), не упираясь в память.

```bash
pip install -r scripts/requirements.txt

# Посмотреть первые 10 смен из shifts.csv
python scripts/prepare_shift.py --input-dir ./full_data --list-shifts 10

# Вырезать смену в формате финала (без reaction_ts, status, final_price, cancel_ts, bids.csv)
python scripts/prepare_shift.py --input-dir ./full_data --output-dir ./data/shift_1042 --shift-id 1042 --final-like

# Вырезать 15-минутный кусок смены (как на финале)
python scripts/prepare_shift.py --input-dir ./full_data --output-dir ./data/shift_1042_15m --shift-id 1042 --duration-min 15 --final-like
```

## Подключение бэкенда (Node.js + Vosk + Piper + PostgreSQL/PostGIS)

- Контракт WebSocket описан в [docs/ws-contract.md](docs/ws-contract.md).
- Адаптер WebSocket находится в `src/assistant/wsAssistantBridge.ts`.
- Пока бэкенд не запущен, в настройках (иконка шестерёнки в шапке) по умолчанию активен локальный `MockAssistant`.

## Проверки

```bash
npm test
npm run build
```
