# Контракт WebSocket для ИИ-помощника водителя (Drivee)

**Стек:**
* **Frontend:** React + TypeScript + Vite (веб-симулятор смены для ПК и телефона)
* **Backend:** Node.js + WebSocket + **PostgreSQL / PostGIS**
* **Голос (STT / TTS):** **Vosk** (потоковое распознавание речи) + **Piper** (синтез речи)

---

## 0. Общие правила

* **Транспорт:** один WebSocket-канал `ws://<host>/ws/shift` (для демо с телефона обязательно `wss://<domain>/ws/shift`, так как мобильные браузеры блокируют микрофон на небезопасном `http://` / `ws://`).
* **Типы фреймов в одном WebSocket:**
  * **Текстовые фреймы (JSON, UTF-8):** все события смены, команды, метаданные и результаты распознавания. У каждого JSON есть поле `type`.
  * **Бинарные фреймы (Binary / `ArrayBuffer`):** аудиопоток с микрофона (Frontend → Backend для Vosk) и синтезированный голос (Backend → Frontend от Piper).
* **Виртуальное время (`ts`):** `"YYYY-MM-DD HH:MM:SS"` (местное время из CSV). Передаётся фронтендом в каждом событии. Бэкенд опирается только на `ts` из сообщения, а не на часы сервера (в симуляторе есть пауза, перемотка и ускорение `1×`, `2×`, `5×`, `10×`).
* **Реальное время (`real_ts`):** `"YYYY-MM-DD HH:MM:SS.SSS"` (с миллисекундами). Фиксируется фронтендом для подсчёта задержки в `log.csv`.
* **Правило 4.7 (не заглядывать в будущее):** фронтенд **не передаёт** поля `status`, `final_price`, `cancel_ts`, `reaction_ts`, `outcome`, а также `shift_end`, `rides`, `earnings`.
* **Финальные данные:** на финале выдаётся новая смена на 10–15 минут в CSV, которой нет в PostgreSQL, поэтому фронтенд **всегда** передаёт события текущей ленты и детали заказов из CSV по WebSocket. PostgreSQL + PostGIS на бэке используется для справочников (`zone_demand`, `zone_distances`, гео-аналитика зон) и истории.
* **Сброс контекста:** при получении нового `shift_start` бэкенд сбрасывает состояние предыдущей смены на этом соединении.

---

## 1. Аудио-пайплайн: Vosk (STT) и Piper (TTS)

### 1.1. Входящий голос (Frontend → Vosk)
Чтобы уложиться в задержку **`< 1 сек`** по критерию «Скорость», аудио нужно передавать **потоком во время речи**, а не одним файлом после её окончания:
1. Фронтенд захватывает микрофон через `AudioWorklet` и переводит сигнал в **PCM 16-bit signed little-endian, mono, 16 000 Hz** (без WAV-заголовка).
2. Перед началом передачи звука фронт шлёт JSON `audio_start`.
3. Во время речи фронт шлёт **бинарные фреймы** чанками по ~125–250 мс (`4000–8000` байт). Бэкенд сразу скармливает их в `recognizer.acceptWaveform(chunk)` и может возвращать промежуточные гипотезы `stt_partial`.
4. Как только водитель закончил говорить (отпустил кнопку или сработал VAD паузы), фронт фиксирует `real_ts` и шлёт JSON `audio_end`.
5. Бэкенд вызывает `recognizer.finalResult()`, шлёт на фронт `stt_final` (для записи команды водителя в транскрипт и `log.csv`) и сразу обрабатывает команду.

### 1.2. Исходящий голос (Piper → Frontend)
1. Бэкенд генерирует озвучку через **Piper** в формате **WAV (PCM 16-bit mono)** (обычно 16 000 или 22 050 Hz — зависит от выбранной модели Piper).
2. Сначала отправляется JSON `assistant_message` с флагом `has_audio: true`.
3. Сразу следующим сообщением в том же WebSocket-соединении (в TCP порядок гарантирован) отправляется **бинарный фрейм с полным WAV-буфером**.
4. Фронтенд декодирует WAV через `AudioContext.decodeAudioData()`, запускает воспроизведение и **в момент старта звука** фиксирует `real_ts` помощника для `log.csv`.

> **Важно для телефона:** браузеры (iOS Safari / Android Chrome) блокируют воспроизведение `AudioContext`, пока не было первого касания экрана. Фронтенд разблокирует `AudioContext` при нажатии кнопки «Пуск» / «Микрофон».

---

## 2. Сообщения Frontend → Backend

### 2.1. `shift_start` — старт смены
Отправляется при старте проигрывания смены.

```json
{
  "type": "shift_start",
  "event_id": "evt_1",
  "ts": "2026-03-14 18:00:00",
  "payload": {
    "shift_id": 1042,
    "driver_id": 87,
    "driver_zone": 12,
    "passenger_in_car": false,
    "filters": {
      "min_price": null,
      "max_pickup_m": null,
      "excluded_zones": []
    }
  }
}
```

*`driver_zone` может быть `null`.*

---

### 2.2. `feed_update` — новый снимок ленты заказов
Отправляется при каждом изменении `feed_snapshots.csv`. Фронтенд сразу подклеивает детали заказа из `orders.csv`.

```json
{
  "type": "feed_update",
  "event_id": "evt_2",
  "ts": "2026-03-14 18:00:12",
  "payload": {
    "driver_zone": 12,
    "radius_m": 2500,
    "orders": [
      {
        "order_id": 501234,
        "pickup_m": 1200,
        "from_zone": 12,
        "to_zone": 3,
        "trip_distance_m": 7400,
        "trip_duration_s": 900,
        "passenger_price": 450,
        "recommended_price": 420,
        "created_ts": "2026-03-14 18:00:05"
      }
    ],
    "added_order_ids": [501234],
    "removed_order_ids": []
  }
}
```

*Примечания: `orders` может быть `[]`; `driver_zone` и поля заказа из `orders.csv` могут быть `null`, если строка отсутствует.*

---

### 2.3. `notification` — пришло смарт-уведомление
Отправляется в момент `sent_ts` из `smart_notifications.csv`.

```json
{
  "type": "notification",
  "event_id": "evt_3",
  "ts": "2026-03-14 18:01:04",
  "payload": {
    "order_id": 501999,
    "driver_zone": 12,
    "price": 640,
    "pickup_m": 2000,
    "wave": 1,
    "ttl_s": 6,
    "order": {
      "from_zone": 12,
      "to_zone": 25,
      "trip_distance_m": 18200,
      "trip_duration_s": 1620,
      "passenger_price": 640,
      "recommended_price": 600,
      "created_ts": "2026-03-14 18:00:58"
    }
  }
}
```

*`driver_zone` и `order` могут быть `null`.*

---

### 2.4. `notification_expired` — смарт-уведомление исчезло по таймеру

```json
{
  "type": "notification_expired",
  "event_id": "evt_4",
  "ts": "2026-03-14 18:01:10",
  "payload": {
    "order_id": 501999
  }
}
```

---

### 2.5. Поток аудио с микрофона (для Vosk)

**Шаг 1 — `audio_start` (JSON):**
```json
{
  "type": "audio_start",
  "event_id": "aud_10",
  "ts": "2026-03-14 18:01:05",
  "payload": {
    "sample_rate": 16000,
    "channels": 1,
    "encoding": "pcm_s16le",
    "active_notification_order_id": 501999,
    "last_announced_order_id": 501999
  }
}
```

**Шаг 2 — Бинарные фреймы (`Binary`):**
Сырые чанки `Int16Array` (PCM s16le, 16 kHz, mono) по ходу речи.

**Шаг 3 — `audio_end` (JSON):**
Отправляется в момент, когда водитель закончил фразу.
```json
{
  "type": "audio_end",
  "event_id": "aud_10",
  "ts": "2026-03-14 18:01:07",
  "real_ts": "2026-11-28 20:42:11.420",
  "payload": {
    "active_notification_order_id": 501999,
    "last_announced_order_id": 501999
  }
}
```

*Также на случай отмены записи можно послать `audio_cancel` с тем же `event_id` — бэк сбрасывает буфер Vosk и не выполняет команду.*

---

### 2.6. `driver_utterance` — текстовый ввод водителя (резервный / отладочный канал)
Согласно шагу 8, текстовое поле работает всегда (и если в салоне шумно/пассажир, и для быстрой отладки). При вводе текстом Vosk не используется.

```json
{
  "type": "driver_utterance",
  "event_id": "evt_5",
  "ts": "2026-03-14 18:01:07",
  "real_ts": "2026-11-28 20:42:11.420",
  "payload": {
    "text": "ставь 680",
    "active_notification_order_id": 501999,
    "last_announced_order_id": 501999
  }
}
```

---

### 2.7. `driver_state_changed` — ручное переключение в интерфейсе

```json
{
  "type": "driver_state_changed",
  "event_id": "evt_6",
  "ts": "2026-03-14 18:03:00",
  "payload": {
    "passenger_in_car": true,
    "filters": {
      "min_price": 300,
      "max_pickup_m": 3000,
      "excluded_zones": [99]
    }
  }
}
```

---

### 2.8. `shift_end` — конец/остановка смены (опционально)

```json
{
  "type": "shift_end",
  "event_id": "evt_7",
  "ts": "2026-03-14 18:15:00",
  "payload": {}
}
```

---

## 3. Сообщения Backend → Frontend

### 3.1. `stt_partial` — промежуточный текст от Vosk (опционально)
Для живого отображения «печатающегося» текста, пока водитель говорит. В `log.csv` не пишется.

```json
{
  "type": "stt_partial",
  "reply_to_event_id": "aud_10",
  "payload": {
    "text": "ставь"
  }
}
```

---

### 3.2. `stt_final` — финальный распознанный текст от Vosk
Отправляется сразу после `audio_end`. Фронтенд показывает распознанную реплику в транскрипте и пишет строку водителя в `log.csv` с `real_ts` из `audio_end`.

```json
{
  "type": "stt_final",
  "reply_to_event_id": "aud_10",
  "ts": "2026-03-14 18:01:07",
  "real_ts": "2026-11-28 20:42:11.420",
  "payload": {
    "text": "ставь 680"
  }
}
```

*Если Vosk распознал пустую строку (случайный клик / тишина), `text: ""` — фронтенд не пишет пустую команду в `log.csv`.*

---

### 3.3. `assistant_message` (+ следом Binary WAV от Piper)
Основной ответ/подсказка помощника.

```json
{
  "type": "assistant_message",
  "reply_to_event_id": "aud_10",
  "ts": "2026-03-14 18:01:07",
  "payload": {
    "action": "recommend",
    "order_id": 501999,
    "bid": 680,
    "text": "Зона 25, подача 2 км, 640, ставь 680",
    "speak": true,
    "has_audio": true,
    "audio_mime": "audio/wav"
  }
}
```

**Если `speak: true` и `has_audio: true`:** сразу следующим WebSocket-фреймом бэкенд шлёт **бинарный буфер с WAV-аудио от Piper**.
**Если `speak: false` (например, режим «пассажир в салоне»):** бинарный фрейм не отправляется, `has_audio: false`, текст выводится на экран без звука.

**Правила для `payload`:**
* `action`: строго `"announce"` | `"recommend"` | `"info"`.
* `order_id`: `int | null` (заполнять всегда, когда речь о конкретном заказе).
* `bid`: `int | null` (ставка в рублях, если названа или принята).
* `text`: желательно **до 12 слов** (иначе штраф по критерию «Ненавязчивость»).

---

### 3.4. `orders_skipped` — заказы, отфильтрованные помощником
Для панели **«Пропущено помощником»** (раздел 7 кейса).

```json
{
  "type": "orders_skipped",
  "reply_to_event_id": "evt_2",
  "ts": "2026-03-14 18:00:12",
  "payload": {
    "items": [
      {
        "order_id": 501200,
        "reason": "Цена 220 < фильтра 300"
      }
    ]
  }
}
```

---

### 3.5. `state_sync` — синхронизация состояния после команды водителя
Отправляется, если команда изменила фильтры, режим тишины или зафиксировала отклик/ставку.

```json
{
  "type": "state_sync",
  "reply_to_event_id": "aud_10",
  "ts": "2026-03-14 18:01:07",
  "payload": {
    "filters": {
      "min_price": 300,
      "max_pickup_m": 3000,
      "excluded_zones": []
    },
    "passenger_in_car": false,
    "driver_decision": {
      "order_id": 501999,
      "decision": "bid",
      "bid": 680
    }
  }
}
```

---

### 3.6. `error` — ошибка обработки

```json
{
  "type": "error",
  "reply_to_event_id": "aud_10",
  "payload": {
    "code": "BAD_AUDIO",
    "message": "Описание ошибки"
  }
}
```

---

## 4. Кто и как формирует `log.csv`

Колонки `log.csv` строго по кейсу: `ts,speaker,order_id,action,bid,text,real_ts`.

Лог собирает **фронтенд**:

| Событие | `speaker` | `action` | `order_id` / `bid` | `real_ts` |
| :--- | :--- | :--- | :--- | :--- |
| Голосовая команда (`stt_final` не пустой) | `driver` | `command` | Из `state_sync.driver_decision` | Время из `audio_end.real_ts` (окончание речи) |
| Текстовая команда (`driver_utterance`) | `driver` | `command` | Из `state_sync.driver_decision` | Время отправки сообщения |
| Ответ помощника (`assistant_message`) | `assistant` | `announce` \| `recommend` \| `info` | Из `assistant_message.payload` | Момент старта воспроизведения WAV от Piper в браузере (или момент отрисовки при `speak: false`) |

---

## 5. TypeScript-типы (для фронтенда)

```ts
export type AssistantAction = 'announce' | 'recommend' | 'info';

export interface DriverFilters {
  min_price: number | null;
  max_pickup_m: number | null;
  excluded_zones: number[];
}

export interface OrderSnapshot {
  order_id: number;
  pickup_m: number;
  from_zone: number | null;
  to_zone: number | null;
  trip_distance_m: number | null;
  trip_duration_s: number | null;
  passenger_price: number | null;
  recommended_price: number | null;
  created_ts: string | null;
}

export type ClientWsMessage =
  | {
      type: 'shift_start';
      event_id: string;
      ts: string;
      payload: {
        shift_id: number;
        driver_id: number;
        driver_zone: number | null;
        passenger_in_car: boolean;
        filters: DriverFilters;
      };
    }
  | {
      type: 'feed_update';
      event_id: string;
      ts: string;
      payload: {
        driver_zone: number | null;
        radius_m: number;
        orders: OrderSnapshot[];
        added_order_ids: number[];
        removed_order_ids: number[];
      };
    }
  | {
      type: 'notification';
      event_id: string;
      ts: string;
      payload: {
        order_id: number;
        driver_zone: number | null;
        price: number;
        pickup_m: number;
        wave: number;
        ttl_s: number;
        order: Omit<OrderSnapshot, 'order_id' | 'pickup_m'> | null;
      };
    }
  | {
      type: 'notification_expired';
      event_id: string;
      ts: string;
      payload: { order_id: number };
    }
  | {
      type: 'audio_start';
      event_id: string;
      ts: string;
      payload: {
        sample_rate: 16000;
        channels: 1;
        encoding: 'pcm_s16le';
        active_notification_order_id: number | null;
        last_announced_order_id: number | null;
      };
    }
  | {
      type: 'audio_end';
      event_id: string;
      ts: string;
      real_ts: string;
      payload: {
        active_notification_order_id: number | null;
        last_announced_order_id: number | null;
      };
    }
  | {
      type: 'audio_cancel';
      event_id: string;
      ts: string;
      payload: Record<string, never>;
    }
  | {
      type: 'driver_utterance';
      event_id: string;
      ts: string;
      real_ts: string;
      payload: {
        text: string;
        active_notification_order_id: number | null;
        last_announced_order_id: number | null;
      };
    }
  | {
      type: 'driver_state_changed';
      event_id: string;
      ts: string;
      payload: {
        passenger_in_car: boolean;
        filters: DriverFilters;
      };
    }
  | {
      type: 'shift_end';
      event_id: string;
      ts: string;
      payload: Record<string, never>;
    };

export type ServerWsMessage =
  | {
      type: 'stt_partial';
      reply_to_event_id: string;
      payload: { text: string };
    }
  | {
      type: 'stt_final';
      reply_to_event_id: string;
      ts: string;
      real_ts: string;
      payload: { text: string };
    }
  | {
      type: 'assistant_message';
      reply_to_event_id?: string;
      ts: string;
      payload: {
        action: AssistantAction;
        order_id: number | null;
        bid: number | null;
        text: string;
        speak: boolean;
        has_audio: boolean;
        audio_mime: 'audio/wav' | null;
      };
    }
  | {
      type: 'orders_skipped';
      reply_to_event_id?: string;
      ts: string;
      payload: {
        items: Array<{ order_id: number; reason: string }>;
      };
    }
  | {
      type: 'state_sync';
      reply_to_event_id?: string;
      ts: string;
      payload: {
        filters?: DriverFilters;
        passenger_in_car?: boolean;
        driver_decision?: {
          order_id: number;
          decision: 'accept' | 'bid' | 'skip';
          bid: number | null;
        } | null;
      };
    }
  | {
      type: 'error';
      reply_to_event_id?: string;
      payload: {
        code: string;
        message: string;
      };
    };
```

---

## 6. Памятка для Node.js-бэкенда (обработка Binary + JSON)

```js
// Пример на библиотеке `ws`
wss.on('connection', (ws) => {
  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      // Сырой PCM s16le 16kHz mono -> сразу в текущий Vosk recognizer
      // recognizer.acceptWaveform(data);
      return;
    }

    const msg = JSON.parse(data.toString('utf8'));
    switch (msg.type) {
      case 'audio_start':
        // сбросить/подготовить recognizer под 16000 Hz
        break;
      case 'audio_end':
        // const text = recognizer.finalResult().text;
        // отправить stt_final -> обработать команду -> отправить assistant_message + WAV (ws.send(wavBuffer, { binary: true }))
        break;
      // остальные события: shift_start, feed_update, notification, ...
    }
  });
});
```

---

## 7. Что уточнить с бэкендом под новый стек

1. **Vosk streaming:** подтвердить, что бэк принимает сырой **PCM s16le, 16 000 Hz, mono** бинарными фреймами во время речи (а не WAV одним куском в конце), чтобы задержка `audio_end -> ответ` не вылетела за 1 секунду.
2. **Piper WAV-ответ:** подтвердить формат (бинарный WAV-фрейм сразу после JSON `assistant_message` с `has_audio: true`). Для числительных в русском («640 рублей», «2 километра») в Piper лучше заранее прогонять нормализацию чисел в слова на бэке, чтобы синтезатор не спотыкался на цифрах.
3. **Запрос/запрет одновременной речи (barge-in):** если помощник сейчас говорит, а водитель нажал кнопку микрофона — глушим плеер Piper на фронте и шлём `audio_start`? (Рекомендуется: да).
4. **PostgreSQL + PostGIS на финале:** подтвердить, что бэкенд не рассчитывает найти заказы финальной смены в своей БД — берёт их только из `feed_update` и `notification`, а БД использует как справочник зон, спроса и статистик.
5. **VPS под Vosk + Piper + Postgres + Node.js:** при постоянной загрузке русской модели Vosk (зависит от версии: `small-ru` ~50–100 MB RAM или полная ~1.5–2.5 GB RAM) + Piper + PostgreSQL лучше сразу брать VPS минимум **2–4 vCPU и 4 GB RAM** (если полная модель Vosk — то **8 GB RAM**).
