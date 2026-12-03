import { expect, it, vi } from 'vitest';
import { parseCsvBundle } from '../core/csvLoader';
import { formatVirtualTs } from '../core/time';
import { enrichOrder } from '../core/timeline';
import type { AssistantBusEvent } from '../types/simulator';
import { MockAssistant } from './mockAssistant';
import { encodeShiftMessage, makeShiftMessage, shiftEconomics } from './shiftProtocol';

const ts = '2026-03-14 18:00:00';
const envelope = { ts, event_id: 'event' };
const filters = { min_price: null, max_pickup_m: 0, excluded_zones: [0], internal: true };
const order = {
  order_id: 1, pickup_m: 0, from_zone: 4, to_zone: null, trip_distance_m: 0,
  trip_duration_s: null, passenger_price: null, recommended_price: 200,
  pickup_duration_s: null, created_ts: null,
};
const details = {
  to_zone: null, trip_distance_m: 0, trip_duration_s: null, passenger_price: null,
  pickup_duration_s: null, created_ts: null,
};
const start = { ...envelope, type: 'shift_start', shift_id: 1, driver_id: 2,
  driver_zone: 3, passenger_in_car: false, filters } as const;
const feed = { ...envelope, type: 'feed_update', orders: [order], driver_zone: 3, radius_m: 500,
  added_order_ids: [1], removed_order_ids: [] } as const satisfies AssistantBusEvent;
const notification = { ...envelope, type: 'notification', order_id: 1, pickup_m: 0,
  price: null, ttl_s: 3600, order, driver_zone: 3, wave: 1 } as const;
const speech = { ...envelope, type: 'driver_utterance', text: '  бери ', order_id: 1,
  real_ts: ts, active_notification_order_id: 1, last_announced_order_id: 1 } as const;
const wireFilters = { min_price: null, max_pickup_m: 0, excluded_zones: [0] };

const cases = [
  [start, { shift_id: 1, driver_id: 2, passenger_in_car: false, filters: wireFilters }],
  [{ ...envelope, type: 'shift_end' }, {}],
  [feed, { orders: [{ order_id: 1, pickup_m: 0, ...details }] }],
  [notification, { order_id: 1, pickup_m: 0, price: null, ttl_s: 3600, order: details }],
  [{ ...envelope, type: 'notification_expired', order_id: 1 }, { order_id: 1 }],
  [{ ...envelope, type: 'driver_state_changed', filters, passenger_in_car: true },
    { filters: wireFilters, passenger_in_car: true }],
  [speech, { text: '  бери  заказ 1' }],
] as const;

it.each(cases)('serializes only contract fields for %j', (event, payload) => {
  expect(JSON.parse(encodeShiftMessage(makeShiftMessage(event), 1))).toEqual({
    type: event.type, event_id: '1:event', ts, payload,
  });
});

it.each(['не дальше пятисот метров', 'из ключи зону тридцать семь'])('preserves the utterance %s on the wire', (text) => {
  const message = makeShiftMessage({ ...speech, order_id: undefined, text });
  expect(JSON.parse(encodeShiftMessage(message, 1))).toEqual({
    type: 'driver_utterance', event_id: '1:event', ts, payload: { text },
  });
});

it('preserves the outer notification price and accepts a null nested order', () => {
  expect(makeShiftMessage({ ...notification, price: 0 }).payload).toMatchObject({
    price: 0, order: { passenger_price: 0 },
  });
  expect(makeShiftMessage({ ...notification, order: null }).payload).toMatchObject({ order: null });
});

const invalid: [string, Parameters<typeof makeShiftMessage>[0]][] = [
  ['event_id', { ...start, event_id: '' }],
  ['driver_id', { ...start, driver_id: Number.MAX_SAFE_INTEGER + 1 }],
  ['shift_id', { ...start, shift_id: 0 }],
  ['passenger_in_car', { ...start, passenger_in_car: undefined! }],
  ['filters.min_price', { ...start, filters: { ...filters, min_price: undefined! } }],
  ['filters.max_pickup_m', { ...start, filters: { ...filters, max_pickup_m: 2_147_483_648 } }],
  ['filters.excluded_zones', { ...start, filters: { ...filters, excluded_zones: Array(101).fill(0) } }],
  ['filters.excluded_zones', { ...start, filters: { ...filters, excluded_zones: [-1] } }],
  ['повторяющийся order_id', { ...feed, orders: [order, order] }],
  ['orders', { ...feed, orders: Array.from({ length: 501 }, (_, i) => ({ ...order, order_id: i + 1 })) }],
  ['order.order_id', { ...feed, orders: [{ ...order, order_id: 1.5 }] }],
  ['order.pickup_m', { ...feed, orders: [{ ...order, pickup_m: null }] }],
  ['order.to_zone', { ...feed, orders: [{ ...order, to_zone: undefined! }] }],
  ['order.passenger_price', { ...feed, orders: [{ ...order, passenger_price: undefined! }] }],
  ['order.trip_distance_m', { ...feed, orders: [{ ...order, trip_distance_m: -1 }] }],
  ['order.trip_duration_s', { ...feed, orders: [{ ...order, trip_duration_s: 0.5 }] }],
  ['order.pickup_duration_s', { ...feed, orders: [{ ...order, pickup_duration_s: 172_801 }] }],
  ['order.created_ts', { ...feed, orders: [{ ...order, created_ts: '2026-02-30 18:00:00' }] }],
  ['price', { ...notification, price: undefined! }],
  ['order', { ...notification, order: undefined! }],
  ['ttl_s', { ...notification, ttl_s: 0 }],
  ['ttl_s', { ...notification, ttl_s: 3601 }],
  ['text', { ...speech, text: ' ' }],
  ['text', { ...speech, text: 'а'.repeat(500) }],
];

it.each(invalid)('rejects invalid %s', (field, event) => {
  expect(() => makeShiftMessage(event)).toThrow(field);
});

it('checks final event ID length, text length and virtual time without changing them', () => {
  const validTs = formatVirtualTs(new Date(2026, 2, 14, 18).getTime());
  const valid = makeShiftMessage({ ...speech, ts: validTs, event_id: 'a'.repeat(126),
    order_id: undefined, text: 'а'.repeat(500) });
  expect(JSON.parse(encodeShiftMessage(valid, 1))).toMatchObject({
    ts, event_id: `1:${'a'.repeat(126)}`, payload: { text: 'а'.repeat(500) },
  });
  expect(() => encodeShiftMessage(valid, 10)).toThrow('event_id');
  expect(() => encodeShiftMessage({ ...valid, ts: '2026-03-14T18:00:00Z' }, 1)).toThrow('ts');
});

it('checks economics ranges, keeps zero and excludes unknown fields', () => {
  const zero = { commissionRate: 0, costPerKm: 0, targetHourlyIncome: 0, additionalCosts: 0 };
  const valid = shiftEconomics({ ...zero, roundingStep: 1.5, extra: 1 });
  expect(JSON.parse(encodeShiftMessage(makeShiftMessage(start, valid), 1)).payload.economics)
    .toEqual({ ...zero, roundingStep: 1.5 });
  expect(() => shiftEconomics({ costPerKm: 0 })).toThrow('commissionRate');
  expect(() => shiftEconomics({ ...zero, commissionRate: 1 })).toThrow('commissionRate');
  expect(() => shiftEconomics({ ...zero, costPerKm: 1_000_001 })).toThrow('costPerKm');
  expect(() => shiftEconomics({ ...zero, targetHourlyIncome: 10_000_001 })).toThrow('targetHourlyIncome');
  expect(() => shiftEconomics({ ...zero, additionalCosts: -1 })).toThrow('additionalCosts');
  expect(() => shiftEconomics({ ...zero, roundingStep: 0 })).toThrow('roundingStep');
});

it('preserves CSV nulls and pickup positions, with mock playback and no fabricated pickup', () => {
  const dataset = parseCsvBundle({
    shifts: `shift_id,driver_id,shift_start\n1,2,${ts}\n`,
    feed_snapshots: `shift_id,driver_id,ts,driver_zone,radius_m,order_ids,pickup_m\n1,2,${ts},3,500,1;2;3,;0;300\n`,
    smart_notifications: `shift_id,driver_id,order_id,sent_ts,driver_zone,price,pickup_m,wave\n1,2,2,${ts},3,,0,1\n`,
    orders: 'order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price,recommended_price\n' +
      '2,,,0,0,,,\n',
  });
  const snapshot = dataset.snapshots[0];
  const orders = snapshot.order_ids.map((id, index) => enrichOrder(id, snapshot.pickup_m[index], dataset.ordersById, snapshot.ts));
  expect(orders[0].pickup_m).toBeNull();
  expect(orders[1]).toMatchObject({ pickup_m: 0, to_zone: null, trip_distance_m: null,
    trip_duration_s: null, passenger_price: null, created_ts: null });
  expect(orders[2].pickup_m).toBe(300);
  expect(dataset.notifications[0].price).toBeNull();
  expect(() => makeShiftMessage({ ...feed, orders })).toThrow('order.pickup_m');

  const mock = new MockAssistant();
  const api = { say: vi.fn(), log: vi.fn(), syncState: vi.fn(), markSkipped: vi.fn() };
  mock.onEvent({ ...start, filters: { ...filters, excluded_zones: [] } }, api);
  mock.onEvent({ ...feed, orders }, api);
  expect(api.say).not.toHaveBeenCalledWith(expect.objectContaining({ order_id: 2 }));
});
