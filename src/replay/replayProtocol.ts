export const watchProtocol = 'buddee.replay.watch.v1';
export const defaultWatchUrl = 'wss://tymnyy.tw1.ru/ws/shift';

export function replayWsUrl(): string {
  return import.meta.env.VITE_BUDDEE_REPLAY_WS_URL?.trim() || defaultWatchUrl;
}

export const replayStatusLabels = {
  waiting: 'Ожидание запуска',
  running: 'Смена воспроизводится',
  paused: 'Воспроизведение на паузе',
  done: 'Прогон завершён',
  stopped: 'Прогон остановлен',
  interrupted: 'Связь симулятора прервана',
};

export interface PreparedReplay {
  id: string;
  driverId: string;
  shiftId: string;
  start: string;
}

export interface BroadcastState {
  type: 'broadcast_state';
  runId: string | null;
  status: keyof typeof replayStatusLabels;
  driverId?: string;
  shiftId?: string;
  prepared: PreparedReplay | null;
  /** The driver's answers to feed orders in the current run: order id → answer. */
  decisions?: unknown;
}

export interface OfferDecision {
  decision: 'accept' | 'decline';
  price?: number;
}

export function readDecisions(value: unknown): Record<string, OfferDecision> {
  const result: Record<string, OfferDecision> = {};
  if (!object(value)) return result;
  for (const [orderId, entry] of Object.entries(value)) {
    if (!object(entry) || (entry.decision !== 'accept' && entry.decision !== 'decline')) continue;
    result[orderId] = { decision: entry.decision, ...(nullableNumber(entry.price) && typeof entry.price === 'number' ? { price: entry.price } : {}) };
  }
  return result;
}

type JsonObject = Record<string, unknown>;
type OrderData = { order_id: string | null };
type Zone = string | number | null;
type EventData = {
  shift_start: Record<string, never>;
  shift_end: Record<string, never>;
  feed_snapshot: {
    row_id: string;
    shift_id: string;
    driver_id: string;
    source_ts: string;
    order_ids: Array<string | null> | null;
    pickup_m: Array<number | null> | null;
    driver_zone: Zone;
    radius_m: number | null;
    orders: Array<JsonObject & { id: string }>;
  };
  notification: OrderData & { wave: number | null; driver_zone: Zone; price: number | null; pickup_m: number | null };
  notification_reaction: OrderData & { wave: number | null; status: string | null };
  bid: OrderData & { source: string | null; bid_price: number | null; pickup_m: number | null; pickup_s: number | null };
  driver_selected: OrderData;
  trip_completed: OrderData;
  trip_cancelled: OrderData;
};

type HistoricalEvent = {
  [Kind in keyof EventData]: { type: Kind; data: EventData[Kind] };
}[keyof EventData] & { source_ts: string; row_id: string; driver_id: string; shift_id: string };

export interface ReplayEvent {
  type: 'replay_event';
  runId: string;
  sequence: number;
  event: HistoricalEvent;
}

function object(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const time = (value: unknown) => typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(value);
const nullableText = (value: unknown) => value === null || typeof value === 'string';
const nullableNumber = (value: unknown) => value === null || (typeof value === 'number' && Number.isFinite(value));
const zone = (value: unknown) => nullableText(value) || nullableNumber(value);
const nullableId = (value: unknown) => value === null || id(value);

function validEventData(type: unknown, data: JsonObject): boolean {
  switch (type) {
    case 'shift_start':
    case 'shift_end':
      return Object.keys(data).length === 0;
    case 'feed_snapshot':
      return id(data.row_id) && id(data.driver_id) && id(data.shift_id) && time(data.source_ts) &&
        (data.order_ids === null || (Array.isArray(data.order_ids) && data.order_ids.every(nullableId))) &&
        (data.pickup_m === null || (Array.isArray(data.pickup_m) && data.pickup_m.every(nullableNumber))) &&
        zone(data.driver_zone) && nullableNumber(data.radius_m) &&
        Array.isArray(data.orders) && data.orders.every(card => object(card) && id(card.id));
    case 'notification':
      return nullableId(data.order_id) && nullableNumber(data.wave) && zone(data.driver_zone) &&
        nullableNumber(data.price) && nullableNumber(data.pickup_m);
    case 'notification_reaction':
      return nullableId(data.order_id) && nullableNumber(data.wave) && nullableText(data.status);
    case 'bid':
      return nullableId(data.order_id) && nullableText(data.source) && nullableNumber(data.bid_price) &&
        nullableNumber(data.pickup_m) && nullableNumber(data.pickup_s);
    case 'driver_selected':
    case 'trip_completed':
    case 'trip_cancelled':
      return nullableId(data.order_id);
    default:
      return false;
  }
}

export function decodeReplayFrame(raw: unknown): BroadcastState | ReplayEvent | null {
  if (typeof raw !== 'string') return null;
  let frame: unknown;
  try {
    frame = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!object(frame)) return null;
  if (frame.type === 'broadcast_state') {
    const { runId, status, prepared, driverId, shiftId } = frame;
    if (!nullableId(runId) || typeof status !== 'string' || !Object.hasOwn(replayStatusLabels, status) ||
      (driverId !== undefined && !id(driverId)) || (shiftId !== undefined && !id(shiftId)) ||
      (prepared !== null && (!object(prepared) || !id(prepared.id) || !id(prepared.driverId) ||
        !id(prepared.shiftId) || !time(prepared.start)))) return null;
    return frame as unknown as BroadcastState;
  }
  if (frame.type !== 'replay_event' || !id(frame.runId) || typeof frame.sequence !== 'number' ||
      !Number.isSafeInteger(frame.sequence) || frame.sequence < 1) return null;
  const { event } = frame;
  if (!object(event) || !time(event.source_ts) || !id(event.row_id) || !id(event.driver_id) ||
      !id(event.shift_id) || !object(event.data) || !validEventData(event.type, event.data)) return null;
  return frame as unknown as ReplayEvent;
}
