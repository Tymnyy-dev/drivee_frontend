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
    setSoundEnabled: vi.fn<(enabled: boolean) => void>(),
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
  return { api, command, feed, mock };
}

function order(order_id: number, from_zone: number, to_zone: number): OrderSnapshot {
  return {
    order_id, from_zone, to_zone, pickup_m: 100, trip_distance_m: 1_000,
    trip_duration_s: 300, passenger_price: 500, recommended_price: null, created_ts: null,
  };
}

it.each([[1100, 'подача 1100 метров'], [1101, 'подача 1101 метр'], [1102, 'подача 1102 метра']])(
  'keeps %s meters exact in short notification speech and leaves the history text intact',
  (pickup, spokenDistance) => {
    const { api, mock } = setup();
    mock.onEvent({ type: 'notification', event_id: 'urgent', ts, order_id: 19, driver_zone: 3,
      price: 561, pickup_m: pickup, wave: 1, ttl_s: 6,
      order: { ...order(19, 3, 25), passenger_price: 561 },
    }, api);
    expect(api.say).toHaveBeenLastCalledWith(expect.objectContaining({
      notificationId: 'urgent',
      text: 'Уведомление: зона 25, подача 1.1 км, 561 руб, бери',
      spokenText: `561 рубль, ${spokenDistance}`,
    }));
  },
);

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

it('does not normalize incidental number words or malformed quantities', () => {
  const { api, command } = setup();
  command('я говорю о расстоянии до двух километров');
  command('не дальше два три километра');
  expect(api.syncState).not.toHaveBeenCalled();
});

it.each(['не бери заказ', 'не исключай зону тридцать семь', 'как принять заказ?', 'есть включи из от', 'ставь 500 если выгодно',
  'Не ставь пятьсот', 'Не надо ставить пятьсот', 'Не включай тихий режим', 'Не выключай тихий режим',
  'А если поставить пятьсот?', 'Сколько будет пятьсот?', 'Пятьсот или шестьсот', 'ставь пятьсот или шестьсот',
  'ставь', 'поставь тельца', 'минимум тельца', 'не дальше двух', 'давай то', 'тридцать семь', 'став пятьсот'])(
  'does not perform an order or filter operation for %s even with order context',
  (text) => {
    const { api, command } = setup();
    api.say.mockClear();
    command(text, 19);
    expect(api.syncState).not.toHaveBeenCalled();
    expect(api.markSkipped).not.toHaveBeenCalled();
    expect(api.setSoundEnabled).not.toHaveBeenCalled();
    expect(api.say).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ speak: false }));
  },
);

it.each([
  ['минимальная цена за рублей', 'Какую минимальную цену установить?'],
  ['не дальше двух', 'Двух метров или километров?'],
  ['из ключи зону тридцать семь', 'Зона назначения 37 исключена'],
])('replies once and respects quiet mode for %s', (text, reply) => {
  const { api, command } = setup();
  api.say.mockClear();
  command(text);
  expect(api.say).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: reply, speak: false }));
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
      text: text === 'исключи зону' ? 'Какую зону исключить?' : 'Укажите номер зоны целым неотрицательным числом',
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

it('never maps an origin request to the destination filter', () => {
  const { api, command } = setup();
  command('исключи зону');
  command('не показывай заказы из зоны 37');
  expect(api.say).toHaveBeenLastCalledWith(expect.objectContaining({
    text: 'Фильтр по зоне отправления пока недоступен',
  }));
  command('тридцать семь');
  expect(api.syncState).not.toHaveBeenCalled();
  command('не хочу ехать в зону 37');
  expect(api.syncState).toHaveBeenCalledExactlyOnceWith({ filters: { ...filters, excluded_zones: [12, 37] } });
});

it.each([
  ['минимальная цена за рублей', 'Триста', { min_price: 300 }],
  ['не дальше двух', 'Километров', { max_pickup_m: 2000 }],
  ['исключи зону', 'Тридцать семь', { excluded_zones: [12, 37] }],
  ['верни зону', 'двенадцать', { excluded_zones: [] }],
])('applies %s only after the answer %s', (request, answer, patch) => {
  const { api, command } = setup();
  api.say.mockClear();
  command(request);
  expect(api.syncState).not.toHaveBeenCalled();
  expect(api.say).toHaveBeenCalledTimes(1);
  command(answer);
  expect(api.syncState).toHaveBeenCalledExactlyOnceWith({ filters: { ...filters, ...patch } });
  expect(api.say).toHaveBeenCalledTimes(2);
  expect(api.say.mock.calls.every(([reply]) => !reply.speak)).toBe(true);
  command(answer);
  expect(api.syncState).toHaveBeenCalledTimes(1);
});

it('repeats the prompt without guessing a parameter or extending its deadline', () => {
  vi.useFakeTimers({ toFake: ['performance'] });
  try {
    const { api, command } = setup();
    command('не дальше двух');
    vi.advanceTimersByTime(14_999);
    command('рублей', 19);
    expect(api.say).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Двух метров или километров?' }));
    vi.advanceTimersByTime(1);
    command('километров');
    expect(api.syncState).not.toHaveBeenCalled();
    expect(api.markSkipped).not.toHaveBeenCalled();
    expect(api.say).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Команда не распознана' }));
  } finally {
    vi.useRealTimers();
  }
});

it.each(['отмена', 'нет', 'не бери заказ', 'сбрось фильтры', 'конец смены', 'выход из Mock'])(
  'discards the previous clarification on %s', (action) => {
    const { api, command, mock } = setup();
    command('исключи зону');
    if (action === 'конец смены') mock.onEvent({ type: 'shift_end', event_id: 'end', ts }, api);
    else if (action === 'выход из Mock') mock.clearClarification();
    else command(action, 19);
    const changes = action === 'сбрось фильтры' ? 1 : 0;
    command('37', 19);
    expect(api.syncState).toHaveBeenCalledTimes(changes);
    expect(api.markSkipped).not.toHaveBeenCalled();
  },
);

it('keeps only the latest independent clarification', () => {
  const { api, command } = setup();
  command('исключи зону');
  command('минимальная цена');
  command('триста');
  expect(api.syncState).toHaveBeenCalledExactlyOnceWith({ filters: { ...filters, min_price: 300 } });
});

it('accepts a corrected answer after an unrelated answer without guessing a value', () => {
  const { api, command } = setup();
  command('минимальная цена за рублей');
  command('не знаю');
  expect(api.syncState).not.toHaveBeenCalled();
  command('триста рублей');
  expect(api.syncState).toHaveBeenCalledExactlyOnceWith({ filters: { ...filters, min_price: 300 } });
});

it.each([
  ['бери', 'Беру заказ 19', { driver_decision: { order_id: 19, decision: 'accept', bid: null } }],
  ['минимум триста рублей', 'Фильтр от 300 рублей', { filters: { ...filters, min_price: 300 } }],
  ['не дальше двух километров', 'Подача до 2.0 км', { filters: { ...filters, max_pickup_m: 2000 } }],
  ['минимум пятьсот', 'Фильтр от 500 рублей', { filters: { ...filters, min_price: 500 } }],
  ['пропусти', 'Пропускаю', { driver_decision: { order_id: 19, decision: 'skip', bid: null } }],
  ['сбрось фильтры', 'Фильтры сброшены', { filters: { min_price: null, max_pickup_m: null, excluded_zones: [] } }],
  ['выключи режим пассажира', 'Режим пассажира выключен', { passenger_in_car: false }],
  ['минимум два километра', 'Для подачи доступно максимальное расстояние. Какое установить?', null],
  ['не больше звук километров', 'Какое максимальное расстояние подачи установить?', null],
  ['пассажир салоне', 'Режим пассажира включён', { passenger_in_car: true }],
  ['не дальше дом километров', 'Какое максимальное расстояние подачи установить?', null],
  ['не больше двух километров', 'Подача до 2.0 км', { filters: { ...filters, max_pickup_m: 2000 } }],
  ['ставь минимум пятьсот', 'Фильтр от 500 рублей', { filters: { ...filters, min_price: 500 } }],
  ['минимум тысяча', 'Фильтр от 1000 рублей', { filters: { ...filters, min_price: 1000 } }],
  ['минимум тысяча рублей', 'Фильтр от 1000 рублей', { filters: { ...filters, min_price: 1000 } }],
  ['только тысячи рублей', 'Если нужна минимальная цена, назовите её со словом «от»', null],
  ['ставь триста', 'Ставлю 300 рублей', { driver_decision: { order_id: 19, decision: 'bid', bid: 300 } }],
] as const)('handles physical transcript %s', (text, reply, patch) => {
  const { api, command } = setup();
  api.say.mockClear();
  command(text, 19);
  expect(api.say).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: reply }));
  if (patch) expect(api.syncState).toHaveBeenCalledExactlyOnceWith(patch);
  else expect(api.syncState).not.toHaveBeenCalled();
  expect(api.markSkipped).toHaveBeenCalledTimes(text === 'пропусти' ? 1 : 0);
  expect(api.setSoundEnabled).not.toHaveBeenCalled();
});

it.each(['не больше звук километров', 'не дальше дом километров'])('waits for a real amount after %s', (text) => {
  const { api, command } = setup();
  command(text, 19);
  command('дом', 19);
  expect(api.syncState).not.toHaveBeenCalled();
  command('двух', 19);
  expect(api.syncState).toHaveBeenCalledExactlyOnceWith({ filters: { ...filters, max_pickup_m: 2000 } });
});

it.each([
  ['пассажир в салоне', true], ['пассажир салоне', true], ['пассажир сел', true], ['пассажир вышел', false],
  ['включи режим пассажира', true], ['выключи режим пассажира', false],
  ['включи тихий режим', true], ['выключи тихий режим', false],
] as const)('applies %s through passenger state alone', (text, passenger) => {
  const { api, command } = setup();
  command(text);
  expect(api.syncState).toHaveBeenCalledExactlyOnceWith({ passenger_in_car: passenger });
  expect(api.say).toHaveBeenLastCalledWith(expect.objectContaining({ speak: !passenger }));
  expect(api.setSoundEnabled).not.toHaveBeenCalled();
});

it('keeps the explicit mute when changing passenger mode and keeps passenger mode when changing sound', () => {
  const { api, command } = setup();
  command('выключи звук');
  expect(api.say).toHaveBeenLastCalledWith(expect.objectContaining({ speak: false }));
  command('пассажир вышел');
  expect(api.syncState).toHaveBeenCalledExactlyOnceWith({ passenger_in_car: false });
  expect(api.setSoundEnabled.mock.calls).toEqual([[false]]);
  command('пассажир сел');
  command('включи звук');
  expect(api.setSoundEnabled.mock.calls).toEqual([[false], [true]]);
  expect(api.syncState.mock.calls).toEqual([[{ passenger_in_car: false }], [{ passenger_in_car: true }]]);
  expect(api.say).toHaveBeenLastCalledWith(expect.objectContaining({ speak: false }));
});

it.each(['бери', 'бери бери', 'пропусти', 'ставь 500'])('does not redirect an expired voice action %s to B', (text) => {
  const { api, mock } = setup();
  api.say.mockClear();
  mock.onEvent({ type: 'driver_utterance', ts, event_id: 'voice', real_ts: ts, text,
    active_notification_order_id: 20, last_announced_order_id: 20,
    voiceTarget: { status: 'unavailable', orderId: 19 },
  }, api);
  expect(api.syncState).not.toHaveBeenCalled();
  expect(api.markSkipped).not.toHaveBeenCalled();
  expect(api.say).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'Исходный заказ уже недоступен' }));
});

it('performs one repeated acceptance only against the available pinned order', () => {
  const { api, mock, command } = setup();
  command('бери бери', 20);
  expect(api.syncState).not.toHaveBeenCalled();
  mock.onEvent({ type: 'driver_utterance', ts, event_id: 'voice', real_ts: ts, text: 'бери бери',
    active_notification_order_id: 20, last_announced_order_id: 20,
    voiceTarget: { status: 'available', orderId: 19 },
  }, api);
  expect(api.syncState).toHaveBeenCalledExactlyOnceWith({ driver_decision: { order_id: 19, decision: 'accept', bid: null } });
});

it.each(['available', 'unavailable', 'ambiguous'] as const)('bids only on an available pinned voice target (%s)', status => {
  const { api, mock } = setup();
  mock.onEvent({ type: 'driver_utterance', ts, event_id: 'voice', real_ts: ts, text: 'Поставь пятьсот',
    active_notification_order_id: 20, last_announced_order_id: 20,
    voiceTarget: { status, orderId: status === 'ambiguous' ? null : 19 },
  }, api);
  if (status === 'available') {
    expect(api.syncState).toHaveBeenCalledExactlyOnceWith({ driver_decision: { order_id: 19, decision: 'bid', bid: 500 } });
  } else {
    expect(api.syncState).not.toHaveBeenCalled();
  }
});

it('processes a global filter independently of an unavailable voice target', () => {
  const { api, mock } = setup();
  mock.onEvent({ type: 'driver_utterance', ts, event_id: 'voice', real_ts: ts, text: 'минимум пятьсот',
    active_notification_order_id: 20, last_announced_order_id: 20,
    voiceTarget: { status: 'unavailable', orderId: 19 },
  }, api);
  expect(api.syncState).toHaveBeenCalledExactlyOnceWith({ filters: { ...filters, min_price: 500 } });
});

it('does not greet on a silent restore and greets on a new shift', () => {
  const { api, mock } = setup();
  const start = { type: 'shift_start', event_id: 'restore', ts, shift_id: 1, driver_id: 1,
    driver_zone: null, passenger_in_car: true, filters } as const;
  expect(api.say).toHaveBeenCalledTimes(1);
  mock.onEvent({ ...start, silentRestore: true }, api);
  expect(api.say).toHaveBeenCalledTimes(1);
  mock.onEvent({ ...start, event_id: 'new', shift_id: 2 }, api);
  expect(api.say).toHaveBeenCalledTimes(2);
});
