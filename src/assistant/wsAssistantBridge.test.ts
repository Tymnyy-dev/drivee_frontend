import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mergeDriverState, type DriverState } from '../core/driverState';
import type { AssistantApi } from '../types/simulator';
import { MockAssistant } from './mockAssistant';
import { reconnectDelayMs, ShiftSocket } from './shiftSocket';
import { WsAssistantBridge } from './wsAssistantBridge';
import { serializeLogCsv } from '../core/logger';
import { ReplayClient } from '../replay/replayClient';
import { WhisperAudioSession } from '../voice/whisperAudioSession';
import { VoiceTurnOwner, whisperTranscriptEntry } from '../voice/hybridVoice';

class TestSocket {
  static readonly OPEN = 1;
  static latest: TestSocket;
  static instances: TestSocket[] = [];
  readyState = 0;
  bufferedAmount = 0;
  protocol = '';
  onopen?: () => void;
  onclose?: () => void;
  onerror?: () => void;
  onmessage?: (event: { data: string }) => void;
  send = vi.fn<(message: string) => void>();
  close = vi.fn(() => { this.readyState = 3; });

  constructor(readonly url: string, readonly protocols?: string | string[]) {
    TestSocket.latest = this;
    TestSocket.instances.push(this);
  }

  open(protocol = '') {
    this.protocol = protocol;
    this.readyState = TestSocket.OPEN;
    this.onopen?.();
  }

  drop() {
    this.readyState = 3;
    this.onclose?.();
  }

  reply(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0);
  TestSocket.instances = [];
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const initialDriverState: DriverState = {
  filters: { min_price: null, max_pickup_m: null, excluded_zones: [] },
  passenger_in_car: false,
};

const fakeDriver = { driverId: 'test-driver', token: 'test-token_' + 'x'.repeat(24) };
const fakeService = { driverId: 'driver-701', token: 'test-service_' + 'x'.repeat(24) };

it.each(['driver', 'service'] as const)('routes a single server transcript and each reply in %s mode without resending text', async mode => {
  vi.stubGlobal('WebSocket', TestSocket);
  const bridge = new WsAssistantBridge(vi.fn(), vi.fn());
  const ts = '2026-01-02 10:00:00';
  const receivedAt = '2026-01-02 10:00:01.000';
  const rows: Parameters<typeof serializeLogCsv>[0] = [];
  const api: AssistantApi = {
    say: input => rows.push({ ts, real_ts: receivedAt, speaker: 'assistant', order_id: null, bid: null,
      text: input.text, action: input.action }),
    syncState: vi.fn(), log: vi.fn(), markSkipped: vi.fn(),
  };
  const routing = mode === 'service' ? { driver_id: fakeService.driverId } : {};
  if (mode === 'service') bridge.connectService(fakeService, () => ts, () => initialDriverState);
  else bridge.connectDriver(fakeDriver, () => ts, () => initialDriverState);
  const socket = TestSocket.latest;
  socket.open('buddee.driver.v1');
  expect(bridge.canStartVoiceAudio()).toBe(false);
  bridge.onEvent({
    type: 'shift_start', event_id: 'start', ts, driver_id: 2, shift_id: 3, driver_zone: null, ...initialDriverState,
  }, api);
  expect(bridge.canStartVoiceAudio()).toBe(true);
  const owner = new VoiceTurnOwner();
  const turn = owner.begin('drv_1', 'whisper')!;
  const close = vi.fn();
  const session = new WhisperAudioSession({
    openChannel: listener => bridge.openAudioChannel(listener),
    currentTs: () => ts,
    onState: state => {
      const entry = whisperTranscriptEntry(owner, turn, state, receivedAt);
      if (entry) rows.push(entry);
    },
    onReply: (reply, raw) => { if (reply.id) bridge.applyAudioReply(raw, reply.id, turn.id, api); },
    createEncoder: async output => ({
      sampleRate: 48000, encode: vi.fn(), flush: async () => output(Uint8Array.of(0xf8, 0xff, 0xfe)), close: vi.fn(),
    }),
    prepareMicrophone: async () => ({ start: vi.fn(), flush: async () => {}, close }),
  });
  const textFrames = () => socket.send.mock.calls.flatMap(([value]) => typeof value === 'string' ? [JSON.parse(value)] : []);
  await session.start();
  const start = textFrames().find(frame => frame.type === 'audio_start');
  const started = {
    type: 'audio_started', reply_to_event_id: start.event_id, ts, payload: { max_seconds: 15, max_bytes: 90000 },
  };
  if (mode === 'service') {
    socket.reply(started);
    socket.reply({ ...started, driver_id: '701' });
    expect(session.state.phase).toBe('waiting-start');
  }
  socket.reply({ ...started, ...routing });
  await session.stop();
  const end = textFrames().find(frame => frame.type === 'audio_end');
  const transcript = {
    type: 'transcript', reply_to_event_id: end.event_id, ts, ...routing,
    payload: { text: 'Нейтральная фраза', audio_ms: 20, processing_ms: 10 },
  };
  const reply = {
    type: 'assistant_message', reply_to_event_id: end.event_id, ts, ...routing,
    payload: { action: 'answer', order_id: null, bid: null, text: 'Ответ', speak: true, has_audio: false, audio_mime: null },
  };
  socket.reply({ ...transcript, reply_to_event_id: 'late' });
  if (mode === 'service') {
    socket.reply({ ...transcript, driver_id: '701' });
    socket.reply({ ...reply, driver_id: '701' });
    expect(rows).toEqual([]);
  }
  socket.reply(transcript);
  socket.reply(transcript);
  socket.reply(reply);
  socket.reply(reply);
  socket.reply({ ...reply, payload: { ...reply.payload, text: 'Продолжение' } });
  expect(rows.map(row => row.text)).toEqual(['Нейтральная фраза', 'Ответ', 'Продолжение']);
  expect(rows[0]).toMatchObject({ ts, real_ts: receivedAt, speaker: 'driver' });
  expect(textFrames().map(frame => frame.type)).toEqual(['shift_start', 'audio_start', 'audio_end']);
  for (const frame of textFrames()) expect(frame.driver_id).toBe(routing.driver_id);
  const binary = socket.send.mock.calls.map(([frame]) => frame).filter(frame => typeof frame !== 'string');
  expect(binary).toHaveLength(1);
  expect(Array.from(new Uint8Array(binary[0] as unknown as ArrayBuffer))).toEqual([0, 0, 1, 3, 0xf8, 0xff, 0xfe]);

  bridge.onEvent({
    type: 'driver_utterance', event_id: 'separate-text', ts, real_ts: receivedAt, text: 'Обычный текст',
    active_notification_order_id: null, last_announced_order_id: null,
  }, api);
  expect(textFrames().at(-1)?.type).toBe('driver_utterance');
  const exported = serializeLogCsv(rows);
  expect(exported).not.toContain(fakeDriver.token);
  expect(exported).not.toContain(fakeService.token);
  expect(exported).not.toMatch(/audio_(?:end|start)|255/);
  expect(exported.match(/Нейтральная фраза/g)).toHaveLength(1);
  bridge.discardDriverSession();
  expect(close).toHaveBeenCalled();
  socket.reply({ ...reply, payload: { ...reply.payload, text: 'Поздний ответ' } });
  expect(rows).toHaveLength(3);
});

it('shares the authorized socket between text and audio and retires the audio lease on reconnect', () => {
  vi.stubGlobal('WebSocket', TestSocket);
  const bridge = new WsAssistantBridge(vi.fn(), vi.fn());
  const ts = '2026-01-02 10:00:00';
  const audio = { message: vi.fn().mockReturnValue(false), disconnected: vi.fn() };
  expect(() => bridge.openAudioChannel(audio)).toThrow('недоступен');
  bridge.connectDriver(fakeDriver, () => ts, () => initialDriverState);
  const socket = TestSocket.latest;
  socket.open('buddee.driver.v1');
  const channel = bridge.openAudioChannel(audio);
  expect(() => bridge.openAudioChannel(audio)).toThrow('недоступен');
  const frame = Uint8Array.of(0, 0, 1, 1, 0xf8).buffer;
  channel.send(frame);
  expect(socket.send).toHaveBeenCalledWith(frame);
  socket.bufferedAmount = 65536;
  expect(() => channel.send(frame)).toThrow('переполнена');
  socket.bufferedAmount = 0;
  bridge.onEvent({
    type: 'shift_start', event_id: 'start', ts, driver_id: 2, shift_id: 3, driver_zone: null,
    ...initialDriverState,
  }, { say: vi.fn(), syncState: vi.fn(), log: vi.fn(), markSkipped: vi.fn() });
  expect(socket.send).toHaveBeenCalledWith(expect.stringContaining('"type":"shift_start"'));
  socket.drop();
  expect(audio.disconnected).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1000);
  const restored = TestSocket.latest;
  restored.open('buddee.driver.v1');
  expect(restored.send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('"type":"shift_start"'));
  expect(() => channel.send(frame)).toThrow('закрыт');
  bridge.disconnect();
});

it('connects the assistant with driver subprotocols only and keeps the watcher anonymous', () => {
  vi.stubGlobal('WebSocket', TestSocket);
  const status = vi.fn();
  const bridge = new WsAssistantBridge(status, vi.fn());
  const now = () => '2026-01-02 10:00:00';
  const state = () => initialDriverState;
  bridge.connectDriver({ ...fakeDriver, token: '' }, now, state);
  expect(TestSocket.instances).toHaveLength(0);
  bridge.connectDriver(fakeDriver, now, state);
  const driverSocket = TestSocket.latest;
  expect(driverSocket.url).toBe('wss://tymnyy.tw1.ru/ws/shift');
  expect(driverSocket.protocols).toEqual(['buddee.driver.v1', `bearer.${fakeDriver.token}`]);
  driverSocket.open('buddee.driver.v1');
  expect(status).toHaveBeenLastCalledWith('connected');
  expect(driverSocket.send).not.toHaveBeenCalled();

  const watcher = new ReplayClient(driverSocket.url, vi.fn());
  watcher.connect();
  const watcherSocket = TestSocket.latest;
  expect(watcherSocket.protocols).toBe('buddee.replay.watch.v1');
  watcherSocket.open('buddee.replay.watch.v1');
  expect(watcherSocket.send).toHaveBeenCalledWith('{"type":"watch_replay","runId":null,"after":0}');
  watcher.disconnect();
  bridge.disconnect();
});

it('rejects an unnegotiated driver protocol and reports opaque handshake failures without secrets', () => {
  vi.stubGlobal('WebSocket', TestSocket);
  const status = vi.fn();
  const error = vi.fn();
  const bridge = new WsAssistantBridge(status, error);
  const now = () => '2026-01-02 10:00:00';
  const state = () => initialDriverState;
  bridge.connectDriver(fakeDriver, now, state);
  const wrongProtocol = TestSocket.latest;
  wrongProtocol.open();
  expect(wrongProtocol.close).toHaveBeenCalledOnce();
  expect(wrongProtocol.send).not.toHaveBeenCalled();
  expect(status).toHaveBeenLastCalledWith('auth-error', expect.any(String));
  bridge.connectDriver(fakeDriver, now, state);
  TestSocket.latest.onerror?.();
  expect(status).toHaveBeenLastCalledWith('handshake-error', expect.any(String));
  expect(JSON.stringify([...status.mock.calls, ...error.mock.calls])).not.toContain(fakeDriver.token);
});

it('reconnects with the same credential without repeating commands and clears the old driver session on edit', () => {
  vi.stubGlobal('WebSocket', TestSocket);
  const status = vi.fn();
  const error = vi.fn();
  const ts = '2026-01-02 10:00:00';
  const rows: Parameters<typeof serializeLogCsv>[0] = [];
  const api: AssistantApi = {
    say: input => rows.push({ ts, real_ts: ts, speaker: 'assistant', order_id: null, bid: null,
      text: input.text, action: input.action }),
    syncState: vi.fn(), log: vi.fn(), markSkipped: vi.fn(),
  };
  const bridge = new WsAssistantBridge(status, error);
  const connect = (credentials = fakeDriver) => bridge.connectDriver(credentials, () => ts, () => initialDriverState);
  connect();
  const first = TestSocket.latest;
  first.open('buddee.driver.v1');
  bridge.onEvent({
    type: 'shift_start', event_id: 'start', ts, driver_id: 2, shift_id: 3, driver_zone: null,
    ...initialDriverState,
  }, api);
  bridge.onEvent({
    type: 'driver_utterance', event_id: 'voice', ts, real_ts: ts, text: 'Тест',
    active_notification_order_id: null, last_announced_order_id: null,
  }, api);
  const [shift, utterance] = first.send.mock.calls.map(([frame]) => JSON.parse(frame));
  expect(shift.payload.driver_id).toBe(2);
  expect(utterance.type).toBe('driver_utterance');
  expect(JSON.stringify(first.send.mock.calls)).not.toContain(fakeDriver.token);
  const response = {
    type: 'assistant_message', ts, reply_to_event_id: utterance.event_id,
    payload: { action: 'answer', order_id: null, bid: null, text: 'Ответ', speak: false, has_audio: false, audio_mime: null },
  };
  first.reply({ ...response, payload: { ...response.payload, text: fakeDriver.token } });
  first.reply(response);
  expect(rows).toHaveLength(1);
  expect(serializeLogCsv(rows)).not.toContain(fakeDriver.token);

  first.drop();
  vi.advanceTimersByTime(1000);
  const restored = TestSocket.latest;
  restored.open('buddee.driver.v1');
  expect(restored.protocols).toEqual(first.protocols);
  expect(restored.send.mock.calls.map(([frame]) => JSON.parse(frame).type)).toEqual(['shift_start']);

  bridge.discardDriverSession();
  expect(restored.close).toHaveBeenCalledOnce();
  const replacement = { driverId: 'other-driver', token: 'other-test_' + 'y'.repeat(24) };
  connect(replacement);
  const next = TestSocket.latest;
  next.open('buddee.driver.v1');
  expect(next.protocols).toEqual(['buddee.driver.v1', `bearer.${replacement.token}`]);
  expect(next.send).not.toHaveBeenCalled();
  restored.reply(response);
  expect(rows).toHaveLength(1);
  expect(JSON.stringify([...status.mock.calls, ...error.mock.calls])).not.toContain(fakeDriver.token);
  bridge.disconnect();
});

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
  expect(status.mock.lastCall?.[0]).toBe('reconnecting');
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
  expect(status.mock.lastCall?.[0]).toBe('reconnecting');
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

function connectedBridge(options: { currentTs?: () => string; economics?: unknown; service?: boolean } = {}) {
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
  const status = vi.fn();
  const bridge = new WsAssistantBridge(status, error, options.economics);
  const connect = () => {
    const now = options.currentTs ?? (() => ts);
    if (options.service) bridge.connectService(fakeService, now, () => driverState);
    else bridge.connect('wss://test.invalid/ws/shift', now, () => driverState);
    const socket = TestSocket.latest;
    socket.open(options.service ? 'buddee.driver.v1' : '');
    return socket;
  };
  const socket = connect();
  bridge.onEvent({
    type: 'shift_start', ts, event_id: 'start', shift_id: 1, driver_id: 1,
    driver_zone: null, passenger_in_car: false,
    filters: { min_price: null, max_pickup_m: null, excluded_zones: [] },
  }, api);
  return { api, error, status, socket, bridge, connect, getDriverState: () => driverState };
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
    { action: 'recommend', order_id: 1, bid: 250, text: 'Рекомендация', speak: false, ts, replyToEventId: 'event' },
    { action: 'recommend', order_id: 1, bid: 251.5, text: 'Рекомендация', speak: false, ts, replyToEventId: 'event' },
    { action: 'new_action', order_id: null, bid: null, text: 'Справка', speak: false, ts, replyToEventId: 'event' },
    { action: 'recommend', order_id: 1, bid: null, text: 'Рекомендация', speak: false, ts, replyToEventId: 'event' },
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

it('doubles retry delays and caps the jittered delay at thirty seconds', () => {
  expect([0, 1, 2, 3, 4, 5, 200].map(step => reconnectDelayMs(step, 0)))
    .toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
  expect(reconnectDelayMs(2, 0.5)).toBe(4_200);
  expect(reconnectDelayMs(5, 1)).toBe(30_000);
});

it('connects initially, coalesces error and close, and resets backoff only after a stable connection', () => {
  vi.stubGlobal('WebSocket', TestSocket);
  const status = vi.fn();
  const transport = new ShiftSocket(status, vi.fn());
  transport.connect('wss://test.invalid/ws/shift', () => []);
  const first = TestSocket.latest;
  expect(status.mock.lastCall?.[0]).toBe('connecting');
  expect(transport.isReady()).toBe(false);
  first.open();
  expect(status.mock.lastCall?.[0]).toBe('connected');
  expect(transport.isReady()).toBe(true);
  expect(vi.getTimerCount()).toBe(0);

  first.onerror?.();
  first.onclose?.();
  expect(vi.getTimerCount()).toBe(1);
  expect(status.mock.lastCall?.[0]).toBe('reconnecting');
  vi.advanceTimersByTime(999);
  expect(TestSocket.instances).toHaveLength(1);
  vi.advanceTimersByTime(1);
  const second = TestSocket.latest;
  second.open();
  second.drop();
  vi.advanceTimersByTime(1_999);
  expect(TestSocket.instances).toHaveLength(2);
  vi.advanceTimersByTime(1);
  const third = TestSocket.latest;
  third.open();
  vi.advanceTimersByTime(30_000);
  third.drop();
  vi.advanceTimersByTime(1_000);
  expect(TestSocket.instances).toHaveLength(4);
});

it('times out the handshake and does not keep its socket active while waiting for retry', () => {
  vi.stubGlobal('WebSocket', TestSocket);
  const status = vi.fn();
  const transport = new ShiftSocket(status, vi.fn());
  transport.connect('wss://test.invalid/ws/shift', () => []);
  const first = TestSocket.latest;
  vi.advanceTimersByTime(9_999);
  expect(first.close).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(first.close).toHaveBeenCalledOnce();
  expect(status.mock.lastCall).toEqual(['reconnecting', expect.stringContaining('время подключения')]);
  vi.advanceTimersByTime(1_000);
  expect(TestSocket.instances).toHaveLength(2);
  expect(TestSocket.instances.filter(socket => socket.readyState <= TestSocket.OPEN)).toEqual([TestSocket.latest]);
  transport.disconnect();
  expect(vi.getTimerCount()).toBe(0);
});

it('manual connect replaces the pending retry and connecting socket and ignores retired callbacks', () => {
  vi.stubGlobal('WebSocket', TestSocket);
  const status = vi.fn();
  const message = vi.fn();
  const transport = new ShiftSocket(status, message);
  const connect = () => transport.connect('wss://test.invalid/ws/shift', () => []);
  connect();
  const first = TestSocket.latest;
  first.open();
  first.drop();
  connect();
  const second = TestSocket.latest;
  connect();
  const third = TestSocket.latest;
  expect(second.close).toHaveBeenCalledOnce();
  third.open();

  first.onopen?.();
  first.onerror?.();
  second.onclose?.();
  first.reply(assistantMessage);
  expect(message).not.toHaveBeenCalled();
  expect(status.mock.lastCall?.[0]).toBe('connected');
  vi.advanceTimersByTime(31_000);
  expect(TestSocket.instances).toHaveLength(3);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['waiting for retry', 'connecting', 'connected'])('cleans up on intentional disconnect while %s', (phase) => {
  vi.stubGlobal('WebSocket', TestSocket);
  const status = vi.fn();
  const transport = new ShiftSocket(status, vi.fn());
  transport.connect('wss://test.invalid/ws/shift', () => []);
  const socket = TestSocket.latest;
  if (phase !== 'connecting') socket.open();
  if (phase === 'waiting for retry') socket.drop();

  transport.disconnect();
  expect(vi.getTimerCount()).toBe(0);
  socket.onopen?.();
  socket.onerror?.();
  socket.onclose?.();
  vi.advanceTimersByTime(30_000);
  expect(TestSocket.instances).toHaveLength(1);
  expect(status.mock.lastCall?.[0]).toBe('disconnected');
  expect(transport.isReady()).toBe(false);
});

it('does not retry a local WebSocket constructor or snapshot preparation failure', () => {
  vi.stubGlobal('WebSocket', class {
    constructor() { throw new Error('invalid URL'); }
  });
  const status = vi.fn();
  const transport = new ShiftSocket(status, vi.fn());
  transport.connect('invalid', () => []);
  expect(status.mock.lastCall?.[0]).toBe('error');
  expect(vi.getTimerCount()).toBe(0);

  vi.stubGlobal('WebSocket', TestSocket);
  transport.connect('wss://test.invalid/ws/shift', () => { throw new Error('invalid snapshot'); });
  const socket = TestSocket.latest;
  socket.open();
  expect(status.mock.lastCall?.[0]).toBe('error');
  expect(socket.send).not.toHaveBeenCalled();
  expect(socket.close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

function recordRecoverySnapshots({ api, bridge }: ReturnType<typeof connectedBridge>) {
  bridge.onEvent({
    type: 'feed_update', ts, event_id: 'feed', driver_zone: null, radius_m: 0,
    added_order_ids: [7], removed_order_ids: [],
    orders: [{ order_id: 7, pickup_m: 0, from_zone: null, to_zone: null,
      trip_distance_m: null, trip_duration_s: null, passenger_price: 350, recommended_price: null, created_ts: null }],
  }, api);
  bridge.onEvent({
    type: 'notification', ts, event_id: 'notification', order_id: 7, driver_zone: null,
    price: 350, pickup_m: 0, wave: 1, ttl_s: 5, order: null,
  }, api);
}

function sentFrames(socket: TestSocket) {
  return socket.send.mock.calls.map(([message]) => JSON.parse(message));
}

it('scopes service replies, restores the same actor and never retries an uncertain command', () => {
  let current = ts;
  const connection = connectedBridge({ service: true, currentTs: () => current });
  const { socket, bridge, api, error, status } = connection;
  expect(socket.url).toBe('wss://tymnyy.tw1.ru/ws/shift');
  expect(socket.protocols).toEqual(['buddee.driver.v1', `bearer.${fakeService.token}`]);
  recordRecoverySnapshots(connection);
  const start = sentFrames(socket)[0];
  expect(start).toMatchObject({ driver_id: 'driver-701', payload: { driver_id: 1 } });
  expect(sentFrames(socket).map(frame => frame.driver_id)).toEqual(['driver-701', 'driver-701', 'driver-701']);
  const actor = { driver_id: fakeService.driverId };
  const reply = { ...assistantMessage, reply_to_event_id: start.event_id, ...actor };
  socket.reply(assistantMessage);
  socket.reply({ ...reply, driver_id: '701' });
  socket.reply({ ...reply, reply_to_event_id: '0:start' });
  socket.reply({ ...reply, payload: { ...reply.payload, text: fakeService.token } });
  const escapedEcho = JSON.stringify({ ...reply, payload: { ...reply.payload, text: fakeService.token } })
    .replace(fakeService.token, '\\u0074' + fakeService.token.slice(1));
  socket.onmessage?.({ data: escapedEcho });
  expect(api.say).not.toHaveBeenCalled();
  socket.reply({ type: 'error', reply_to_event_id: start.event_id, payload: { code: 'invalid_message', message: 'test detail' } });
  expect(error).toHaveBeenLastCalledWith('Buddee вернул ошибку до определения водителя.');
  expect(bridge.hasCommandContext()).toBe(true);
  socket.reply(reply);
  expect(api.say).toHaveBeenCalledOnce();
  const channel = bridge.openAudioChannel({ message: () => false, disconnected: vi.fn() });
  channel.send(JSON.stringify({ type: 'audio_cancel', event_id: 'cancel', ts, payload: {} }));
  expect(sentFrames(socket).at(-1)).toEqual({ type: 'audio_cancel', event_id: 'cancel', ts, payload: {}, ...actor });
  socket.send.mockImplementationOnce(() => { throw new Error('Test socket lost after send'); });
  bridge.onEvent({
    type: 'driver_utterance', event_id: 'uncertain', ts, text: 'бери', real_ts: ts,
    active_notification_order_id: 7, last_announced_order_id: null,
  }, api);
  expect(status).toHaveBeenLastCalledWith('reconnecting', expect.any(String));
  expect(error).toHaveBeenLastCalledWith(expect.stringContaining('Результат команды неизвестен'));
  current = '2026-03-14 18:00:04';
  vi.advanceTimersByTime(1000);
  const restored = TestSocket.latest;
  restored.open('buddee.driver.v1');
  expect(restored.protocols).toEqual(socket.protocols);
  expect(sentFrames(restored).map(frame => [frame.type, frame.driver_id, frame.ts])).toEqual([
    ['shift_start', 'driver-701', current], ['feed_update', 'driver-701', current], ['notification', 'driver-701', ts],
  ]);
  socket.reply({ ...reply, payload: { ...reply.payload, text: 'Поздний ответ' } });
  expect(api.say).toHaveBeenCalledOnce();
  bridge.connectService({ ...fakeService, driverId: '701' }, () => current, () => initialDriverState);
  TestSocket.latest.open('buddee.driver.v1');
  expect(TestSocket.latest.send).not.toHaveBeenCalled();
  expect(bridge.hasCommandContext()).toBe(false);
});

it('does not open a socket when a service actor is absent or invalid', () => {
  vi.stubGlobal('WebSocket', TestSocket);
  const error = vi.fn();
  const bridge = new WsAssistantBridge(vi.fn(), error);
  for (const driverId of ['', 'x\u0000y']) {
    bridge.connectService({ ...fakeService, driverId }, () => ts, () => initialDriverState);
  }
  expect(TestSocket.instances).toHaveLength(0);
  expect(error).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(error.mock.calls)).not.toContain(fakeService.token);
});

it('recovers shift, current settings, feed and active notification, without replaying commands', () => {
  const economics = { commissionRate: 0, costPerKm: 0, targetHourlyIncome: 700, additionalCosts: 0 };
  let current = ts;
  const connection = connectedBridge({ currentTs: () => current, economics });
  const { socket, bridge, api, status } = connection;
  recordRecoverySnapshots(connection);
  const settings = { filters: { min_price: 0, max_pickup_m: 1000, excluded_zones: [4] }, passenger_in_car: true };
  socket.reply({ type: 'state_sync', ts, payload: settings });
  const command = { type: 'driver_utterance', ts, event_id: 'voice', text: 'бери', real_ts: ts,
    active_notification_order_id: 7, last_announced_order_id: null } as const;
  bridge.onEvent(command, api);
  expect(sentFrames(socket).at(-1).type).toBe('driver_utterance');
  socket.reply(assistantMessage);
  socket.drop();
  bridge.onEvent({ ...command, event_id: 'offline' }, api);
  expect(connection.error).toHaveBeenCalledWith(expect.stringContaining('Команда не отправлена'));

  current = '2026-03-14 18:00:04';
  vi.advanceTimersByTime(1_000);
  const resumed = TestSocket.latest;
  resumed.send.mockImplementation(() => expect(bridge.isConnected()).toBe(false));
  resumed.open();
  expect(status.mock.calls.slice(-2).map(([value]) => value)).toEqual(['restoring', 'connected']);
  expect(sentFrames(resumed)).toMatchObject([
    { type: 'shift_start', ts: current, payload: { ...settings, shift_id: 1, driver_id: 1, economics } },
    { type: 'feed_update', ts: current, payload: { orders: [{ order_id: 7 }] } },
    { type: 'notification', ts, payload: { order_id: 7, ttl_s: 5 } },
  ]);
  resumed.reply(assistantMessage);
  expect(api.say).toHaveBeenCalledOnce();
  expect(bridge.isConnected()).toBe(true);
});

it('does not restore a notification at its virtual expiry boundary', () => {
  let current = ts;
  const connection = connectedBridge({ currentTs: () => current });
  recordRecoverySnapshots(connection);
  connection.socket.drop();
  current = '2026-03-14 18:00:05';
  vi.advanceTimersByTime(1_000);
  TestSocket.latest.open();
  expect(sentFrames(TestSocket.latest).map(frame => frame.type)).toEqual(['shift_start', 'feed_update']);
});

it('aborts the current restore at the failed frame and retries from shift_start', () => {
  const connection = connectedBridge();
  recordRecoverySnapshots(connection);
  connection.socket.drop();
  vi.advanceTimersByTime(1_000);
  const failed = TestSocket.latest;
  failed.send.mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw new Error('write failed'); });
  failed.open();
  expect(sentFrames(failed).map(frame => frame.type)).toEqual(['shift_start', 'feed_update']);
  expect(connection.bridge.isConnected()).toBe(false);
  expect(connection.status.mock.lastCall?.[0]).toBe('reconnecting');
  expect(failed.close).toHaveBeenCalledOnce();

  vi.advanceTimersByTime(2_000);
  const resumed = TestSocket.latest;
  resumed.open();
  expect(sentFrames(resumed).map(frame => frame.type)).toEqual(['shift_start', 'feed_update', 'notification']);
  expect(connection.bridge.isConnected()).toBe(true);
});

it.each(['end', 'reset', 'replace'] as const)('uses only the current generation if the shift changes during retry (%s)', (action) => {
  const connection = connectedBridge();
  const { api, bridge, socket } = connection;
  recordRecoverySnapshots(connection);
  socket.drop();
  if (action === 'end') bridge.onEvent({ type: 'shift_end', event_id: 'end', ts }, api);
  if (action === 'reset') bridge.reset();
  if (action === 'replace') {
    bridge.reset();
    bridge.onEvent({ ...initialDriverState, type: 'shift_start', ts, event_id: 'local',
      shift_id: 2, driver_id: 3, driver_zone: null }, api);
  }
  vi.advanceTimersByTime(1_000);
  const resumed = TestSocket.latest;
  resumed.open();
  if (action === 'replace') {
    expect(sentFrames(resumed)).toMatchObject([{ type: 'shift_start', payload: { shift_id: 2, driver_id: 3 } }]);
  } else {
    expect(resumed.send).not.toHaveBeenCalled();
  }
  expect(bridge.isConnected()).toBe(true);
});


it('strips shiftGeneration prefix from reply_to_event_id for proactive notification replies', () => {
  const marks: { name: string; detail?: unknown }[] = [];
  vi.spyOn(performance, 'mark').mockImplementation((name, options) => {
    marks.push({ name: String(name), detail: options?.detail });
    return undefined as unknown as PerformanceMark;
  });
  const { bridge, socket, api } = connectedBridge();
  const start = { type: 'shift_start' as const, event_id: 'shift_1', ts: '2026-03-14 18:00:00', shift_id: 1, driver_id: 701,
    driver_zone: null, filters: { min_price: null, max_pickup_m: null, excluded_zones: [] }, passenger_in_car: false };
  bridge.onEvent(start, api);
  bridge.onEvent({ type: 'notification', event_id: 'notif_42', ts: '2026-03-14 18:00:05', order_id: 101,
    driver_zone: null, pickup_m: 300, price: 450, wave: null, ttl_s: 6, order: null }, api);
  const sent = sentFrames(socket).at(-1)!;
  expect(sent.event_id).toBe('2:notif_42');

  const reply = (reply_to_event_id: string, text: string, speak: boolean) => socket.reply({
    type: 'assistant_message', reply_to_event_id, ts: '2026-03-14 18:00:05',
    payload: { action: 'recommend', order_id: 101, bid: 450, text, speak, has_audio: false, audio_mime: null },
  });
  reply('1:notif_42', 'Чужая смена', true);
  expect(api.say).not.toHaveBeenCalled();
  reply('2:notif_42', 'Выгодный заказ', true);
  reply('2:notif_42', 'Только текст', false);
  expect(api.say).toHaveBeenNthCalledWith(1, expect.objectContaining({
    action: 'recommend', order_id: 101, speak: true, replyToEventId: 'notif_42',
  }));
  expect(api.say).toHaveBeenNthCalledWith(2, expect.objectContaining({
    speak: false, replyToEventId: 'notif_42',
  }));

  const detail = (name: string) => marks.filter(mark => mark.name === name).map(mark => mark.detail);
  expect(detail('buddee.voice.ws-notification-sent').at(-1)).toEqual({ generation: 2 });
  expect(detail('buddee.voice.ws-assistant-message')).toEqual([
    { hasReplyTo: true, correlated: false, isNotificationReply: false, speak: true, reason: 'generation-mismatch' },
    { hasReplyTo: true, correlated: true, isNotificationReply: true, speak: true },
    { hasReplyTo: true, correlated: true, isNotificationReply: true, speak: false },
  ]);
  expect(JSON.stringify(detail('buddee.voice.ws-assistant-message'))).not.toMatch(/notif_|order_id|Выгодный|Чужая/);
});
