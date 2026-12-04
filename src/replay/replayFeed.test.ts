import { describe, expect, it } from 'vitest';
import { nextRecommendation, orderAnnouncement, orderPlaces, recommendationAnnouncement, type HistoricalFeed, type HistoricalOrder } from './replayFeed';

const order = (patch: Partial<HistoricalOrder> = {}): HistoricalOrder => ({
  order_id: '7', from_zone: '01', to_zone: 2, pickup_m: 2000, trip_distance_m: null, trip_duration_s: null,
  passenger_price: 450, recommended_price: null, created_ts: null, pickup: 'ул. Кирова, 11', destination: 'просп. Ленина, 1',
  optimalPrice: 400, ...patch,
} as HistoricalOrder);

describe('order announcement', () => {
  it('says «выгодно» when the price reaches the optimal one', () => {
    expect(orderAnnouncement(order())).toBe('Из ул. Кирова, 11 до просп. Ленина, 1 за 450 рублей, выгодно.');
    expect(orderAnnouncement(order({ passenger_price: 400 }))).toMatch(/выгодно\.$/);
  });

  it('names the recommended price when the price is lower', () => {
    expect(orderAnnouncement(order({ optimalPrice: 500 })))
      .toBe('Из ул. Кирова, 11 до просп. Ленина, 1 за 450 рублей, рекомендуемая цена 500 рублей.');
  });

  it('falls back to zones and skips missing values', () => {
    const bare = order({ pickup: null, destination: null, optimalPrice: null, passenger_price: null });
    expect(orderPlaces(bare)).toEqual({ from: 'зона 01', to: 'зона 2' });
    expect(orderAnnouncement(bare)).toBe('Из зона 01 до зона 2.');
  });
});

describe('recommendations', () => {
  const feedOf = (...orders: HistoricalOrder[]): HistoricalFeed =>
    ({ sourceTs: '2026-01-02T10:00:00', driverZone: null, radiusM: null, orders });

  it('speaks the profitable order with its price', () => {
    expect(recommendationAnnouncement(order())).toBe('Выгодный заказ из ул. Кирова, 11 до просп. Ленина, 1, 450 рублей.');
  });

  it('picks the most profitable unannounced order with no answer', () => {
    const feed = feedOf(order({ order_id: 'a', profitability: 80 }), order({ order_id: 'b', profitability: 95 }),
      order({ order_id: 'c', profitability: 60 }), order({ order_id: 'd', profitability: 99 }));
    expect(nextRecommendation(feed, {}, new Set())?.order_id).toBe('d');
    expect(nextRecommendation(feed, { d: { decision: 'accept' } }, new Set())?.order_id).toBe('b');
    expect(nextRecommendation(feed, {}, new Set(['d', 'b']))?.order_id).toBe('a');
    expect(nextRecommendation(feed, {}, new Set(['d', 'b', 'a']))).toBeUndefined();
  });
});
