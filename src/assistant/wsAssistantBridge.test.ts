import { afterEach, expect, it, vi } from 'vitest';
import type { AssistantApi } from '../types/simulator';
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
    bridge.connect('wss://test.invalid/ws/shift', () => time);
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
    payload: { action: 'recommend', order_id: 1, bid: 250, text: 'Рекомендую 250 ₽' },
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
  second.reply({ ...recommendation, ts: resumedTs });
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
    ...reply, type: 'assistant_message', payload: { action: 'info', order_id: 1, bid: 220, text: 'Беру заказ' },
  });
  expect(api.syncState.mock.lastCall?.[0].driver_decision).toBeUndefined();
  expect(api.say.mock.lastCall?.[0].text).toContain('Отклик на заказ не отправлен');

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
    bridge.connect('wss://test.invalid/ws/shift', () => ts);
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
