import { afterEach, expect, it, vi } from 'vitest';
import { mergeDriverState, type DriverState } from '../core/driverState';
import type { AssistantApi } from '../types/simulator';
import { MockAssistant } from './mockAssistant';
import { WsAssistantBridge } from './wsAssistantBridge';

class TestSocket {
  static readonly OPEN = 1;
  static latest: TestSocket;
  readyState = 0;
  onopen?: () => void;
  onclose?: () => void;
  onerror?: () => void;
  onmessage?: (event: { data: string }) => void;
  send = vi.fn<(message: string) => void>();
  close = vi.fn();

  constructor() {
    TestSocket.latest = this;
  }

  open() {
    this.readyState = TestSocket.OPEN;
    this.onopen?.();
  }

  reply(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

afterEach(() => vi.unstubAllGlobals());

const initialDriverState: DriverState = {
  filters: { min_price: null, max_pickup_m: null, excluded_zones: [] },
  passenger_in_car: false,
};

it('resumes snapshots without duplicate recommendations or order confirmations', () => {
  vi.stubGlobal('WebSocket', TestSocket);
  const status = vi.fn();
  const api = {
    say: vi.fn<AssistantApi['say']>(),
    syncState: vi.fn<AssistantApi['syncState']>(),
    log: vi.fn(),
    markSkipped: vi.fn(),
  };
  const bridge = new WsAssistantBridge(status, vi.fn());
  const ts = '2026-03-14 18:00:00';
  const resumedTs = '2026-03-14 18:00:05';
  const connect = (time: string) => {
    bridge.connect('wss://test.invalid/ws/shift', () => time, () => initialDriverState);
    const socket = TestSocket.latest;
    socket.open();
    return socket;
  };

  const first = connect(ts);
  bridge.onEvent({
    type: 'shift_start', event_id: 'start', ts, shift_id: 1, driver_id: 1, driver_zone: null,
    passenger_in_car: true, filters: { min_price: null, max_pickup_m: null, excluded_zones: [] },
  }, api);
  bridge.onEvent({
    type: 'feed_update', event_id: 'feed', ts, driver_zone: null, radius_m: 1000,
    orders: [], added_order_ids: [], removed_order_ids: [],
  }, api);
  const feedId = JSON.parse(first.send.mock.calls[1][0]).event_id;
  const recommendation = {
    type: 'assistant_message', reply_to_event_id: feedId, ts,
    payload: { action: 'recommend', order_id: 1, bid: 250, text: 'Рекомендую 250 ₽',
      speak: true, has_audio: false, audio_mime: null },
  };
  first.reply(recommendation);
  first.onerror?.();
  first.onclose?.();
  expect(status.mock.lastCall?.[0]).toBe('error');
  expect(bridge.isConnected()).toBe(false);

  const second = connect(resumedTs);
  expect(second.send.mock.calls.map(([message]) => JSON.parse(message))).toEqual([
    expect.objectContaining({ type: 'shift_start', ts: resumedTs }),
    expect.objectContaining({ type: 'feed_update', ts: resumedTs }),
  ]);
  second.reply(recommendation);
  expect(api.say).toHaveBeenCalledTimes(1);

  bridge.onEvent({
    type: 'driver_utterance', event_id: 'command', ts: resumedTs, real_ts: resumedTs,
    text: 'бери', order_id: 1, active_notification_order_id: null, last_announced_order_id: 1,
  }, api);
  const command = JSON.parse(second.send.mock.calls[2][0]);
  expect(command.payload.text).toBe('бери заказ 1');
  const reply = { reply_to_event_id: command.event_id, ts: resumedTs };
  second.reply({
    ...reply, type: 'state_sync', payload: { driver_decision: { order_id: 1, decision: 'accept', bid: 220 } },
  });
  second.reply({
    ...reply, type: 'assistant_message',
    payload: { ...recommendation.payload, action: 'info', bid: 220, text: 'Беру заказ' },
  });
  expect(api.syncState).not.toHaveBeenCalled();
  expect(api.say.mock.lastCall?.[0].text).toBe('Беру заказ');

  second.onclose?.();
  expect(status.mock.lastCall?.[0]).toBe('disconnected');
  expect(bridge.isConnected()).toBe(false);
});

it('omits incomplete economics and keeps a rejected feed out of reconnect snapshots', () => {
  vi.stubGlobal('WebSocket', TestSocket);
  const error = vi.fn();
  const api = { say: vi.fn(), syncState: vi.fn(), log: vi.fn(), markSkipped: vi.fn() };
  const bridge = new WsAssistantBridge(vi.fn(), error, { commissionRate: 0 });
  const ts = '2026-03-14 18:00:00';
  const start = () => {
    bridge.connect('wss://test.invalid/ws/shift', () => ts, () => initialDriverState);
    TestSocket.latest.open();
    return TestSocket.latest;
  };
  const socket = start();
  bridge.onEvent({
    type: 'shift_start', event_id: 'start', ts, shift_id: 1, driver_id: 2, driver_zone: 3,
    passenger_in_car: false, filters: { min_price: 0, max_pickup_m: null, excluded_zones: [] },
  }, api);
  expect(JSON.parse(socket.send.mock.calls[0][0]).payload).toEqual({
    shift_id: 1, driver_id: 2, passenger_in_car: false,
    filters: { min_price: 0, max_pickup_m: null, excluded_zones: [] },
  });
  expect(error).toHaveBeenCalledWith(expect.stringContaining('economics.costPerKm'));

  bridge.onEvent({
    type: 'feed_update', event_id: 'feed', ts, driver_zone: null, radius_m: 0,
    added_order_ids: [], removed_order_ids: [], orders: [],
  }, api);
  bridge.onEvent({
    type: 'feed_update', event_id: 'invalid', ts, driver_zone: null, radius_m: 0,
    added_order_ids: [1], removed_order_ids: [], orders: [{
      order_id: 1, pickup_m: null, from_zone: null, to_zone: null, trip_distance_m: null,
      trip_duration_s: null, passenger_price: null, recommended_price: null, created_ts: null,
    }],
  }, api);
  expect(error).toHaveBeenCalledWith(expect.stringContaining('order.pickup_m'));
  expect(socket.send).toHaveBeenCalledTimes(2);
  expect(start().send.mock.calls.map(([message]) => JSON.parse(message).event_id))
    .toEqual(['1:start', '1:feed']);
});

const ts = '2026-03-14 18:00:00';
const assistantMessage = {
  type: 'assistant_message', ts, reply_to_event_id: '1:event',
  payload: { action: 'recommend', order_id: 1, bid: 250, text: 'Рекомендация',
    speak: false, has_audio: false, audio_mime: null },
};

function connectedBridge() {
  vi.stubGlobal('WebSocket', TestSocket);
  let driverState = initialDriverState;
  const api = {
    say: vi.fn<AssistantApi['say']>(),
    markSkipped: vi.fn<AssistantApi['markSkipped']>(),
    syncState: vi.fn<AssistantApi['syncState']>(patch => {
      driverState = mergeDriverState(driverState, patch);
    }),
    log: vi.fn(),
  };
  const error = vi.fn();
  const bridge = new WsAssistantBridge(vi.fn(), error);
  const connect = () => {
    bridge.connect('wss://test.invalid/ws/shift', () => ts, () => driverState);
    const socket = TestSocket.latest;
    socket.open();
    return socket;
  };
  const socket = connect();
  bridge.onEvent({
    type: 'shift_start', ts, event_id: 'start', shift_id: 1, driver_id: 1,
    driver_zone: null, passenger_in_car: false,
    filters: { min_price: null, max_pickup_m: null, excluded_zones: [] },
  }, api);
  return { api, error, socket, bridge, connect, getDriverState: () => driverState };
}

it('deduplicates identical normalized replies and accepts changed bids and distinct replies to one event', () => {
  const { api, socket } = connectedBridge();
  socket.reply(assistantMessage);
  socket.reply({ extra: true, ...assistantMessage, payload: { ...assistantMessage.payload, extra: true } });
  socket.reply({ ...assistantMessage, payload: { ...assistantMessage.payload, bid: 251.5 } });
  socket.reply({ ...assistantMessage, payload: {
    ...assistantMessage.payload, action: 'new_action', order_id: null, bid: null, text: 'Справка',
  } });
  socket.reply({ ...assistantMessage, payload: { ...assistantMessage.payload, bid: null } });
  expect(api.say.mock.calls.map(([input]) => input)).toEqual([
    { action: 'recommend', order_id: 1, bid: 250, text: 'Рекомендация', speak: false, ts },
    { action: 'recommend', order_id: 1, bid: 251.5, text: 'Рекомендация', speak: false, ts },
    { action: 'new_action', order_id: null, bid: null, text: 'Справка', speak: false, ts },
    { action: 'recommend', order_id: 1, bid: null, text: 'Рекомендация', speak: false, ts },
  ]);
});

it('preserves skipped items and handles an empty array and replies without correlation', () => {
  const { api, socket } = connectedBridge();
  const items = [{ order_id: 10, reason: 'исходная причина' }, { order_id: 11, reason: 'другая' }];
  socket.reply({ type: 'orders_skipped', ts, payload: { items: [] } });
  socket.reply({ type: 'orders_skipped', ts, payload: { items } });
  expect(api.markSkipped.mock.calls).toEqual([[[], ts], [items, ts]]);
});

it('applies validated filters and skips, without treating a bid or accept as removal', () => {
  const { api, socket, bridge } = connectedBridge();
  const filters = { min_price: 0, max_pickup_m: null, excluded_zones: [4] };
  const skip = { decision: 'skip', bid: null, order_id: 3 };
  const state = { type: 'state_sync', ts, reply_to_event_id: '1:event' };
  socket.reply({ ...state, payload: { filters, passenger_in_car: true, extra: 'ignored' } });
  socket.reply({ ...state, payload: { driver_decision: { order_id: 1, decision: 'bid', bid: 100 } } });
  socket.reply({ ...state, payload: { driver_decision: { order_id: 2, decision: 'accept', bid: null } } });
  socket.reply({ ...state, payload: { driver_decision: skip } });
  socket.reply({ ...state, payload: { shift_active: false } });
  expect(api.syncState.mock.calls).toEqual([
    [{ filters, passenger_in_car: true, driver_decision: undefined }],
    [{ filters: undefined, passenger_in_car: undefined, driver_decision: skip }],
  ]);
  bridge.onEvent({
    type: 'feed_update', ts, event_id: 'feed', driver_zone: null, radius_m: 0,
    added_order_ids: [1, 2, 3], removed_order_ids: [], orders: [1, 2, 3].map(order_id => ({
      order_id, pickup_m: 0, from_zone: null, to_zone: null, trip_distance_m: null,
      trip_duration_s: null, passenger_price: null, recommended_price: null, created_ts: null,
    })),
  }, api);
  const feed = JSON.parse(socket.send.mock.lastCall![0]);
  expect(feed.payload.orders.map((order: { order_id: number }) => order.order_id)).toEqual([1, 2]);
});

it('handles error without ts or reply ID, with no raw server content in diagnostics', () => {
  const { api, socket, error } = connectedBridge();
  socket.reply({ type: 'error', payload: { code: 'sensitive-value', message: 'sensitive-value' } });
  expect(error.mock.calls).toEqual([['Buddee вернул ошибку обработки команды.']]);
  socket.reply(assistantMessage);
  expect(api.say).toHaveBeenCalledOnce();
});

it('ignores unsupported message types and stale replies', () => {
  const { api, socket, error } = connectedBridge();
  socket.reply({ type: 'future_message', payload: { future: true } });
  socket.reply({ ...assistantMessage, reply_to_event_id: '0:event' });
  expect(error).not.toHaveBeenCalled();
  expect(api.say).not.toHaveBeenCalled();
  socket.reply(assistantMessage);
  expect(api.say).toHaveBeenCalledOnce();
});

const invalidReplies: [string, unknown][] = [
  ['конверта', null],
  ['конверта', []],
  ['type', { ...assistantMessage, type: 4 }],
  ['reply_to_event_id', { ...assistantMessage, reply_to_event_id: 'a'.repeat(129) }],
  ['reply_to_event_id', { ...assistantMessage, reply_to_event_id: null }],
  ['ts', { ...assistantMessage, ts: undefined }],
  ['ts', { ...assistantMessage, ts: '2026-02-30 18:00:00' }],
  ['payload', { ...assistantMessage, payload: [] }],
  ['payload.action', { ...assistantMessage, payload: { ...assistantMessage.payload, action: false } }],
  ['payload.order_id', { ...assistantMessage, payload: { ...assistantMessage.payload, order_id: 0 } }],
  ['payload.bid', { ...assistantMessage, payload: { ...assistantMessage.payload, bid: -1 } }],
  ['payload.bid', { ...assistantMessage, payload: { ...assistantMessage.payload, bid: 2_147_483_648 } }],
  ['payload.text', { ...assistantMessage, payload: { ...assistantMessage.payload, text: null } }],
  ['payload.speak', { ...assistantMessage, payload: { ...assistantMessage.payload, speak: 'false' } }],
  ['payload.has_audio', { ...assistantMessage, payload: { ...assistantMessage.payload, has_audio: true } }],
  ['payload.audio_mime', { ...assistantMessage, payload: { ...assistantMessage.payload, audio_mime: 'audio/wav' } }],
  ['reason', { type: 'orders_skipped', ts, payload: {
    items: [{ order_id: 1, reason: 'valid' }, { order_id: 2, reason: 3 }],
  } }],
  ['filters.max_pickup_m', { type: 'state_sync', ts, payload: {
    filters: { min_price: 0, max_pickup_m: -1, excluded_zones: [] },
  } }],
  ['driver_decision.order_id', { type: 'state_sync', ts, payload: {
    driver_decision: { order_id: 1.5, decision: 'skip', bid: null },
  } }],
  ['driver_decision.decision', { type: 'state_sync', ts, payload: {
    driver_decision: { order_id: 1, decision: 'unknown', bid: null },
  } }],
  ['driver_decision.bid', { type: 'state_sync', ts, payload: {
    driver_decision: { order_id: 1, decision: 'bid', bid: 10.5 },
  } }],
  ['payload.message', { type: 'error', payload: { code: 'invalid', message: 0 } }],
];

it.each(invalidReplies)('rejects invalid %s and continues processing', (field, reply) => {
  const { api, socket, error } = connectedBridge();
  socket.onmessage?.({ data: JSON.stringify(reply) });
  expect(error).toHaveBeenCalledWith(expect.stringContaining(field));
  expect(api.say).not.toHaveBeenCalled();
  expect(api.syncState).not.toHaveBeenCalled();
  expect(api.markSkipped).not.toHaveBeenCalled();
  socket.reply(assistantMessage);
  expect(api.say).toHaveBeenCalledOnce();
});

it('recovers after malformed JSON without exposing the raw frame', () => {
  const { api, socket, error } = connectedBridge();
  socket.onmessage?.({ data: '{sensitive-value' });
  expect(error.mock.calls).toEqual([['Некорректное сообщение от Buddee: Некорректный JSON']]);
  socket.reply(assistantMessage);
  expect(api.say).toHaveBeenCalledOnce();
});

it('applies repeatable state patches without echo and replays current settings rather than the original shift snapshot', () => {
  const { api, socket, bridge, connect, getDriverState } = connectedBridge();
  bridge.onEvent({
    type: 'driver_utterance', ts, event_id: 'filter', text: 'до 2 км', real_ts: ts,
    active_notification_order_id: null, last_announced_order_id: null,
  }, api);
  const commandId = JSON.parse(socket.send.mock.lastCall![0]).event_id;
  const settings = { filters: { min_price: 0, max_pickup_m: 2000, excluded_zones: [4] }, passenger_in_car: true };
  const message = { type: 'state_sync', ts, reply_to_event_id: commandId, payload: settings };
  socket.reply(message);
  const current = getDriverState();
  socket.reply(message);
  expect(getDriverState()).toEqual(settings);
  expect(getDriverState()).toBe(current);
  expect(socket.send).toHaveBeenCalledTimes(2);

  socket.reply({
    ...message, payload: { filters: { min_price: null, max_pickup_m: null, excluded_zones: [] } },
  });
  expect(getDriverState().passenger_in_car).toBe(true);
  socket.reply({ ...message, payload: { passenger_in_car: false } });
  expect(getDriverState()).toEqual(initialDriverState);
  socket.reply(message);

  const resumed = connect();
  expect(resumed.send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(resumed.send.mock.lastCall![0]).payload).toMatchObject(settings);
});

it.each(['accept', 'bid'] as const)('treats %s as intent in either message order', (decision) => {
  for (const order of ['message-first', 'sync-first']) {
    const { api, socket } = connectedBridge();
    const message = { ...assistantMessage, payload: { ...assistantMessage.payload, action: 'info', text: 'Ответ сервера' } };
    const state = { type: 'state_sync', ts, reply_to_event_id: message.reply_to_event_id,
      payload: { driver_decision: { order_id: 1, decision, bid: 250 } } };
    for (const reply of order === 'message-first' ? [message, state] : [state, message]) socket.reply(reply);
    expect(api.say).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'Ответ сервера' }));
    expect(api.syncState).not.toHaveBeenCalled();
    expect(socket.send).toHaveBeenCalledTimes(1);
  }
});

it('closes the old projection and rejects its late correlated replies after a new shift', () => {
  const { api, socket, bridge, connect } = connectedBridge();
  socket.reply(assistantMessage);
  const uncorrelated = { ...assistantMessage, reply_to_event_id: undefined };
  socket.reply(uncorrelated);
  const skipped = { type: 'state_sync', ts, reply_to_event_id: '1:event',
    payload: { driver_decision: { order_id: 1, decision: 'skip', bid: null } } };
  socket.reply(skipped);
  socket.reply(skipped);
  expect(api.syncState).toHaveBeenCalledTimes(1);
  bridge.onEvent({ type: 'shift_end', ts, event_id: 'end' }, api);
  socket.reply(uncorrelated);
  expect(api.say).toHaveBeenCalledTimes(2);

  const resumed = connect();
  expect(resumed.send).not.toHaveBeenCalled();
  bridge.onEvent({ ...initialDriverState, type: 'shift_start', ts, event_id: 'new',
    shift_id: 2, driver_id: 1, driver_zone: null }, api);
  resumed.reply(skipped);
  resumed.reply(assistantMessage);
  expect(api.syncState).toHaveBeenCalledTimes(1);
  expect(api.say).toHaveBeenCalledTimes(2);
  resumed.reply({ ...assistantMessage, reply_to_event_id: '2:event' });
  resumed.reply(uncorrelated);
  resumed.reply(uncorrelated);
  expect(api.say).toHaveBeenCalledTimes(4);
  resumed.reply({ ...skipped, reply_to_event_id: '2:event' });
  expect(api.syncState).toHaveBeenCalledTimes(2);
});

it('restores mock orders silently and keeps local mock decision behavior', () => {
  const mock = new MockAssistant();
  const api = { say: vi.fn(), syncState: vi.fn(), markSkipped: vi.fn(), log: vi.fn() };
  mock.onEvent({ ...initialDriverState, type: 'shift_start', ts, event_id: 'start',
    shift_id: 1, driver_id: 1, driver_zone: null }, api);
  mock.restoreOrders([{
    order_id: 7, pickup_m: 0, from_zone: null, to_zone: null, trip_distance_m: null,
    trip_duration_s: null, passenger_price: 350, recommended_price: null, created_ts: null,
  }], null);
  expect(api.say).toHaveBeenCalledTimes(1);
  mock.onEvent({ type: 'driver_utterance', ts, event_id: 'mock', text: 'бери', real_ts: ts,
    order_id: 7, active_notification_order_id: null, last_announced_order_id: null }, api);
  expect(api.syncState).toHaveBeenCalledWith({ driver_decision: { order_id: 7, decision: 'accept', bid: 350 } });
});
