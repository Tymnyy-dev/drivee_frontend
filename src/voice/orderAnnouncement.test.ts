import { expect, it } from 'vitest';
import { spokenOrderAnnouncement } from './orderAnnouncement';
import type { OrderSnapshot } from '../types/ws';

const order: OrderSnapshot = {
  order_id: 1, from_zone: 12, to_zone: 25, pickup_m: 640, trip_distance_m: 4320,
  trip_duration_s: 500, passenger_price: 300, recommended_price: null, created_ts: null,
};

it('uses only observed route and the recommended stake in a short recommendation', () => {
  const text = spokenOrderAnnouncement(order, true, 350);
  expect(text).toBe('Выгодный заказ, ставка 350 рублей, зона 12 — зона 25');
  expect(text.split(/\s+/).length).toBeLessThanOrEqual(12);
});

it('omits unavailable price, route and distance', () => {
  expect(spokenOrderAnnouncement({
    ...order, from_zone: null, to_zone: null, passenger_price: null, pickup_m: null, trip_distance_m: null,
  }, true, null)).toBe('Выгодный заказ');
});
