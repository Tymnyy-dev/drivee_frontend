import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canStartReplay, initialReplaySnapshot, ReplayClient } from './replayClient';
import { decodeReplayFrame, defaultWatchUrl, watchProtocol } from './replayProtocol';
import { getReplayMode } from './useServerReplay';
import { sendReplayCommand, type ReplayCommandResult } from './replayCommand';
import { setReplayToken } from './replayToken';

vi.mock('./replayCommand', async importOriginal => ({
  ...await importOriginal<typeof import('./replayCommand')>(), sendReplayCommand: vi.fn(),
}));
const commandMock = vi.mocked(sendReplayCommand);
const validToken = 'a'.repeat(32);

class MockSocket {
  static OPEN = 1;
  static instances: MockSocket[] = [];
  readyState = 0;
  protocol = '';
  onopen?: () => void;
  onclose?: () => void;
  onerror?: () => void;
  onmessage?: (event: { data: string }) => void;
  send = vi.fn();

  constructor(readonly url: string, readonly requestedProtocol: string) {
    MockSocket.instances.push(this);
  }

  open(protocol = this.requestedProtocol) {
    this.readyState = MockSocket.OPEN;
    this.protocol = protocol;
    this.onopen?.();
  }

  message(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }

  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}

const prepared = { id: 'selection', driverId: '10', shiftId: '20', start: '2026-01-02T10:00:00' };
const sourceTime = '2026-01-02T10:00:00.123456';

function broadcast(runId: string | null, selection = true) {
  return {
    type: 'broadcast_state', runId, status: runId ? 'running' : 'waiting',
    ...(runId ? { driverId: '10', shiftId: '20' } : {}),
    prepared: selection ? prepared : null,
  };
}

function event(runId: string, sequence: number, type = 'shift_start', data: object = {}) {
  return {
    type: 'replay_event', runId, sequence,
    event: { type, data, row_id: '01', driver_id: '10', shift_id: '20', source_ts: sourceTime },
  };
}

describe('shared replay client', () => {
  let client: ReplayClient;
  let snapshot = initialReplaySnapshot;
  const socket = () => MockSocket.instances.at(-1)!;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockSocket);
    commandMock.mockReset();
    setReplayToken(validToken);
    MockSocket.instances = [];
    snapshot = initialReplaySnapshot;
    client = new ReplayClient(defaultWatchUrl, next => { snapshot = next; });
    client.connect();
  });

  afterEach(() => {
    client.disconnect();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function reconnect() {
    vi.advanceTimersToNextTimer();
    socket().open();
    return socket();
  }

  it('uses the anonymous watcher protocol and waits for fresh state and a selection', async () => {
    expect(socket()).toMatchObject({ url: defaultWatchUrl, requestedProtocol: watchProtocol });
    await client.start();
    socket().open();
    expect(socket().send).toHaveBeenCalledExactlyOnceWith('{"type":"watch_replay","runId":null,"after":0}');
    await client.start();
    socket().message(broadcast(null, false));
    await client.start();
    expect(commandMock).not.toHaveBeenCalled();
    socket().message(broadcast(null));
    expect(snapshot.state?.prepared).toEqual(prepared);
    expect(canStartReplay(snapshot)).toBe(true);
  });

  it('reconnects if the expected subprotocol was not negotiated', () => {
    socket().open('');
    expect(socket().send).not.toHaveBeenCalled();
    expect(snapshot.connection).toBe('reconnecting');
  });

  it('sends one replay_shift_start and preserves events that precede the reply', async () => {
    socket().open();
    socket().message(broadcast(null));
    let respond!: (result: ReplayCommandResult) => void;
    commandMock.mockImplementation(() => new Promise(resolve => { respond = resolve; }));
    const start = client.start();
    await client.start();
    expect(commandMock).toHaveBeenCalledExactlyOnceWith(defaultWatchUrl, validToken, 'replay_shift_start', '10',
      { selection_id: 'selection' }, expect.any(AbortSignal));
    socket().message(broadcast('watcher-id'));
    socket().message(event('watcher-id', 1));
    respond({ ok: true });
    await start;
    expect(snapshot).toMatchObject({ state: { runId: 'watcher-id' }, sequence: 1, starting: false, error: null });
    expect(canStartReplay(snapshot)).toBe(false);
  });

  it('waits for the watcher after ok, including when the socket closes during the command', async () => {
    socket().open();
    socket().message(broadcast(null));
    let respond!: (result: ReplayCommandResult) => void;
    commandMock.mockImplementation(() => new Promise(resolve => { respond = resolve; }));
    const start = client.start();
    socket().close();
    respond({ ok: true });
    await start;
    expect(snapshot.starting).toBe(true);
    const restored = reconnect();
    restored.message(broadcast('run'));
    expect(snapshot).toMatchObject({ connection: 'connected', starting: false, state: { runId: 'run' } });
    expect(commandMock).toHaveBeenCalledTimes(1);
  });

  it('does not send a command without a service token', async () => {
    setReplayToken('');
    socket().open();
    socket().message(broadcast(null));
    await client.start();
    expect(commandMock).not.toHaveBeenCalled();
    expect(snapshot).toMatchObject({ starting: false, error: expect.stringContaining('токен') });
  });

  it.each(['busy', 'unavailable'] as const)('refreshes server state after %s and never retries the command', async reason => {
    socket().open();
    socket().message(broadcast(null));
    commandMock.mockResolvedValue({ ok: false, reason });
    await client.start();
    expect(snapshot.error).toContain(reason === 'busy' ? 'Выбор смены изменился' : 'Запуск не подтверждён');
    expect(canStartReplay(snapshot)).toBe(false);
    await client.start();
    const restored = reconnect();
    expect(canStartReplay(snapshot)).toBe(false);
    restored.message(broadcast(null, false));
    expect(snapshot.state?.prepared).toBeNull();
    expect(commandMock).toHaveBeenCalledTimes(1);
  });

  it('closes a running shift with replay_shift_end for the running driver', async () => {
    socket().open();
    socket().message(broadcast('run'));
    commandMock.mockResolvedValue({ ok: true });
    await client.end();
    expect(commandMock).toHaveBeenCalledExactlyOnceWith(defaultWatchUrl, validToken, 'replay_shift_end', '10', {});
    expect(snapshot).toMatchObject({ starting: false, error: null });
  });

  it('answers a feed order for the running driver and maps refusals', async () => {
    socket().open();
    socket().message(broadcast('run'));
    commandMock.mockResolvedValueOnce({ ok: true });
    expect(await client.answer('order-1', 'accept', 450)).toBeNull();
    expect(commandMock).toHaveBeenLastCalledWith(defaultWatchUrl, validToken, 'buddee_accept', '10',
      { order_id: 'order-1', price: 450 });
    commandMock.mockResolvedValueOnce({ ok: true });
    await client.answer('order-1', 'decline');
    expect(commandMock).toHaveBeenLastCalledWith(defaultWatchUrl, validToken, 'buddee_hide', '10', { order_id: 'order-1' });
    commandMock.mockResolvedValueOnce({ ok: false, reason: 'rejected', status: 'already_decided' });
    expect(await client.answer('order-1', 'decline')).toContain('уже есть ответ');
  });

  it('does not answer when the shift is not running or there is no token', async () => {
    socket().open();
    socket().message(broadcast(null));
    expect(await client.answer('order-1', 'accept')).toContain('Смена не идёт');
    socket().message(broadcast('run'));
    setReplayToken('');
    expect(await client.answer('order-1', 'accept')).toContain('токен');
    expect(commandMock).not.toHaveBeenCalled();
  });

  it('resumes the last contiguous sequence, ignores duplicates and discards retired socket callbacks', () => {
    const old = socket();
    old.open();
    old.message(broadcast('a'));
    old.message(event('a', 1));
    old.message(event('a', 1));
    expect(snapshot.sequence).toBe(1);
    old.message(event('a', 3));
    expect(snapshot).toMatchObject({ connection: 'reconnecting', sequence: 1 });
    const restored = reconnect();
    expect(restored.send).toHaveBeenCalledWith('{"type":"watch_replay","runId":"a","after":1}');
    restored.message(broadcast('a'));
    old.message(broadcast('obsolete'));
    restored.message(event('a', 2));
    restored.message(event('a', 3));
    expect(snapshot).toMatchObject({ state: { runId: 'a' }, sequence: 3 });
    restored.message(broadcast('b'));
    expect(snapshot.sequence).toBe(0);
    restored.message(event('b', 1));
    restored.message(event('a', 4));
    expect(snapshot).toMatchObject({ state: { runId: 'b' }, connection: 'reconnecting', sequence: 1 });
  });

  it('accepts historical events after terminal state without changing the status', () => {
    socket().open();
    socket().message({ ...broadcast('a'), status: 'done' });
    socket().message(event('a', 1));
    expect(snapshot).toMatchObject({ state: { status: 'done' }, sequence: 1 });
  });

  it('replaces full snapshots, keeps the feed across reconnect and clears it at shift_end', () => {
    const orders = Array.from({ length: 6 }, (_, index) => ({
      id: ['9007199254740992', '9007199254740993', '0003', '4', '5', '6'][index],
      offeredPrice: 0, createdAt: sourceTime,
      ...(index === 0 ? {
        passenger_price: null, from_zone: '01', to_zone: 2, pickup_m: 0,
        trip_distance_m: 3800, trip_duration_s: 480, recommended_price: 500,
      } : {}),
    }));
    function feed(sequence: number, cards: typeof orders, runId = 'a') {
      return event(runId, sequence, 'feed_snapshot', {
        row_id: '01', driver_id: '10', shift_id: '20', source_ts: sourceTime,
        order_ids: cards.map(card => card.id), pickup_m: null, driver_zone: '01', radius_m: 2500, orders: cards,
      });
    }
    socket().open();
    socket().message(broadcast('a'));
    socket().message(event('a', 1));
    socket().message(feed(2, orders));
    expect(snapshot.feed?.orders.map(order => order.order_id)).toEqual(orders.map(card => card.id));
    expect(snapshot.feed).toMatchObject({ sourceTs: sourceTime, driverZone: '01', radiusM: 2500 });
    expect(snapshot.feed?.orders[0]).toMatchObject({
      passenger_price: null, created_ts: null, from_zone: '01', to_zone: 2, pickup_m: 0,
      trip_distance_m: 3800, trip_duration_s: 480, recommended_price: 500,
    });
    expect(snapshot.feed?.orders[1]).toMatchObject({
      passenger_price: null, pickup_m: null, trip_distance_m: null, trip_duration_s: null,
      from_zone: null, to_zone: null, recommended_price: null, created_ts: null,
    });
    socket().message(feed(3, orders.slice(3)));
    expect(snapshot.feed?.orders.map(order => order.order_id)).toEqual(['4', '5', '6']);
    socket().message(feed(2, orders));
    expect(snapshot.feed?.orders).toHaveLength(3);
    socket().close();
    const restored = reconnect();
    expect(restored.send).toHaveBeenCalledWith('{"type":"watch_replay","runId":"a","after":3}');
    restored.message({ ...broadcast('a'), status: 'running' });
    expect(snapshot.feed?.orders).toHaveLength(3);
    restored.message(event('a', 4, 'shift_end'));
    expect(snapshot.feed).toBeNull();
    restored.message({ ...broadcast('a'), status: 'done' });
    expect(snapshot.state?.status).toBe('done');
    restored.message(broadcast('b'));
    expect(snapshot.feed).toBeNull();
    restored.message(feed(1, [], 'b'));
    expect(snapshot.feed?.orders).toEqual([]);
  });
});

describe('replay boundary', () => {
  it.each([
    ['shift_start', {}],
    ['shift_end', {}],
    ['feed_snapshot', {
      orders: [{ id: '42' }], row_id: '01', driver_id: '10', shift_id: '20',
      source_ts: sourceTime, driver_zone: null, radius_m: null, order_ids: ['42', null], pickup_m: null,
    }],
    ['notification', { order_id: '42', wave: 1, driver_zone: 0, price: null, pickup_m: 10 }],
    ['notification_reaction', { order_id: '42', wave: 1, status: 'acceptFailed' }],
    ['bid', { order_id: '42', source: null, bid_price: 500, pickup_m: 10, pickup_s: null }],
    ['driver_selected', { order_id: '42' }],
    ['trip_completed', { order_id: '42' }],
    ['trip_cancelled', { order_id: '42' }],
  ])('decodes %s without changing the payload', (kind, data) => {
    const frame = event('a', 1, kind, data);
    expect(decodeReplayFrame(JSON.stringify(frame))).toEqual(frame);
  });

  it('rejects invalid frames, IDs, sequences and payloads', () => {
    expect(decodeReplayFrame('{')).toBeNull();
    expect(decodeReplayFrame(JSON.stringify({ ...broadcast(null), prepared: { id: 'x' } }))).toBeNull();
    expect(decodeReplayFrame(JSON.stringify(event('a', 0)))).toBeNull();
    expect(decodeReplayFrame(JSON.stringify(event('a', 1, 'bid', { order_id: 42 })))).toBeNull();
    expect(decodeReplayFrame(JSON.stringify(event('a', 1, 'feed_snapshot', [])))).toBeNull();
  });

  it('keeps the explicit CSV mode separate from the server default', () => {
    expect(getReplayMode('?replay=csv')).toBe('csv');
    expect(getReplayMode('')).toBe('server');
  });
});
