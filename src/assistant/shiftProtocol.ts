import type { AssistantBusEvent } from '../types/simulator';
import type { ClientWsMessage, DriverEconomics, DriverFilters, OrderSnapshot } from '../types/ws';

const MAX_INT32 = 2_147_483_647;
const MAX_SAFE = Number.MAX_SAFE_INTEGER;

type ShiftEvent = Extract<AssistantBusEvent, { type: ClientWsMessage['type'] }>;

function requireField(valid: boolean, field: string): asserts valid {
  if (!valid) throw new Error(`Некорректное поле ${field}`);
}

function integer(value: unknown, min = 0, max = MAX_INT32): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function nullableInteger(value: unknown, max = MAX_INT32): value is number | null {
  return value === null || integer(value, 0, max);
}

export function validTimestamp(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return false;
  const iso = value.replace(' ', 'T') + '.000Z';
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) && date.toISOString() === iso;
}

export function shiftFilters(filters: unknown): DriverFilters {
  requireField(typeof filters === 'object' && filters !== null && !Array.isArray(filters), 'filters');
  const { min_price, max_pickup_m, excluded_zones } = filters as Record<string, unknown>;
  requireField(nullableInteger(min_price), 'filters.min_price');
  requireField(nullableInteger(max_pickup_m), 'filters.max_pickup_m');
  requireField(Array.isArray(excluded_zones) && excluded_zones.length <= 100, 'filters.excluded_zones');
  const zones = Array.from(excluded_zones as unknown[]);
  requireField(zones.every(zone => integer(zone, 0, MAX_SAFE)), 'filters.excluded_zones');
  return { min_price, max_pickup_m, excluded_zones: zones };
}

export function shiftEconomics(value: unknown): DriverEconomics {
  requireField(typeof value === 'object' && value !== null && !Array.isArray(value), 'economics');
  const { commissionRate, costPerKm, targetHourlyIncome, additionalCosts, roundingStep } = value as DriverEconomics;
  const inRange = (number: unknown, min: number, max: number) =>
    typeof number === 'number' && Number.isFinite(number) && number >= min && number <= max;
  requireField(inRange(commissionRate, 0, 1) && commissionRate < 1, 'economics.commissionRate');
  requireField(inRange(costPerKm, 0, 1_000_000), 'economics.costPerKm');
  requireField(inRange(targetHourlyIncome, 0, 10_000_000), 'economics.targetHourlyIncome');
  requireField(inRange(additionalCosts, 0, 10_000_000), 'economics.additionalCosts');
  requireField(roundingStep === undefined || inRange(roundingStep, 1, 1_000_000), 'economics.roundingStep');
  return { commissionRate, costPerKm, targetHourlyIncome, additionalCosts, roundingStep };
}

function orderDetails(order: OrderSnapshot, passengerPrice: number | null) {
  const { to_zone, trip_distance_m, trip_duration_s, pickup_duration_s, created_ts } = order;
  requireField(nullableInteger(to_zone, MAX_SAFE), 'order.to_zone');
  requireField(nullableInteger(trip_distance_m), 'order.trip_distance_m');
  requireField(nullableInteger(trip_duration_s), 'order.trip_duration_s');
  requireField(nullableInteger(passengerPrice), 'order.passenger_price');
  requireField(pickup_duration_s === undefined || nullableInteger(pickup_duration_s, 172_800), 'order.pickup_duration_s');
  requireField(created_ts === undefined || created_ts === null || validTimestamp(created_ts), 'order.created_ts');
  return { to_zone, trip_distance_m, trip_duration_s, passenger_price: passengerPrice, pickup_duration_s, created_ts };
}

export function makeShiftMessage(event: ShiftEvent, economics?: DriverEconomics): ClientWsMessage {
  const { type, event_id, ts } = event;
  requireField(typeof event_id === 'string' && event_id.trim().length > 0, 'event_id');
  const envelope = { event_id, ts };

  switch (type) {
    case 'shift_start':
      requireField(integer(event.shift_id, 1, MAX_SAFE), 'shift_id');
      requireField(integer(event.driver_id, 1, MAX_SAFE), 'driver_id');
      requireField(typeof event.passenger_in_car === 'boolean', 'passenger_in_car');
      return { ...envelope, type, payload: {
        shift_id: event.shift_id,
        driver_id: event.driver_id,
        passenger_in_car: event.passenger_in_car,
        filters: shiftFilters(event.filters),
        economics,
      } };
    case 'shift_end':
      return { ...envelope, type, payload: {} };
    case 'feed_update': {
      requireField(Array.isArray(event.orders) && event.orders.length <= 500, 'orders');
      const ids = new Set<number>();
      const orders = event.orders.map(order => {
        requireField(order != null && integer(order.order_id, 1, MAX_SAFE), 'order.order_id');
        requireField(!ids.has(order.order_id), 'orders: повторяющийся order_id');
        ids.add(order.order_id);
        const pickup = order.pickup_m;
        if (!integer(pickup)) throw new Error('Некорректное поле order.pickup_m');
        return { order_id: order.order_id, pickup_m: pickup, ...orderDetails(order, order.passenger_price) };
      });
      return { ...envelope, type, payload: { orders } };
    }
    case 'notification': {
      const { order_id, pickup_m, price, ttl_s, order } = event;
      requireField(integer(order_id, 1, MAX_SAFE), 'order_id');
      requireField(integer(pickup_m), 'pickup_m');
      requireField(nullableInteger(price), 'price');
      requireField(integer(ttl_s, 1, 3600), 'ttl_s');
      requireField(order === null || (typeof order === 'object' && order !== null && !Array.isArray(order)), 'order');
      return { ...envelope, type, payload: {
        order_id, pickup_m, price, ttl_s, order: order === null ? null : orderDetails(order, price),
      } };
    }
    case 'notification_expired':
      requireField(integer(event.order_id, 1, MAX_SAFE), 'order_id');
      return { ...envelope, type, payload: { order_id: event.order_id } };
    case 'driver_state_changed':
      requireField(typeof event.passenger_in_car === 'boolean', 'passenger_in_car');
      return { ...envelope, type, payload: {
        filters: shiftFilters(event.filters), passenger_in_car: event.passenger_in_car,
      } };
    case 'driver_utterance': {
      requireField(typeof event.text === 'string' && event.text.trim().length > 0, 'text');
      const text = event.order_id == null ? event.text : `${event.text} заказ ${event.order_id}`;
      requireField([...text].length <= 500, 'text: превышен предел в 500 символов');
      return { ...envelope, type, payload: { text } };
    }
  }
}

export function encodeShiftMessage(message: ClientWsMessage, generation: number): string {
  const event_id = `${generation}:${message.event_id}`;
  requireField([...event_id].length <= 128, 'event_id: превышен предел в 128 символов');
  requireField(validTimestamp(message.ts), 'ts (YYYY-MM-DD HH:mm:ss)');
  const serialized = JSON.stringify({ ...message, event_id });
  requireField(new TextEncoder().encode(serialized).length <= 256 * 1024, 'размер сообщения');
  return serialized;
}
