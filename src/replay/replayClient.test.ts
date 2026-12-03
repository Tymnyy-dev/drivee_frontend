import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canStartReplay, initialReplaySnapshot, ReplayClient } from './replayClient';
import { decodeReplayFrame, defaultWatchUrl, watchProtocol } from './replayProtocol';
import { getReplayMode } from './useServerReplay';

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
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
  const socket = () => MockSocket.instances.at(-1)!;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockSocket);
    fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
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
    expect(fetchMock).not.toHaveBeenCalled();
    socket().message(broadcast(null));
    expect(snapshot.state?.prepared).toEqual(prepared);
    expect(canStartReplay(snapshot)).toBe(true);
  });

  it('reconnects if the expected subprotocol was not negotiated', () => {
    socket().open('');
    expect(socket().send).not.toHaveBeenCalled();
    expect(snapshot.connection).toBe('reconnecting');
  });

  it('sends one POST and preserves events that precede the HTTP 202 response', async () => {
    socket().open();
    socket().message(broadcast(null));
    let respond!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise(resolve => { respond = resolve; }));
    const start = client.start();
    await client.start();
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/replay', expect.objectContaining({
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      credentials: 'omit', body: '{"selectionId":"selection"}',
    }));
    socket().message(broadcast('watcher-id'));
    socket().message(event('watcher-id', 1));
    respond(new Response('{"id":"different-http-id"}', { status: 202 }));
    await start;
    expect(snapshot).toMatchObject({ state: { runId: 'watcher-id' }, sequence: 1, starting: false, error: null });
    expect(canStartReplay(snapshot)).toBe(false);
  });

  it('waits for the watcher after 202, including when the socket closes during POST', async () => {
    socket().open();
    socket().message(broadcast(null));
    let respond!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise(resolve => { respond = resolve; }));
    const start = client.start();
    socket().close();
    respond(new Response(null, { status: 202 }));
    await start;
    expect(snapshot.starting).toBe(true);
    const restored = reconnect();
    restored.message(broadcast('run'));
    expect(snapshot).toMatchObject({ connection: 'connected', starting: false, state: { runId: 'run' } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([409, 'network'] as const)('refreshes server state after %s and never retries the POST', async failure => {
    socket().open();
    socket().message(broadcast(null));
    if (failure === 'network') fetchMock.mockRejectedValue(new TypeError('Network error'));
    else fetchMock.mockResolvedValue(new Response(null, { status: failure }));
    await client.start();
    expect(snapshot.error).toContain(failure === 409 ? 'Выбор смены изменился' : 'Не удалось подтвердить запуск');
    expect(canStartReplay(snapshot)).toBe(false);
    await client.start();
    const restored = reconnect();
    expect(canStartReplay(snapshot)).toBe(false);
    restored.message(broadcast(null, false));
    expect(snapshot.state?.prepared).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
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

  it('replaces full snapshots and retains the final feed across reconnect and shift_end', () => {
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
    restored.message({ ...broadcast('a'), status: 'done' });
    restored.message(event('a', 4, 'shift_end'));
    expect(snapshot.feed?.orders).toHaveLength(3);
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
