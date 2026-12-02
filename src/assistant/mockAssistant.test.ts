import { expect, it, vi } from 'vitest';
import type { AssistantApi } from '../types/simulator';
import type { DriverFilters, OrderSnapshot } from '../types/ws';
import { MockAssistant } from './mockAssistant';

const ts = '2025-12-10 21:47:00';
const filters = { min_price: 300, max_pickup_m: 2_000, excluded_zones: [12] };

function setup(initialFilters: DriverFilters = filters) {
  const mock = new MockAssistant();
  const api = {
    say: vi.fn<AssistantApi['say']>(),
    syncState: vi.fn<AssistantApi['syncState']>(),
    markSkipped: vi.fn<AssistantApi['markSkipped']>(),
    log: vi.fn(),
  };
  mock.onEvent({
    type: 'shift_start', event_id: 'start', ts, shift_id: 1, driver_id: 1,
    driver_zone: null, passenger_in_car: true, filters: initialFilters,
  }, api);
  const command = (text: string, orderId?: number) => mock.onEvent({
    type: 'driver_utterance', event_id: 'command', ts, text, real_ts: ts, order_id: orderId,
    active_notification_order_id: null, last_announced_order_id: null,
  }, api);
  const feed = (...orders: OrderSnapshot[]) => mock.onEvent({
    type: 'feed_update', event_id: 'feed', ts, driver_zone: null, radius_m: 2_000,
    orders, added_order_ids: [], removed_order_ids: [],
  }, api);
  return { api, command, feed };
}

function order(order_id: number, from_zone: number, to_zone: number): OrderSnapshot {
  return {
    order_id, from_zone, to_zone, pickup_m: 100, trip_distance_m: 1_000,
    trip_duration_s: 300, passenger_price: 500, recommended_price: null, created_ts: null,
  };
}

it('applies natural numeric filter commands without changing the supplied utterance', () => {
  const { api, command } = setup();
  const cases = [
    ['минимальная цена триста рублей', { min_price: 300 }],
    ['минимум триста рублей', { min_price: 300 }],
    ['не предлагай заказы дешевле трёхсот рублей', { min_price: 300 }],
    ['не предлагай заказы дальше двух километров', { max_pickup_m: 2000 }],
    ['максимальная подача полтора километра', { max_pickup_m: 1500 }],
    ['не дальше пятисот метров', { max_pickup_m: 500 }],
    ['не дальше 1,25 км', { max_pickup_m: 1250 }],
    ['до 650 м', { max_pickup_m: 650 }],
    ['исключи зону тридцать семь', { excluded_zones: [12, 37] }],
    ['верни зону тридцать семь', { excluded_zones: [12] }],
  ] as const;
  for (const [transcript, patch] of cases) {
    command(transcript);
    expect(api.syncState).toHaveBeenLastCalledWith({ filters: expect.objectContaining(patch) });
  }
  expect(api.syncState).toHaveBeenCalledTimes(cases.length);
  command('сбрось фильтры');
  expect(api.syncState).toHaveBeenLastCalledWith({ filters: {
    min_price: null, max_pickup_m: null, excluded_zones: [],
  } });
});

it('leaves incidental number words and the observed Vosk substitution outside command normalization', () => {
  const { api, command } = setup();
  command('из ключи зону тридцать семь');
  command('я говорю о расстоянии до двух километров');
  command('не дальше два три километра');
  expect(api.syncState).not.toHaveBeenCalled();
});

it('excludes once, accepts the synonym, restores the zone, and preserves other filters', () => {
  const { api, command } = setup();
  command('исключи зону 37');
  expect(api.syncState).toHaveBeenLastCalledWith({ filters: { ...filters, excluded_zones: [12, 37] } });
  expect(api.say).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Зона назначения 37 исключена', speak: false }));
  command('не предлагай заказы в зону 37');
  expect(api.syncState).toHaveBeenCalledTimes(1);
  expect(api.say).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Зона назначения 37 уже исключена' }));
  command('верни зону 37');
  expect(api.syncState).toHaveBeenLastCalledWith({ filters });
  command('верни зону 37');
  expect(api.syncState).toHaveBeenCalledTimes(2);
  expect(api.say).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Зона назначения 37 не была исключена' }));
});

it('filters by destination and considers the order again on the next feed after restoring the zone', () => {
  const { api, command, feed } = setup();
  const origin37 = order(10, 37, 27);
  const destination37 = order(11, 27, 37);
  command('не предлагай заказы в зону 37');
  feed(origin37, destination37);
  expect(api.markSkipped).toHaveBeenCalledExactlyOnceWith(
    [{ order_id: 11, reason: 'Зона назначения 37 исключена' }], ts,
  );
  expect(api.say).toHaveBeenLastCalledWith(expect.objectContaining({ order_id: 10 }));
  command('верни зону 37');
  feed(origin37, destination37);
  expect(api.say).toHaveBeenLastCalledWith(expect.objectContaining({ order_id: 11 }));
});

it('accepts zero and the highest safe zone ID and resets all filter fields', () => {
  const { api, command } = setup();
  command('исключи зону 0');
  command(`исключи зону ${Number.MAX_SAFE_INTEGER}`);
  expect(api.syncState).toHaveBeenLastCalledWith({
    filters: { ...filters, excluded_zones: [12, 0, Number.MAX_SAFE_INTEGER] },
  });
  command('сбрось фильтры');
  expect(api.syncState).toHaveBeenLastCalledWith({
    filters: { min_price: null, max_pickup_m: null, excluded_zones: [] },
  });
});

it.each(['исключи зону', 'исключи зону -1', 'исключи зону 37.5', 'верни зону 9007199254740992'])(
  'leaves filters unchanged for %s', (text) => {
    const { api, command } = setup();
    command(text);
    expect(api.syncState).not.toHaveBeenCalled();
    expect(api.say).toHaveBeenLastCalledWith(expect.objectContaining({
      text: 'Укажите номер зоны целым неотрицательным числом',
    }));
  },
);

it('honours the documented list size and preserves other commands', () => {
  const { api, command } = setup({ ...filters, excluded_zones: Array.from({ length: 100 }, (_, n) => n) });
  command('исключи зону 100');
  expect(api.syncState).not.toHaveBeenCalled();
  expect(api.say).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Можно исключить не более 100 зон' }));
  command('непонятная команда');
  expect(api.say).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Команда не распознана' }));
  command('минимум 345');
  command('не дальше 1.5 км');
  expect(api.syncState.mock.lastCall?.[0].filters).toMatchObject({ min_price: 345, max_pickup_m: 1500 });
  command('ставь 500', 19);
  expect(api.syncState).toHaveBeenLastCalledWith({ driver_decision: { order_id: 19, decision: 'bid', bid: 500 } });
});
