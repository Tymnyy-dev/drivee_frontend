import type { ServerWsMessage, ShiftDriverDecision } from '../types/ws';
import { shiftFilters, validTimestamp } from './shiftProtocol';

function requireField(valid: boolean, field: string): asserts valid {
  if (!valid) throw new Error(`Некорректное поле ${field}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOrderId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isBid(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value) &&
    value >= 0 && value <= 2_147_483_647);
}

function parseDecision(value: unknown): ShiftDriverDecision {
  requireField(isRecord(value), 'payload.driver_decision');
  const { order_id, decision, bid } = value;
  requireField(isOrderId(order_id), 'payload.driver_decision.order_id');
  requireField(decision === 'accept' || decision === 'bid' || decision === 'skip', 'payload.driver_decision.decision');
  requireField(isBid(bid) && (bid === null || Number.isInteger(bid)), 'payload.driver_decision.bid');
  return { order_id, decision, bid };
}

export function parseShiftReply(raw: string): ServerWsMessage | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('Некорректный JSON');
  }
  requireField(isRecord(value), 'конверта');
  const { type, reply_to_event_id, ts, payload } = value;
  requireField(typeof type === 'string' && type.trim().length > 0, 'type');
  if (type !== 'assistant_message' && type !== 'orders_skipped' && type !== 'state_sync' && type !== 'error') {
    return undefined;
  }

  requireField(reply_to_event_id === undefined || (typeof reply_to_event_id === 'string' &&
    reply_to_event_id.trim().length > 0 && [...reply_to_event_id].length <= 128), 'reply_to_event_id');
  requireField(isRecord(payload), 'payload');

  if (type === 'error') {
    requireField(ts === undefined || (typeof ts === 'string' && validTimestamp(ts)), 'ts');
    const { code, message } = payload;
    requireField(typeof code === 'string' && code.trim().length > 0, 'payload.code');
    requireField(typeof message === 'string', 'payload.message');
    return { type, reply_to_event_id, ts, payload: { code, message } };
  }

  requireField(typeof ts === 'string' && validTimestamp(ts), 'ts');
  const envelope = { reply_to_event_id, ts };
  switch (type) {
    case 'assistant_message': {
      const { action, order_id, bid, text, speak, has_audio, audio_mime } = payload;
      requireField(typeof action === 'string' && action.trim().length > 0, 'payload.action');
      requireField(order_id === null || isOrderId(order_id), 'payload.order_id');
      requireField(isBid(bid), 'payload.bid');
      requireField(typeof text === 'string', 'payload.text');
      requireField(typeof speak === 'boolean', 'payload.speak');
      requireField(has_audio === false, 'payload.has_audio');
      requireField(audio_mime === null, 'payload.audio_mime');
      return { ...envelope, type, payload: { action, order_id, bid, text, speak, has_audio, audio_mime } };
    }
    case 'orders_skipped': {
      requireField(Array.isArray(payload.items), 'payload.items');
      const items = payload.items.map((item: unknown) => {
        requireField(isRecord(item), 'payload.items[]');
        const { order_id, reason } = item;
        requireField(isOrderId(order_id), 'payload.items[].order_id');
        requireField(typeof reason === 'string', 'payload.items[].reason');
        return { order_id, reason };
      });
      return { ...envelope, type, payload: { items } };
    }
    case 'state_sync': {
      const { filters, driver_decision, passenger_in_car } = payload;
      requireField(passenger_in_car === undefined || typeof passenger_in_car === 'boolean', 'payload.passenger_in_car');
      return { ...envelope, type, payload: {
        filters: filters === undefined ? undefined : shiftFilters(filters),
        driver_decision: driver_decision === undefined ? undefined : parseDecision(driver_decision),
        passenger_in_car,
      } };
    }
  }
}
