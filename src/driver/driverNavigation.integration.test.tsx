// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadSampleShiftDataset, parseCsvBundle } from '../core/csvLoader';
import { downloadLogCsv, serializeLogCsv } from '../core/logger';
import { buildTimeline } from '../core/timeline';
import { formatRealTs, formatVirtualTs } from '../core/time';
import { SimulatorProvider, useSimulator } from '../simulation/SimulatorProvider';
import type { VoiceInputCallbacks } from '../voice/voiceInput';
import type { VoskVoiceState } from '../voice/voskVoiceInput';
import { DriverApp } from './DriverApp';
import shifts from '../../public/sample-shift/shifts.csv?raw';
import orders from '../../public/sample-shift/orders.csv?raw';
import feed_snapshots from '../../public/sample-shift/feed_snapshots.csv?raw';
import smart_notifications from '../../public/sample-shift/smart_notifications.csv?raw';
import finalFeed from '../core/__tests__/fixtures/final_shift/feed_snapshots.csv?raw';
import finalNotifications from '../core/__tests__/fixtures/final_shift/smart_notifications.csv?raw';
import finalOrders from '../core/__tests__/fixtures/final_shift/orders.csv?raw';
import finalZones from '../core/__tests__/fixtures/final_shift/zone_distances.csv?raw';

vi.mock('../core/csvLoader', async importOriginal => ({
  ...await importOriginal<typeof import('../core/csvLoader')>(), loadSampleShiftDataset: vi.fn(),
}));
vi.mock('../core/logger', async importOriginal => ({
  ...await importOriginal<typeof import('../core/logger')>(), downloadLogCsv: vi.fn(),
}));

let lateFinal: VoiceInputCallbacks['onFinalText'];
let setVoskState: (state: VoskVoiceState) => void;
let captureCallbacks: VoiceInputCallbacks;
const cancelCapture = vi.fn();
vi.mock('../voice/voskVoiceInput', () => ({
  VoskVoiceInput: class {
    state: VoskVoiceState = 'idle';
    constructor(private callbacks: VoiceInputCallbacks & { onStatus: (status: VoskVoiceState) => void }) {
      lateFinal = callbacks.onFinalText;
      captureCallbacks = callbacks;
      setVoskState = state => this.callbacks.onStatus(this.state = state);
    }
    async prepare() { this.callbacks.onStatus(this.state = 'ready'); }
    async start() { this.callbacks.onStatus(this.state = 'listening'); }
    stop() { this.callbacks.onStatus(this.state = 'processing'); }
    cancel() {
      cancelCapture();
      this.callbacks.onStatus(this.state = 'ready');
    }
    dispose() {}
  },
}));

let outputPlayback: ((playing: boolean) => void) | undefined;
let finishOutput: (() => void) | undefined;
const speak = vi.fn((_text: string, options: { onPlaybackChange?: (playing: boolean) => void;
  onOutputStart?: (at: number) => void; onOutputComplete?: () => void }) => {
  outputPlayback = options.onPlaybackChange;
  return new Promise<void>(resolve => { finishOutput = resolve; });
});

vi.mock('../voice/piperSpeechOutput.js', () => ({
  piperSpeechRates: [1],
  PiperSpeechOutput: class {
    async unlock() {}
    async prepare() {}
    speak = speak;
    cancel() { outputPlayback?.(false); finishOutput?.(); }
    dispose() {}
  },
}));

vi.mock('../voice/browserOpusEncoder', () => ({
  createBrowserOpusEncoder: async (output: (packet: Uint8Array) => void) => ({
    sampleRate: 48000, encode: vi.fn(), close: vi.fn(),
    flush: async () => output(Uint8Array.of(0xf8, 0xff, 0xfe)),
  }),
}));

vi.mock('../voice/opusMicrophone', () => ({
  prepareOpusMicrophone: async () => ({ start: vi.fn(), flush: vi.fn(), close: vi.fn() }),
}));

class MockSocket {
  static OPEN = 1;
  static instance: MockSocket;
  readyState = 0;
  bufferedAmount = 0;
  protocol = '';
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (message: { data: string }) => void;
  send = vi.fn<(data: string | ArrayBuffer) => void>();
  constructor(_url: string, private protocols: string | string[]) { MockSocket.instance = this; }
  open(protocol?: string) {
    this.readyState = MockSocket.OPEN;
    this.protocol = protocol ?? (typeof this.protocols === 'string' ? this.protocols : this.protocols[0]);
    this.onopen?.();
  }
  receive(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
  messages() {
    return this.send.mock.calls.flatMap(([frame]) => typeof frame === 'string' ? [JSON.parse(frame)] : []);
  }
  close() { this.readyState = 3; }
}

const ts = '2026-03-14 18:00:00';
const fixture = parseCsvBundle({
  shifts: `shift_id,driver_id,shift_start\n1,10,${ts}`,
  feed_snapshots: [
    'shift_id,driver_id,ts,driver_zone,radius_m,order_ids,pickup_m',
    `1,10,${ts},5,2000,101,400`,
    '1,10,2026-03-14 18:00:10,5,2000,,',
    '1,10,2026-03-14 18:00:12,5,2000,101,400',
  ].join('\n'),
  smart_notifications: 'shift_id,driver_id,order_id,sent_ts,driver_zone,price,pickup_m,wave\n1,10,101,2026-03-14 18:00:02,5,450,400,1',
  orders: `order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price,recommended_price\n101,${ts},5,7,3000,420,450,440`,
});

let root: Root;
let container: HTMLDivElement;
let sim: ReturnType<typeof useSimulator>;

function ObserveSimulator() {
  sim = useSimulator();
  return null;
}

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('WebSocket', MockSocket);
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected fetch'); }));
  vi.mocked(loadSampleShiftDataset).mockResolvedValue(fixture);
  cancelCapture.mockClear();
  lateFinal = undefined;
  outputPlayback = undefined;
  finishOutput = undefined;
  speak.mockClear();
  vi.mocked(downloadLogCsv).mockClear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function mount(serverReplay = false) {
  act(() => root.render(<SimulatorProvider>
    <ObserveSimulator />
    <DriverApp serverReplay={serverReplay} panelOpen={false} onTogglePanel={vi.fn()} />
  </SimulatorProvider>));
}

const semifinalFixture = parseCsvBundle({
  feed_snapshots: finalFeed.replace('105;106,640;1420', '105;106;101,640;1420;850'),
  smart_notifications: finalNotifications.trimEnd().split(/\r?\n/)
    .concat('99001,701,101,2026-03-14 18:00:54,15,220,850,2').join('\n'),
  orders: finalOrders,
  zone_distances: finalZones,
});

async function withSemifinal(run: () => Promise<void>, query = '') {
  const previousUrl = window.location.href;
  window.history.replaceState(null, '', `?replay=csv&semifinal=1${query}`);
  vi.mocked(loadSampleShiftDataset).mockResolvedValueOnce(semifinalFixture);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] });
  try {
    mount();
    await run();
  } finally {
    vi.useRealTimers();
    window.history.replaceState(null, '', previousUrl);
  }
}

it('SF.2b locks controls, uses explicit bounds, and restarts only on request from the beginning', async () => {
  await withSemifinal(async () => {
    await startCsv();
    const start = sim.timeline!.startMs;
    expect(sim.currentMs).toBe(start);
    expect(sim.feedOrders).toEqual([]);
    expect(sim.driverZone).toBeNull();
    act(() => { sim.pause(); sim.setSpeed(10); sim.seekTo(sim.timeline!.endMs); });
    expect(sim.isPlaying).toBe(true);
    expect(sim.speed).toBe(1);
    expect(sim.currentMs).toBe(start);
    act(() => vi.advanceTimersByTime(4_000));
    expect(sim.currentMs).toBe(start + 4_000);
    expect(sim.feedOrders.map(order => order.order_id)).toEqual([101, 102]);
    act(() => sim.play());
    expect(sim.currentMs).toBe(start + 4_000);
    act(() => sim.stopSemifinal());
    act(() => vi.advanceTimersByTime(20_000));
    expect(sim.endedEarly).toBe(true);
    expect(sim.currentMs).toBe(start + 4_000);
    act(() => sim.play());
    expect(sim.runId).toBe(2);
    expect(sim.currentMs).toBe(start);
    expect(sim.simulationEvents.map(event => event.type)).toEqual(['shift_start']);
    act(() => vi.advanceTimersByTime(70_000));
    expect(sim.isPlaying).toBe(false);
    expect(sim.currentMs).toBe(start + 70_000);
  }, '&windowStart=2026-03-14%2018%3A00%3A00&windowEnd=2026-03-14%2018%3A01%3A10');
});

it('SF.2b preserves the same fixture trace with decisions, persistent filters and a returning order', async () => {
  await withSemifinal(async () => {
    await startCsv();
    const trace = () => sim.simulationEvents.filter(event =>
      event.type === 'feed_update' || event.type === 'notification' || event.type === 'notification_expired');
    act(() => vi.advanceTimersByTime(60_000));
    const baseline = trace();
    expect(sim.currentMs - sim.timeline!.startMs).toBe(60_000);
    expect(sim.shiftPhase).toBe('ended');

    act(() => sim.play());
    expect(sim.simulationEvents.filter(event => event.type === 'notification')).toEqual([]);
    act(() => {
      sim.sendDriverText('пропусти', undefined, 101);
      sim.sendDriverText('бери', undefined, 102);
      sim.updateFilters({ min_price: 500 });
    });
    expect(sim.decisionsByOrder[101]?.decision).toBe('skip');
    expect(sim.decisionsByOrder[102]?.decision).toBe('accept');
    expect(sim.feedOrders.map(order => order.order_id)).toEqual([101, 102]);
    openFeed();
    expect(Array.from(feed()!.querySelectorAll('button[aria-label^="Заказ #"]'), node => node.getAttribute('aria-label')))
      .toEqual(['Заказ #101', 'Заказ #102']);
    act(() => vi.advanceTimersByTime(14_000));
    const presentation = sim.activeNotification;
    expect(presentation?.order_id).toBe(103);
    act(() => sim.sendDriverText('ставь 600', undefined, 103));
    expect(sim.decisionsByOrder[103]).toMatchObject({ decision: 'bid', bid: 600 });
    act(() => sim.dismissNotification());
    expect(sim.activeNotification).toBe(presentation);
    act(() => vi.advanceTimersByTime(22_000));
    expect(sim.activeNotification).toBeNull();
    expect(sim.feedOrders).toEqual([]);
    act(() => vi.advanceTimersByTime(14_000));
    expect(sim.feedOrders.map(order => order.order_id)).toEqual([105, 106, 101]);
    expect(sim.feedOrders[1]).toMatchObject({ order_id: 106, created_ts: null, passenger_price: null });
    expect(sim.activeNotification?.order_id).toBe(101);
    expect(sim.filters.min_price).toBe(500);
    act(() => vi.advanceTimersByTime(10_000));
    const withoutGeneratedId = (entries: ReturnType<typeof trace>) => entries.map(({ event_id: _, ...event }) => event);
    expect(withoutGeneratedId(trace())).toEqual(withoutGeneratedId(baseline));
    act(() => sim.play());
    expect(sim.decisionsByOrder).toEqual({});
    expect(sim.activeNotification).toBeNull();
    expect(sim.filters.min_price).toBeNull();
    expect(sim.transcript.filter(entry => entry.speaker === 'driver')).toEqual([]);
  });
});

it.each(['driver', 'service'] as const)('preserves contest events and clocks through disconnect with %s auth', async auth => {
  await withSemifinal(async () => {
    await startCsv(auth === 'service' ? 'service' : true);
    const socket = MockSocket.instance;
    const start = sim.currentMs;
    const routing = auth === 'service' ? { driver_id: '701' } : {};
    expect(socket.messages()[0]).toMatchObject({ type: 'shift_start', payload: { driver_id: 701 }, ...routing });
    act(() => sim.sendDriverText('пропусти', undefined, 101));
    const request = socket.messages().find(frame => frame.type === 'driver_utterance');
    act(() => vi.advanceTimersByTime(11_200));
    expect(sim.currentMs).toBe(start + 11_200);
    expect(socket.messages().filter(frame => frame.type === 'feed_update')).toHaveLength(2);
    act(() => socket.receive({ type: 'state_sync', ts: request.ts, reply_to_event_id: request.event_id, ...routing,
      payload: { driver_decision: { order_id: 101, decision: 'skip', bid: null } },
    }));
    expect(sim.decisionsByOrder[101]?.decision).toBe('skip');
    act(() => vi.advanceTimersByTime(39_200));
    const feeds = socket.messages().filter(frame => frame.type === 'feed_update');
    expect(feeds.at(-1).driver_id).toBe(routing.driver_id);
    expect(feeds.at(-1).payload.orders.map((order: { order_id: number }) => order.order_id)).toEqual([105, 106, 101]);
    expect(socket.messages().filter(frame => frame.type === 'notification').map(frame => frame.payload.order_id)).toEqual([103, 101]);
    act(() => sim.disconnectWs());
    act(() => vi.advanceTimersByTime(8_000));
    expect(sim.currentMs).toBe(start + 58_400);
    expect(sim.activeNotification?.order_id).toBe(106);
    expect(sim.isPlaying).toBe(true);
  });
});

it('keeps the service credential in memory, releases it on mode change and invalidates a changed CSV-derived actor', async () => {
  const token = 'test-service_' + 's'.repeat(24);
  const storage = vi.spyOn(Storage.prototype, 'setItem');
  const originalUrl = window.location.href;
  try {
    mount();
    act(() => sim.setAssistantMode('ws'));
    act(() => sim.setWsAuthMode('service'));
    act(() => sim.editWsCredentials('token', token));
    expect(sim.wsConfigured).toBe(false);
    await act(() => sim.loadSampleShift());
    expect(sim.wsConfigured).toBe(true);
    act(() => sim.connectWs());
    const first = MockSocket.instance;
    act(() => first.open());
    act(() => sim.play());
    expect(first.messages()[0]).toMatchObject({ driver_id: '10', payload: { driver_id: 10 } });
    const changed = { ...fixture, selectedShift: { ...fixture.selectedShift, driver_id: 22 } };
    vi.mocked(loadSampleShiftDataset).mockResolvedValueOnce(changed);
    await act(() => sim.loadSampleShift());
    expect(first.readyState).toBe(3);
    expect(sim.wsStatus).toBe('disconnected');
    act(() => sim.connectWs());
    const second = MockSocket.instance;
    act(() => second.open());
    act(() => sim.play());
    expect(second.messages()[0]).toMatchObject({ driver_id: '22', payload: { driver_id: 22 } });
    expect(JSON.stringify(storage.mock.calls)).not.toContain(token);
    expect(JSON.stringify([...first.messages(), ...second.messages()])).not.toContain(token);
    expect(window.location.href).toBe(originalUrl);
    act(() => sim.setWsAuthMode('driver'));
    expect(sim.wsCredentials.token).toBe('');
    expect(sim.wsConfigured).toBe(false);
  } finally {
    storage.mockRestore();
  }
});

it('SF.2b rejects incomplete or contradictory explicit window metadata', async () => {
  await withSemifinal(async () => {
    await act(() => sim.loadSampleShift());
    expect(sim.timeline).toBeNull();
    expect(sim.loadError).toMatch(/windowStart и windowEnd/);
  }, '&windowStart=2026-03-14%2018%3A00%3A00');
  expect(() => buildTimeline(semifinalFixture, {
    start: '2026-03-14 18:00:10', end: '2026-03-14 18:00:59',
  })).toThrow(/выходят за указанные границы/);
});

it('SF.3a exports final Vosk text at speech end and only audibly started, completed Piper replies', async () => {
  await withSemifinal(async () => {
    await startCsv(true);
    const socket = MockSocket.instance;
    const response = { type: 'assistant_message', ts: '2026-03-14 18:00:04',
      payload: { action: 'confirm', order_id: null, bid: null, text: 'Вопрос', speak: true, has_audio: false, audio_mime: null } };
    act(() => socket.receive(response));
    expect(sim.transcript.some(row => row.text === 'Вопрос')).toBe(true);
    expect(sim.logEntries).toEqual([]);
    await act(() => sim.prepareVoice());
    act(() => sim.togglePassenger());
    const reply = (text: string) => socket.receive({ ...response, payload: { ...response.payload, text } });
    act(() => reply('Отменена до звука'));
    act(() => { sim.setSoundEnabled(false); sim.setSoundEnabled(true); });
    act(() => reply('Оборвана после начала'));
    const interrupted = speak.mock.lastCall![1];
    act(() => interrupted.onOutputStart?.(performance.now()));
    act(() => { sim.setSoundEnabled(false); sim.setSoundEnabled(true); });
    act(() => reply('Прозвучала полностью'));
    const played = speak.mock.lastCall![1];
    act(() => vi.advanceTimersByTime(160));
    const graphAt = performance.now();
    act(() => {
      played.onOutputStart?.(graphAt);
      played.onOutputStart?.(graphAt + 1);
    });
    expect(sim.logEntries).toEqual([]);
    act(() => {
      played.onOutputComplete?.();
      played.onOutputComplete?.();
    });
    expect(sim.logEntries).toEqual([expect.objectContaining({
      speaker: 'assistant', action: 'info', text: 'Прозвучала полностью',
      ts: formatVirtualTs(sim.timeline!.startMs + 160),
      real_ts: formatRealTs(new Date(performance.timeOrigin + graphAt)),
    })]);
    act(() => sim.setRecognitionMode('vosk'));
    await act(() => sim.toggleMicrophone());
    const endOfSpeech = performance.now();
    act(() => vi.advanceTimersByTime(1_040));
    act(() => lateFinal?.('ставь пятьсот', ts, { speechEnd: endOfSpeech, final: performance.now() }));
    expect(sim.logEntries.at(-1)).toMatchObject({ speaker: 'driver', action: 'command', text: 'ставь пятьсот', bid: 500,
      ts: formatVirtualTs(sim.timeline!.startMs + 160),
      real_ts: formatRealTs(new Date(performance.timeOrigin + endOfSpeech)) });
    act(() => {
      sim.setTeamName('Будди');
    });
    act(() => { sim.exportLogCsv(); sim.exportExcelLog(); });
    expect(downloadLogCsv).toHaveBeenCalledWith(sim.logEntries, undefined, 'Будди_log.csv');
    expect(downloadLogCsv).toHaveBeenCalledWith(sim.logEntries, undefined, 'Будди_log_excel.csv', true);
  });
});

it('SF.3a.1 probes Piper without a shift and keeps the control phrase out of a contest run', async () => {
  await withSemifinal(async () => {
    let check!: Promise<void>;
    act(() => { check = sim.runSoundCheck(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const options = speak.mock.lastCall![1];
    expect(speak.mock.lastCall![0]).toBe('Проверка звука Buddee.');
    await act(async () => {
      options.onOutputStart?.(performance.now());
      options.onOutputComplete?.();
      finishOutput?.();
      await check;
    });
    expect(sim.soundCheck.message).toContain('Цифровой сигнал зарегистрирован');
    expect(sim.logEntries).toEqual([]);
    expect(sim.transcript).toEqual([]);
    await startCsv();
    const count = speak.mock.calls.length;
    await act(() => sim.runSoundCheck());
    expect(speak).toHaveBeenCalledTimes(count);
    expect(sim.logEntries.some(entry => entry.text === 'Проверка звука Buddee.')).toBe(false);
  });
});

it('SF.3a.1 defers valid WebSocket replies during capture and plays sequential replies without cancellation', async () => {
  mount();
  await startCsv(true);
  await act(() => sim.prepareVoice());
  act(() => { sim.togglePassenger(); sim.setRecognitionMode('vosk'); });
  await act(() => sim.toggleMicrophone());
  const client = MockSocket.instance;
  const feedEventId = client.messages().find(message => message.type === 'feed_update').event_id;
  const reply = (text: string, speakReply = true) => client.receive({ type: 'assistant_message', ts, reply_to_event_id: feedEventId,
    payload: { action: 'info', order_id: null, bid: null, text, speak: speakReply, has_audio: false, audio_mime: null } });
  act(() => reply('Ждём закрытия записи'));
  expect(speak).not.toHaveBeenCalled();
  await act(async () => { setVoskState('ready'); await Promise.resolve(); });
  expect(speak.mock.lastCall?.[0]).toBe('Ждём закрытия записи');
  act(() => reply('Следующая реплика'));
  expect(speak).toHaveBeenCalledTimes(1);
  await act(async () => { finishOutput?.(); });
  expect(speak.mock.lastCall?.[0]).toBe('Следующая реплика');
  await act(async () => { finishOutput?.(); });
  act(() => reply('Только текст', false));
  expect(sim.ttsProblem).toContain('текстом');
  act(() => { sim.setSoundEnabled(false); reply('Звук выключен'); });
  expect(sim.ttsProblem).toContain('выключен');
  expect(speak).toHaveBeenCalledTimes(2);
});

it.each([false, true])('SF.3a.1b voices a valid proactive notification and preserves the contest log (WS: %s)', async ws => {
  await withSemifinal(async () => {
    await startCsv(ws);
    act(() => sim.togglePassenger());
    await act(async () => { vi.advanceTimersByTime(14_000); });
    const notification = sim.activeNotification!;
    expect(notification.order_id).toBe(103);
    if (ws) {
      const socket = MockSocket.instance;
      const event = socket.messages().find(frame => frame.type === 'notification');
      expect(event.event_id).toMatch(/^\d+:notif_/);
      const response = (text: string, speakReply: boolean) => socket.receive({
        type: 'assistant_message', ts, reply_to_event_id: event.event_id,
        payload: { action: 'recommend', order_id: 103, bid: null, text, speak: speakReply, has_audio: false, audio_mime: null },
      });
      act(() => response('Только текст', false));
      expect(sim.ttsProblem).toContain('текстом');
      act(() => response('Выгодный заказ', true));
      expect(speak.mock.lastCall?.[0]).toBe('Выгодный заказ, 560 рублей, зона 12 — зона 25');
      const count = speak.mock.calls.length;
      act(() => vi.advanceTimersByTime(6_000));
      act(() => response('Просроченный совет', true));
      expect(speak).toHaveBeenCalledTimes(count);
      expect(sim.logEntries).toEqual([]);
    } else {
      // The local queue prioritizes the recorded notification over a pending recommendation.
      expect(speak.mock.lastCall?.[0]).toContain('руб');
      const options = speak.mock.lastCall![1];
      await act(async () => { options.onOutputStart?.(performance.now()); options.onOutputComplete?.(); finishOutput?.(); });
      expect(sim.logEntries.at(-1)).toMatchObject({ speaker: 'assistant', action: 'recommend', order_id: 103 });
    }
  });
});

it.each(['automatic', 'manual'] as const)('keeps CSV and backend events moving during capture, then plays only current speech (%s)', async ending => {
  await withSemifinal(async () => {
    await startCsv(true);
    await act(() => sim.prepareVoice());
    act(() => { sim.togglePassenger(); sim.setRecognitionMode('vosk'); });
    await act(() => sim.toggleMicrophone());
    const start = sim.currentMs;
    const socket = MockSocket.instance;
    const sendRecommendation = (type: string, id: number, text: string) => {
      const event = socket.messages().filter(frame => frame.type === type).at(-1);
      socket.receive({ type: 'assistant_message', ts, reply_to_event_id: event.event_id, payload: {
        action: 'recommend', order_id: id, bid: null, text, speak: true, has_audio: false, audio_mime: null,
      } });
    };
    act(() => {
      vi.advanceTimersByTime(14_000);
      sendRecommendation('notification', 103, 'Первое уведомление');
    });
    expect(sim.currentMs).toBe(start + 14_000);
    expect(sim.feedOrders.map(order => order.order_id)).toEqual([101, 102, 103]);
    expect(container.querySelector('[aria-label="Смарт-уведомление"]')).not.toBeNull();
    expect(sim.recommendations).toHaveProperty('103');
    expect(speak).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(22_000));
    expect(sim.isListening).toBe(true);
    expect(sim.currentMs).toBe(start + 36_000);
    expect(sim.activeNotification).toBeNull();
    expect(sim.feedOrders).toEqual([]);
    expect(socket.messages().some(frame => frame.type === 'notification_expired' && frame.payload.order_id === 103)).toBe(true);
    expect(speak).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(12_000);
      sendRecommendation('feed_update', 105, 'Совет A');
      sendRecommendation('feed_update', 101, 'Совет B');
      vi.advanceTimersByTime(2_000);
      sendRecommendation('notification', 101, 'Текущее уведомление');
    });
    expect(sim.currentMs).toBe(start + 50_000);
    expect(sim.activeNotification?.order_id).toBe(101);
    expect(speak).not.toHaveBeenCalled();
    if (ending === 'manual') {
      await act(() => sim.toggleMicrophone());
      expect(sim.voiceActivity).toBe('processing');
    }
    await act(async () => {
      setVoskState('ready');
      lateFinal?.('сколько я заработал', ts, { speechEnd: performance.now(), final: performance.now() });
      const command = socket.messages().find(frame => frame.type === 'driver_utterance');
      socket.receive({ type: 'assistant_message', ts, reply_to_event_id: command.event_id, payload: {
        action: 'info', order_id: null, bid: null, text: 'Ответ на команду', speak: true, has_audio: false, audio_mime: null,
      } });
    });
    expect(socket.messages().filter(frame => frame.type === 'driver_utterance')).toHaveLength(1);
    expect(speak.mock.calls.map(([text]) => text)).toEqual(['Ответ на команду']);
    await act(async () => { finishOutput?.(); });
    expect(speak.mock.lastCall?.[0]).toBe('Выгодный заказ, 220 рублей, зона 12 — зона 4');
    expect(sim.logEntries.every(row => row.speaker === 'driver')).toBe(true);
  });
});

function button(label: string | RegExp, parent: ParentNode = container): HTMLButtonElement {
  const match = Array.from(parent.querySelectorAll('button')).find(candidate => {
    const name = candidate.getAttribute('aria-label') ?? candidate.textContent?.trim() ?? '';
    return typeof label === 'string' ? name === label : label.test(name);
  });
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

function click(label: string | RegExp, parent?: ParentNode) {
  act(() => button(label, parent).click());
}

function openFeed() {
  click('Buddee');
  click('Лента заказов');
  if (feed()?.textContent?.includes('Нет подходящих заказов')) click(/^Другие заказы \(/, feed()!);
}

const feed = () => container.querySelector('[aria-label="Лента заказов Buddee"]');
const driveeFeed = () => container.querySelector('.driver-orders-main');
const driveeCards = () => Array.from(driveeFeed()?.querySelectorAll('.feed-row') ?? []);
const details = () => container.querySelector('[role="dialog"]');

it('distinguishes an unreceived CSV snapshot from a received empty feed', async () => {
  mount();
  await act(() => sim.loadSampleShift());
  openFeed();
  expect(feed()?.textContent).toContain('Ожидаем первый снимок');
  expect(feed()?.textContent).not.toContain('Пока нет заказов');
  act(() => sim.seekTo(sim.timeline!.startMs + 10_000));
  expect(feed()?.textContent).toContain('Пока нет заказов');
  expect(feed()?.textContent).not.toContain('Ожидаем первый снимок');
});

it('keeps ordinary orders reachable when the snapshot has no recommendations', async () => {
  mount();
  await act(() => sim.loadSampleShift());
  act(() => sim.seekTo(sim.timeline!.startMs));
  click('Buddee');
  click('Лента заказов');
  expect(feed()?.textContent).toContain('Нет подходящих заказов');
  click('Другие заказы (1)', feed()!);
  click('Заказ #101', feed()!);
  expect(details()?.textContent).toContain('Принять');
  click('Закрыть', details()!);
  expect(feed()?.querySelector('[aria-label="Заказ #101"]')).not.toBeNull();
});

it('keeps the observed pickup for 106 without exposing its future price to cards or the WS feed', async () => {
  const sample = parseCsvBundle({ shifts, orders, feed_snapshots, smart_notifications });
  vi.mocked(loadSampleShiftDataset).mockResolvedValueOnce(sample);
  mount();
  await startCsv(true);
  act(() => sim.seekTo(sim.timeline!.startMs + 52_000));
  const frame = MockSocket.instance.messages().filter(message => message.type === 'feed_update').at(-1);
  const expected = { order_id: 106, pickup_m: 1420, created_ts: null, passenger_price: null };
  expect(frame.payload.orders[1]).toMatchObject(expected);
  expect(sim.feedOrders[1]).toMatchObject({ ...expected, recommended_price: null });
});

it.each([1, 2, 5, 10] as const)('replays every sample feed and notification at %sx without future details', async speed => {
  vi.mocked(loadSampleShiftDataset).mockResolvedValueOnce(parseCsvBundle({ shifts, orders, feed_snapshots, smart_notifications }));
  mount();
  await startCsv(true);
  vi.useFakeTimers();
  try {
    act(() => { sim.setSpeed(speed); sim.play(); });
    act(() => vi.advanceTimersByTime(75_000 / speed));
    const messages = MockSocket.instance.messages();
    const feeds = messages.filter(message => message.type === 'feed_update');
    expect(feeds.map(frame => frame.payload.orders.map((order: { order_id: number }) => order.order_id)))
      .toEqual([[101, 102], [101, 102, 103], [101, 103, 104], [], [105, 106]]);
    const prices = [220, 430, 560, 310, 250];
    for (const frame of feeds) {
      for (const card of frame.payload.orders) {
        if (card.order_id === 106) expect(card).toMatchObject({ passenger_price: null, created_ts: null });
        else {
          expect(card.passenger_price).toBe(prices[card.order_id - 101]);
          expect(card.created_ts <= frame.ts).toBe(true);
        }
      }
    }
    expect(messages.filter(m => m.type === 'notification').map(m => [m.payload.order_id, m.payload.order.created_ts, m.payload.price]))
      .toEqual([[103, '2026-03-14 18:00:11', 560], [106, '2026-03-14 18:00:54', 720]]);
  } finally { vi.useRealTimers(); }
});

function temporalSample(rows: string[]) {
  return parseCsvBundle({
    shifts: 'shift_id,driver_id,shift_start\n1,10,' + ts,
    feed_snapshots: 'shift_id,driver_id,ts,driver_zone,radius_m,order_ids,pickup_m\n1,10,' + ts +
      ',5,2000,847,400\n1,10,2026-03-14 18:00:12,5,2000,847,500',
    smart_notifications: 'shift_id,driver_id,order_id,sent_ts,driver_zone,price,pickup_m,wave\n1,10,847,2026-03-14 18:00:02,5,321,350,1',
    orders: [orders.split('\n')[0].trim(), ...rows].join('\n'),
  });
}

it.each([
  ['2026-03-14 18:00:01', null],
  [ts, 900],
  ['2026-03-14 17:59:59', 900],
  ['', null],
  ['no-date', null],
  ['2026-02-30 00:00:00', null],
] as const)('limits mock prices, recommendations and acceptance for creation time "%s"', async (created, price) => {
  vi.mocked(loadSampleShiftDataset).mockResolvedValueOnce(temporalSample([`847,${created},1,2,3000,420,900,910`]));
  mount();
  await startCsv();
  expect(sim.feedOrders[0]).toMatchObject({ order_id: 847, pickup_m: 400, passenger_price: price });
  expect(sim.transcript.some(entry => entry.action === 'recommend' && entry.order_id === 847)).toBe(price !== null);
  act(() => { sim.sendDriverText('бери', undefined, 847); });
  expect(sim.decisionsByOrder[847]?.bid).toBe(price);
});

it('selects dated rows independently of file order and omits ambiguous tied details', async () => {
  vi.mocked(loadSampleShiftDataset).mockResolvedValueOnce(temporalSample([
    '847,2026-03-14 18:00:12,1,2,6000,500,700,750',
    `847,${ts},1,2,3000,420,300,350`,
    '847,,1,2,9999,999,999,999',
  ]));
  mount();
  await startCsv(true);
  const seek = (seconds: number) => act(() => sim.seekTo(sim.timeline!.startMs + seconds * 1000));
  seek(12);
  expect(sim.feedOrders[0].passenger_price).toBe(700);
  seek(1);
  expect(sim.feedOrders[0].passenger_price).toBe(300);
  vi.mocked(loadSampleShiftDataset).mockResolvedValueOnce(temporalSample([
    `847,${ts},1,2,3000,420,300,350`, `847,${ts},1,2,3000,420,999,999`,
  ]));
  await act(() => sim.loadSampleShift());
  seek(0);
  expect(sim.feedOrders[0].passenger_price).toBeNull();
});

it('uses the notification price for a mock action before the order details become visible', async () => {
  vi.mocked(loadSampleShiftDataset).mockResolvedValueOnce(temporalSample(['847,2026-03-14 18:00:03,1,2,3000,420,999,999']));
  mount();
  await startCsv();
  vi.useFakeTimers();
  try {
    act(() => sim.play());
    act(() => vi.advanceTimersByTime(4500));
    act(() => sim.pause());
    expect(sim.activeNotification).toMatchObject({ order_id: 847, price: 321, order: null });
    expect(sim.transcript.find(entry => entry.action === 'recommend' && entry.order_id === 847)?.bid).toBe(321);
    expect(sim.feedOrders[0].passenger_price).toBeNull();
    act(() => { sim.sendDriverText('бери', undefined, 847); });
    expect(sim.decisionsByOrder[847]?.bid).toBe(321);
  } finally { vi.useRealTimers(); }
});

it('restores observed notification fields and a redacted feed after a disconnect across creation time', async () => {
  vi.mocked(loadSampleShiftDataset).mockResolvedValueOnce(temporalSample(['847,2026-03-14 18:00:03,1,2,3000,420,999,999']));
  mount();
  await startCsv(true);
  act(() => sim.seekTo(sim.timeline!.startMs + 4000));
  const assertRestored = () => {
    const frames = MockSocket.instance.messages();
    expect(frames.filter(m => m.type === 'feed_update').at(-1).payload.orders[0])
      .toMatchObject({ order_id: 847, pickup_m: 400, passenger_price: null, created_ts: null });
    expect(frames.filter(m => m.type === 'notification').at(-1)).toMatchObject({
      ts: '2026-03-14 18:00:02', payload: { order_id: 847, price: 321, pickup_m: 350, order: null },
    });
  };
  assertRestored();
  vi.useFakeTimers();
  try {
    const previous = MockSocket.instance;
    act(() => previous.onclose?.());
    act(() => vi.advanceTimersByTime(1200));
    expect(MockSocket.instance).not.toBe(previous);
    act(() => MockSocket.instance.open());
    assertRestored();
  } finally { vi.useRealTimers(); }
});

async function startCsv(ws: boolean | 'service' = false) {
  await act(() => sim.loadSampleShift());
  if (ws) {
    if (ws === 'service') {
      act(() => sim.setAssistantMode('ws'));
      act(() => sim.setWsAuthMode('service'));
    }
    act(() => {
      sim.setAssistantMode('ws');
      sim.editWsCredentials('token', 'test_token_12345678901234567890');
      if (ws !== 'service') sim.editWsCredentials('driverId', '10');
    });
    act(() => sim.connectWs());
    act(() => MockSocket.instance.open());
  }
  act(() => sim.play());
  act(() => sim.pause());
}

it('shows ordinary Drivee cards in snapshot order and highlights only recommendations from the existing feed', async () => {
  const secondOrder = { ...fixture.ordersById.get(101)!.get(ts)!, order_id: 102, passenger_price: 380 };
  const mixed = {
    ...fixture, ordersById: new Map([...fixture.ordersById, [102, new Map([[ts, secondOrder]])]]),
    snapshots: fixture.snapshots.map((row, index) => index === 0 ? {
      ...row, order_ids: [102, 101], pickup_m: [1800, 400],
    } : row),
  };
  vi.mocked(loadSampleShiftDataset).mockResolvedValueOnce(mixed);
  mount();
  await startCsv(true);
  const orderIds = () => driveeCards().map(card => card.querySelector('.feed-order-id')?.textContent);
  expect(orderIds()).toEqual(['#102', '#101']);
  expect(driveeFeed()?.querySelector('.feed-row-buddee')).toBeNull();
  const socket = MockSocket.instance;
  act(() => socket.receive({ type: 'assistant_message', ts,
    payload: { action: 'recommend', order_id: 101, bid: 480, text: 'Рекомендация', speak: false, has_audio: false, audio_mime: null } }));
  const [ordinary, recommended] = driveeCards();
  expect(orderIds()).toEqual(['#102', '#101']);
  expect(ordinary.textContent).toContain('380 ₽');
  expect(ordinary.classList.contains('feed-row-buddee')).toBe(false);
  expect(recommended.classList.contains('feed-row-buddee')).toBe(true);
  expect(recommended.textContent).toContain('Рекомендация Buddee');
  expect(recommended.textContent).toContain('480 ₽');
  expect(recommended.textContent).not.toContain('Выгодно');
  expect(container.querySelector('[role="alertdialog"]')).toBeNull();
  click('Рядом ≤ 1.5 км', driveeFeed()!);
  expect(orderIds()).toEqual(['#101']);
  click('Все (2)', driveeFeed()!);
  expect(orderIds()).toEqual(['#102', '#101']);
});

it('distinguishes waiting, confirmed empty and searching states in the main Drivee feed', async () => {
  mount();
  expect(driveeFeed()?.querySelector('[role="status"]')?.textContent).toContain('Ожидаем снимок ленты');
  await startCsv();
  act(() => sim.seekTo(sim.timeline!.startMs + 10_000));
  expect(driveeFeed()?.querySelector('[role="status"]')?.textContent).toContain('Пока нет заказов');
  expect(driveeFeed()?.querySelector('.drivee-feed-spinner')).toBeNull();
  act(() => sim.play());
  expect(driveeFeed()?.querySelector('[role="status"]')?.textContent).toContain('Поиск заказов');
  expect(driveeFeed()?.querySelector('.drivee-feed-spinner')).not.toBeNull();
  act(() => sim.seekTo(sim.timeline!.endMs));
  expect(driveeFeed()?.querySelector('[role="status"]')?.textContent).toContain('Смена завершена');
});

it('returns from ordinary details and discards the selected order when the dataset is replaced', async () => {
  mount();
  await startCsv();
  click(/#101/, driveeFeed()!);
  expect(details()?.classList.contains('zakaz-sheet')).toBe(true);
  expect(button('Принять за 450 ₽', details()!).disabled).toBe(false);
  click('Закрыть', details()!);
  expect(details()).toBeNull();
  expect(driveeCards()).toHaveLength(1);
  click(/#101/, driveeFeed()!);
  vi.mocked(loadSampleShiftDataset).mockResolvedValueOnce({ ...fixture });
  await act(() => sim.loadSampleShift());
  act(() => { sim.play(); sim.pause(); });
  expect(details()).toBeNull();
  expect(driveeCards()).toHaveLength(1);
  click(/#101/, driveeFeed()!);
  act(() => sim.seekTo(sim.timeline!.startMs + 10_000));
  expect(details()).toBeNull();
  act(() => sim.seekTo(sim.timeline!.startMs + 12_000));
  expect(details()).toBeNull();
  expect(driveeCards()).toHaveLength(1);
});

it('does not restore ordinary details behind an expiring notification or carry them into another assistant mode', async () => {
  mount();
  await startCsv();
  const start = sim.currentMs;
  click(/#101/, driveeFeed()!);
  act(() => sim.seekTo(start + 2_000));
  expect(container.querySelector('[role="alertdialog"]')).not.toBeNull();
  expect(details()).toBeNull();
  act(() => sim.seekTo(start + 8_000));
  expect(container.querySelector('[role="alertdialog"]')).toBeNull();
  expect(details()).toBeNull();
  click(/#101/, driveeFeed()!);
  act(() => sim.setAssistantMode('ws'));
  expect(details()).toBeNull();
  expect(driveeCards()).toHaveLength(1);
  expect(sim.transcript.filter(item => item.speaker === 'driver')).toHaveLength(0);
});

it('keeps the four tabs and returns to the main Drivee feed from Buddee', async () => {
  mount();
  await startCsv();
  const tabs = container.querySelector('nav[aria-label="Нижняя навигация"]')!;
  expect(Array.from(tabs.querySelectorAll('button'), tab => tab.getAttribute('aria-label')))
    .toEqual(['Заказы', 'Приоритет', 'Оплата', 'Buddee']);
  click('Приоритет', tabs);
  expect(button('Приоритет', tabs).getAttribute('aria-current')).toBe('page');
  expect(container.querySelector('[aria-label="Категории заказов"]')).not.toBeNull();
  click('Оплата', tabs);
  expect(container.textContent).toContain('Оплата и отчёт смены');
  click('Buddee', tabs);
  expect(button('Buddee', tabs).getAttribute('aria-current')).toBe('page');
  click('К заказам');
  expect(button('Заказы', tabs).getAttribute('aria-current')).toBe('page');
  expect(driveeCards()).toHaveLength(1);
  expect(sim.shiftPhase).toBe('active');
});

it('returns from details to the CSV feed and then to Buddee with the same shift state', async () => {
  mount();
  await startCsv();
  const currentMs = sim.currentMs;
  const transcript = sim.transcript;
  openFeed();
  click(/#101/, feed()!);
  expect(details()).not.toBeNull();
  const close = details()!.querySelector<HTMLButtonElement>('[aria-label="Закрыть детали"]');
  if (close) act(() => close.click());
  else click('Закрыть', details()!);
  expect(details()).toBeNull();
  expect(feed()).not.toBeNull();
  click('К помощнику');
  expect(feed()).toBeNull();
  expect(container.querySelector('[aria-label="Buddee"].buddee-screen')).not.toBeNull();
  expect(sim.dataset).toBe(fixture);
  expect(sim.shiftPhase).toBe('active');
  expect(sim.currentMs).toBe(currentMs);
  expect(sim.transcript).toBe(transcript);
});

it('clears an unavailable CSV selection and does not reopen it when the order comes back', async () => {
  mount();
  await startCsv();
  const start = sim.currentMs;
  openFeed();
  click(/#101/, feed()!);
  expect(details()).not.toBeNull();
  act(() => sim.seekTo(start + 10_000));
  expect(container.querySelector('.buddee-order-detail')).toBeNull();
  expect(feed()?.textContent).toContain('Пока нет заказов');
  act(() => sim.seekTo(start + 12_000));
  expect(container.querySelector('.buddee-order-detail')).toBeNull();
  expect(container.textContent).toContain('Заказ недоступен');
  click('К ленте заказов');
  click('Другие заказы (1)', feed()!);
  expect(feed()?.querySelector('[aria-label="Заказ #101"]')).not.toBeNull();
});

it('closes the timed recommendation at TTL without reviving details behind it', async () => {
  mount();
  await startCsv();
  const start = sim.currentMs;
  openFeed();
  click(/#101/, feed()!);
  act(() => sim.seekTo(start + 2_000));
  expect(container.querySelector('[role="alertdialog"]')?.textContent).toContain('До возврата');
  act(() => sim.seekTo(start + 8_000));
  expect(container.querySelector('.buddee-order-detail')).toBeNull();
  expect(container.textContent).toContain('Заказ недоступен');
  click('К ленте заказов');
  click('Другие заказы (1)', feed()!);
  expect(feed()?.querySelector('[aria-label="Заказ #101"]')).not.toBeNull();
});

it('adjusts a recommendation bid, sends it once and labels the local confirmation as simulation', async () => {
  mount();
  await startCsv();
  openFeed();
  click('Заказ #101', feed()!);
  const input = details()!.querySelector<HTMLInputElement>('#buddee-bid-amount')!;
  const initial = Number(input.value);
  click('Увеличить ставку на 50 рублей', details()!);
  expect(Number(input.value)).toBe(initial + 50);
  click('Уменьшить ставку на 50 рублей', details()!);
  expect(Number(input.value)).toBe(initial);
  const bid = button(/^Предложить/, details()!);
  act(() => { bid.click(); bid.click(); });
  expect(container.textContent).toContain('Подтверждено в симуляции');
  expect(sim.transcript.filter(item => item.speaker === 'driver')).toHaveLength(1);
  click('К ленте заказов');
  expect(feed()).not.toBeNull();
});

it('requires a matching server decision and keeps the outcome separate from passenger acceptance', async () => {
  mount();
  await startCsv(true);
  const socket = MockSocket.instance;
  act(() => socket.receive({ type: 'assistant_message', ts,
    payload: { action: 'recommend', order_id: 101, bid: 480, text: 'Рекомендация', speak: false, has_audio: false, audio_mime: null } }));
  openFeed();
  click('Заказ #101', feed()!);
  const bid = button('Предложить 480 ₽', details()!);
  act(() => { bid.click(); bid.click(); });
  expect(container.textContent).toContain('Подтверждения от сервера пока нет');
  const commands = socket.messages().filter(message => message.type === 'driver_utterance');
  expect(commands).toHaveLength(1);
  const reply = (orderId: number, amount: number, commandId?: string) => socket.receive({ type: 'state_sync', ts,
    reply_to_event_id: commandId, payload: { driver_decision: { order_id: orderId, decision: 'bid', bid: amount } } });
  act(() => { reply(101, 480); reply(102, 480, commands[0].event_id); reply(101, 481, commands[0].event_id); });
  expect(container.textContent).toContain('Подтверждения от сервера пока нет');
  act(() => reply(101, 480, commands[0].event_id));
  expect(container.textContent).toContain('Сервер подтвердил ставку');
  expect(container.textContent).toContain('Ответ пассажира неизвестен');
  expect(sim.decisionsByOrder[101]).toBeUndefined();
  act(() => sim.disconnectWs());
  expect(socket.messages().filter(message => message.type === 'driver_utterance')).toHaveLength(1);
});

it('marks a pending bid unknown on disconnect and drops its context when the dataset changes', async () => {
  mount();
  await startCsv(true);
  const socket = MockSocket.instance;
  act(() => socket.receive({ type: 'assistant_message', ts,
    payload: { action: 'recommend', order_id: 101, bid: 480, text: 'Рекомендация', speak: false, has_audio: false, audio_mime: null } }));
  openFeed();
  click('Заказ #101', feed()!);
  click('Предложить 480 ₽', details()!);
  act(() => sim.disconnectWs());
  expect(container.textContent).toContain('Статус ставки неизвестен');
  vi.mocked(loadSampleShiftDataset).mockResolvedValueOnce({ ...fixture });
  await act(() => sim.loadSampleShift());
  expect(container.querySelector('.buddee-order-outcome')).toBeNull();
  expect(socket.messages().filter(message => message.type === 'driver_utterance')).toHaveLength(1);
});

it.each(['Drivee', 'Buddee'])('keeps historical details read-only in %s and clears them on a new run', (origin) => {
  mount(true);
  const socket = MockSocket.instance;
  const run = (runId: string) => ({ type: 'broadcast_state', runId, status: 'running', prepared: null });
  const snapshot = (runId: string) => ({
    type: 'replay_event', runId, sequence: 1,
    event: { type: 'feed_snapshot', row_id: '1', shift_id: '1', driver_id: '10', source_ts: ts,
      data: { row_id: '1', shift_id: '1', driver_id: '10', source_ts: ts, order_ids: ['101'], pickup_m: [400],
        driver_zone: '05', radius_m: 2000, orders: [{ id: '101', passenger_price: 450 }] } },
  });
  act(() => { socket.open(); socket.receive(run('old')); socket.receive(snapshot('old')); });
  if (origin === 'Buddee') openFeed();
  const originView = origin === 'Buddee' ? feed : driveeFeed;
  click(/#101/, originView()!);
  expect(details()?.textContent).toContain('Исторический заказ доступен только для просмотра.');
  expect(details()?.textContent).not.toMatch(/Принять|Ставить|Пропустить/);
  act(() => { socket.receive(run('new')); socket.receive(snapshot('new')); });
  expect(details()).toBeNull();
  expect(originView()?.querySelector(origin === 'Buddee' ? '[aria-label="Заказ #101"]' : '.feed-row')).not.toBeNull();
  expect(socket.send).toHaveBeenCalledTimes(1);
});

it.each([false, true])('ignores late Vosk results after leaving the voice screen (CSV/WS: %s)', async ws => {
  mount();
  await startCsv(ws);
  act(() => sim.setRecognitionMode('vosk'));
  click('Buddee');
  await act(() => sim.prepareVoice());
  await act(() => sim.toggleMicrophone());
  expect(container.textContent).toContain('Слушаю');
  cancelCapture.mockClear();
  click('К заказам');
  expect(cancelCapture).toHaveBeenCalledTimes(1);
  expect(sim.isListening).toBe(false);
  const transcript = sim.transcript;
  expect(lateFinal).toBeTypeOf('function');
  act(() => lateFinal?.('ставь 500', ts, { final: performance.now() }));
  click('Buddee');
  expect(sim.transcript).toBe(transcript);
  expect(sim.decisionsByOrder).toEqual({});
  if (ws) {
    expect(MockSocket.instance.messages().some(frame => frame.type === 'driver_utterance')).toBe(false);
  }
});

it('keeps a committed Whisper result unconfirmed when leaving and never resends it', async () => {
  vi.stubGlobal('AudioEncoder', class {});
  vi.stubGlobal('AudioData', class {});
  mount();
  await startCsv(true);
  const socket = MockSocket.instance;
  click('Buddee');
  await act(() => sim.toggleMicrophone());
  const start = socket.messages().find(message => message.type === 'audio_start');
  act(() => socket.receive({ type: 'audio_started', reply_to_event_id: start.event_id,
    payload: { max_seconds: 15, max_bytes: 90_000 } }));
  await act(() => sim.toggleMicrophone());
  const end = socket.messages().find(message => message.type === 'audio_end');
  expect(sim.voiceControl.label).toBe('Ожидаем ответ');
  expect(container.querySelector('.buddee-listening h1')?.textContent).toBe('Обрабатываю');
  click('К заказам');
  expect(sim.voiceError).toContain('Результат команды не подтверждён.');
  const transcript = sim.transcript;
  act(() => socket.receive({ type: 'transcript', reply_to_event_id: end.event_id,
    payload: { text: 'ставь 500', audio_ms: 20, processing_ms: 5 } }));
  click('Buddee');
  expect(sim.transcript).toBe(transcript);
  expect(container.textContent).toContain('Результат команды не подтверждён.');
  expect(socket.messages().filter(message => /^(audio_|driver_utterance)/.test(message.type))
    .map(message => message.type)).toEqual(['audio_start', 'audio_end']);
});

it.each(['Drivee', 'Buddee'])('sends a CSV/WS detail action from %s only once for two clicks', async (origin) => {
  mount();
  await startCsv(true);
  if (origin === 'Buddee') openFeed();
  click(/#101/, (origin === 'Buddee' ? feed() : driveeFeed())!);
  const accept = button('Принять за 450 ₽', details()!);
  act(() => { accept.click(); accept.click(); });
  expect(details()).toBeNull();
  const commands = MockSocket.instance.messages().filter(message => message.type === 'driver_utterance');
  expect(commands.map(message => message.payload.text)).toEqual(['бери заказ 101']);
});

it('sends at most one action while the same CSV/WS notification remains visible', async () => {
  mount();
  await startCsv(true);
  act(() => sim.seekTo(sim.currentMs + 2_000));
  const alert = container.querySelector('[role="alertdialog"]')!;
  const accept = button('Принять за 450 ₽', alert);
  act(() => { accept.click(); accept.click(); });
  expect(accept.disabled).toBe(true);
  expect(button('Пропустить', alert).disabled).toBe(true);
  const commands = MockSocket.instance.messages().filter(message => message.type === 'driver_utterance');
  expect(commands.map(message => message.payload.text)).toEqual(['бери заказ 101']);
});

it('opens only from a notification event and restores the previous tab after dismissal without a command', async () => {
  mount();
  await startCsv(true);
  const start = sim.currentMs;
  click('Приоритет');
  expect(container.querySelector('[role="alertdialog"]')).toBeNull();
  act(() => MockSocket.instance.receive({ type: 'assistant_message', ts,
    payload: { action: 'recommend', order_id: 101, bid: 450, text: 'Рекомендация', speak: false, has_audio: false, audio_mime: null } }));
  expect(container.querySelector('[role="alertdialog"]')).toBeNull();
  act(() => sim.seekTo(start + 2_000));
  expect(container.querySelector('.driver-app--notification')).not.toBeNull();
  click('Скрыть уведомление');
  expect(container.querySelector('.driver-app--notification')).toBeNull();
  expect(button('Приоритет').getAttribute('aria-current')).toBe('page');
  expect(MockSocket.instance.messages().some(message => message.type === 'driver_utterance')).toBe(false);
});

it('revokes notification actions at TTL or when the order disappears before TTL', async () => {
  mount();
  await startCsv(true);
  const start = sim.currentMs;
  act(() => sim.seekTo(start + 2_000));
  const accept = button('Принять за 450 ₽');
  act(() => { sim.seekTo(start + 8_000); accept.click(); });
  expect(container.querySelector('[role="alertdialog"]')).toBeNull();
  act(() => sim.setTtlSeconds(30));
  act(() => sim.seekTo(start + 2_000));
  expect(container.querySelector('[role="alertdialog"]')).not.toBeNull();
  act(() => sim.seekTo(start + 10_000));
  expect(container.querySelector('[role="alertdialog"]')).toBeNull();
  act(() => sim.seekTo(start + 12_000));
  expect(container.querySelector('[role="alertdialog"]')).toBeNull();
  expect(MockSocket.instance.messages().some(message => message.type === 'driver_utterance')).toBe(false);
});

it('transfers a mock notification bid into the existing outcome and resumes the originating tab', async () => {
  mount();
  await startCsv();
  click('Приоритет');
  act(() => sim.seekTo(sim.currentMs + 2_000));
  click('Предложить свою цену');
  const confirm = button('Подтвердить');
  act(() => { confirm.click(); confirm.click(); });
  expect(container.textContent).toContain('Подтверждено в симуляции');
  expect(sim.transcript.filter(item => item.speaker === 'driver')).toHaveLength(1);
  click('Вернуться');
  expect(button('Приоритет').getAttribute('aria-current')).toBe('page');
});

it('ends the live capture before a confirmed notification action and ignores its late result', async () => {
  mount();
  await startCsv();
  act(() => sim.seekTo(sim.currentMs + 2_000));
  await act(() => sim.prepareVoice());
  await act(() => sim.toggleMicrophone());
  expect(sim.isListening).toBe(true);
  click('Принять за 450 ₽');
  click('Подтвердить');
  expect(sim.isListening).toBe(false);
  expect(lateFinal).toBeTypeOf('function');
  act(() => lateFinal?.('пропусти', ts, { final: performance.now() }));
  expect(sim.transcript.filter(item => item.speaker === 'driver').map(item => item.text)).toEqual(['бери']);
});

it('clears a notification on dataset replacement and never presents active actions in server replay', async () => {
  mount();
  await startCsv();
  act(() => sim.seekTo(sim.currentMs + 2_000));
  expect(container.querySelector('[role="alertdialog"]')).not.toBeNull();
  vi.mocked(loadSampleShiftDataset).mockResolvedValueOnce({ ...fixture });
  await act(() => sim.loadSampleShift());
  expect(container.querySelector('[role="alertdialog"]')).toBeNull();
  mount(true);
  await startCsv();
  act(() => sim.seekTo(sim.currentMs + 2_000));
  expect(sim.activeNotification).not.toBeNull();
  expect(container.querySelector('[role="alertdialog"]')).toBeNull();
});

const onboarding = () => container.querySelector('[aria-label="Подготовка к началу смены"]');
const startEvents = () => sim.simulationEvents.filter(event => event.type === 'shift_start');

async function openShiftIntro() {
  mount();
  await act(() => sim.loadSampleShift());
  click('Buddee');
  click('Начать смену');
}

function goToMicrophone() {
  click('Далее');
  click('Далее');
}

function mockMicrophone(implementation: () => Promise<{ getTracks: () => { stop: () => void }[] }>) {
  const getUserMedia = vi.fn(implementation);
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { mediaDevices: { getUserMedia } }));
  return getUserMedia;
}

it('opens the mini-guide only on request and returns without changing simulator settings', async () => {
  mount();
  await startCsv();
  act(() => { sim.setRecognitionMode('vosk'); sim.setSoundEnabled(false); });
  const snapshot = { dataset: sim.dataset, currentMs: sim.currentMs, transcript: sim.transcript };
  click('Buddee');
  expect(container.querySelector('#buddee-guide-title')).toBeNull();
  click('Мини-гайд');
  expect(container.querySelector('#buddee-guide-title')?.textContent).toBe('Знакомство');
  expect(container.querySelectorAll('.buddee-guide-chapter')).toHaveLength(6);
  click('Закрыть мини-гайд');
  click('Мини-гайд');
  click('Начать пользоваться');
  expect(container.querySelector('#buddee-guide-title')).toBeNull();
  expect(onboarding()).toBeNull();
  expect(sim).toMatchObject({ ...snapshot, shiftPhase: 'active', recognitionMode: 'vosk', soundEnabled: false });
});

it('walks forward and backward through all three steps without requesting a microphone', async () => {
  const request = mockMicrophone(async () => { throw new Error('Unexpected request'); });
  await openShiftIntro();
  expect(onboarding()?.textContent).toContain('Твой напарник на смене');
  click('Далее');
  expect(onboarding()?.textContent).toContain('Просто скажи');
  click('Назад');
  expect(onboarding()?.textContent).toContain('Твой напарник на смене');
  goToMicrophone();
  expect(onboarding()?.textContent).toContain('Включи голосовое управление');
  click('Назад');
  expect(onboarding()?.textContent).toContain('Просто скажи');
  expect(startEvents()).toHaveLength(0);
  expect(request).not.toHaveBeenCalled();
});

it('starts once after skip and starts the next shift directly', async () => {
  await openShiftIntro();
  const skip = button('Пропустить');
  act(() => { skip.click(); skip.click(); });
  expect(onboarding()).toBeNull();
  expect(sim.shiftPhase).toBe('active');
  expect(startEvents()).toHaveLength(1);
  act(() => sim.seekTo(sim.timeline!.endMs));
  await act(() => sim.loadSampleShift());
  const start = button('Начать смену');
  act(() => { start.click(); start.click(); });
  expect(onboarding()).toBeNull();
  expect(startEvents()).toHaveLength(1);
});

it('remembers completed onboarding after the app reloads', async () => {
  await openShiftIntro();
  goToMicrophone();
  click('Пока без микрофона');
  act(() => root.unmount());
  root = createRoot(container);
  mount();
  await act(() => sim.loadSampleShift());
  click('Buddee');
  click('Начать смену');
  expect(onboarding()).toBeNull();
  expect(startEvents()).toHaveLength(1);
});

it('reopens onboarding manually and returns without launching the selected shift', async () => {
  const request = mockMicrophone(async () => { throw new Error('Unexpected request'); });
  await openShiftIntro();
  click('Закрыть знакомство');
  click('Начать смену');
  expect(onboarding()).not.toBeNull();
  click('Пропустить');
  act(() => sim.seekTo(sim.timeline!.endMs));
  await act(() => sim.loadSampleShift());
  click('Знакомство с Buddee');
  expect(container.querySelector('section[aria-label="Знакомство с Buddee"]')).not.toBeNull();
  goToMicrophone();
  click('Пока без микрофона');
  expect(sim.shiftPhase).toBe('ready');
  expect(startEvents()).toHaveLength(0);
  expect(request).not.toHaveBeenCalled();
  click('Начать смену');
  expect(onboarding()).toBeNull();
  expect(startEvents()).toHaveLength(1);
});

it('shows CSV dataset readiness without depending on a WebSocket in mock mode', async () => {
  mount();
  click('Buddee');
  expect(container.textContent).toContain('Загрузите смену');
  expect(container.textContent).not.toContain('Нет связи');
  await act(() => sim.loadSampleShift());
  expect(sim.wsStatus).toBe('disconnected');
  expect(container.textContent).toContain('Всё готово к запуску');
  expect(button('Начать смену').disabled).toBe(false);
});

it('continues without microphone and does not change the audio output setting', async () => {
  const request = mockMicrophone(async () => { throw new Error('Unexpected request'); });
  await openShiftIntro();
  goToMicrophone();
  click('Пока без микрофона');
  expect(startEvents()).toHaveLength(1);
  expect(sim.soundEnabled).toBe(true);
  expect(sim.isListening).toBe(false);
  expect(request).not.toHaveBeenCalled();
});

it('cancels on close, back to Orders, or bottom navigation while keeping the selected shift', async () => {
  await openShiftIntro();
  const tabs = container.querySelector('nav[aria-label="Нижняя навигация"]')!;
  expect(tabs.querySelectorAll('button')).toHaveLength(4);
  click('Закрыть знакомство');
  expect(onboarding()).toBeNull();
  click('Начать смену');
  click('Назад к заказам');
  expect(button('Заказы', tabs).getAttribute('aria-current')).toBe('page');
  click('Buddee', tabs);
  click('Начать смену');
  click('Оплата', tabs);
  expect(onboarding()).toBeNull();
  expect(button('Оплата', tabs).getAttribute('aria-current')).toBe('page');
  expect(sim.dataset).toBe(fixture);
  expect(sim.shiftPhase).toBe('ready');
  expect(startEvents()).toHaveLength(0);
});

it('checks microphone access only on request and releases the stream before starting once', async () => {
  const stop = vi.fn();
  const request = mockMicrophone(async () => ({ getTracks: () => [{ stop }] }));
  await openShiftIntro();
  goToMicrophone();
  const enable = button('Включить микрофон');
  await act(async () => { enable.click(); enable.click(); });
  expect(request).toHaveBeenCalledExactlyOnceWith({ audio: true });
  expect(stop).toHaveBeenCalledOnce();
  expect(startEvents()).toHaveLength(1);
  expect(sim.isListening).toBe(false);
  expect(sim.recognitionMode).toBe('auto');
});

it('releases a late microphone grant after closing without starting a shift', async () => {
  type Microphone = { getTracks: () => { stop: () => void }[] };
  let grant!: (stream: Microphone) => void;
  mockMicrophone(() => new Promise(resolve => { grant = resolve; }));
  await openShiftIntro();
  goToMicrophone();
  click('Включить микрофон');
  click('Закрыть знакомство');
  const stop = vi.fn();
  await act(async () => grant({ getTracks: () => [{ stop }] }));
  expect(stop).toHaveBeenCalledOnce();
  expect(startEvents()).toHaveLength(0);
});

it('keeps recording when quiet mode is toggled and cleans up when returning to Orders', async () => {
  mount();
  await startCsv();
  click('Buddee');
  await act(() => sim.prepareVoice());
  await act(() => sim.toggleMicrophone());
  const listening = container.querySelector('.buddee-listening')!;
  const quiet = button('Тихий режим', listening);
  expect(quiet.getAttribute('aria-checked')).toBe('false');
  click('Тихий режим', listening);
  expect(quiet.getAttribute('aria-checked')).toBe('true');
  expect(sim.soundEnabled).toBe(false);
  expect(sim.isListening).toBe(true);
  expect(button('Завершить смену', listening).disabled).toBe(false);
  click('К заказам', listening);
  expect(container.querySelector('.buddee-listening')).toBeNull();
  expect(button('Заказы').getAttribute('aria-current')).toBe('page');
  expect(sim.isListening).toBe(false);
  expect(sim.shiftPhase).toBe('active');
});

const voiceTitle = () => container.querySelector('.buddee-listening h1')?.textContent;

async function openVosk() {
  mount();
  await startCsv();
  if (sim.passengerInCar) act(() => sim.togglePassenger());
  click('Buddee');
  await act(() => sim.prepareVoice());
  await act(() => sim.toggleMicrophone());
  expect(voiceTitle()).toBe('Слушаю');
}

async function completeVosk(text: string) {
  await act(async () => {
    setVoskState('ready');
    if (text) captureCallbacks.onFinalText?.(text, ts, { final: performance.now() });
    else captureCallbacks.onNoSpeech?.();
  });
}

it.each(['available', 'expired', 'removed', 'ambiguous'] as const)(
  'checks the captured order at the spoken bid final (%s)', async scenario => {
    mount();
    await startCsv();
    if (scenario === 'removed') act(() => sim.setTtlSeconds(30));
    const offset = scenario === 'ambiguous' ? 0 : 2_000;
    act(() => sim.seekTo(sim.timeline!.startMs + offset));
    expect(sim.activeNotification?.order_id).toBe(offset ? 101 : undefined);
    click('Buddee');
    await act(() => sim.prepareVoice());
    await act(() => sim.toggleMicrophone());
    if (scenario === 'expired' || scenario === 'removed') {
      vi.useFakeTimers();
      try {
        act(() => sim.play());
        act(() => vi.advanceTimersByTime(scenario === 'expired' ? 6_080 : 8_080));
        act(() => sim.pause());
        expect(sim.activeNotification).toBeNull();
        expect(sim.feedOrders.some(order => order.order_id === 101)).toBe(scenario === 'expired');
      } finally { vi.useRealTimers(); }
    }
    await completeVosk('Поставь пятьсот');
    expect(sim.transcript.filter(row => row.text === 'Поставь пятьсот')).toHaveLength(1);
    if (scenario === 'available') {
      expect(sim.decisionsByOrder).toEqual({ 101: expect.objectContaining({ decision: 'bid', bid: 500 }) });
      expect(sim.transcript.filter(row => row.bid === 500 && row.order_id === 101)).toHaveLength(1);
    } else {
      expect(sim.decisionsByOrder).toEqual({});
      expect(sim.transcript.at(-1)?.text).toBe(scenario === 'ambiguous'
        ? 'Уточните, о каком заказе речь' : 'Исходный заказ уже недоступен');
    }
  },
);

it('shows processing after capture stops and replies only between actual playback signals', async () => {
  await openVosk();
  click('Выключить микрофон');
  expect(voiceTitle()).toBe('Обрабатываю');
  await completeVosk('только от 300');
  expect(sim.transcript.at(-1)?.text).toBe('Фильтр от 300 рублей');
  expect(speak).toHaveBeenCalledOnce();
  expect(voiceTitle()).toBe('На паузе');
  expect(outputPlayback).toBeTypeOf('function');
  act(() => outputPlayback?.(true));
  expect(voiceTitle()).toBe('Отвечаю');
  await act(async () => { outputPlayback?.(false); finishOutput?.(); });
  expect(voiceTitle()).toBe('На паузе');
  await act(async () => button('Включить микрофон').click());
  expect(voiceTitle()).toBe('Слушаю');
});

it('cancels Vosk processing without submitting a command or showing no-speech', async () => {
  await openVosk();
  click('Выключить микрофон');
  const transcript = sim.transcript;
  await act(async () => button('Отменить распознавание').click());
  expect(voiceTitle()).toBe('На паузе');
  expect(sim.transcript).toBe(transcript);
  expect(speak).not.toHaveBeenCalled();
});

it('does not display or resume reply playback while sound is muted', async () => {
  await openVosk();
  click('Выключить микрофон');
  await completeVosk('только от 300');
  act(() => outputPlayback?.(true));
  expect(voiceTitle()).toBe('Отвечаю');
  click('Тихий режим');
  expect(voiceTitle()).toBe('На паузе');
  act(() => outputPlayback?.(true));
  expect(voiceTitle()).toBe('На паузе');
  click('Тихий режим');
  expect(voiceTitle()).toBe('На паузе');
  expect(speak).toHaveBeenCalledOnce();
  await act(async () => button('Включить микрофон').click());
  click('Тихий режим');
  click('Выключить микрофон');
  await completeVosk('только от 400');
  expect(voiceTitle()).toBe('На паузе');
  expect(speak).toHaveBeenCalledOnce();
});

it('shows no-speech on an empty final result and keeps access errors distinct', async () => {
  await openVosk();
  click('Выключить микрофон');
  const transcript = sim.transcript;
  await completeVosk('');
  expect(voiceTitle()).toBe('Не расслышал');
  expect(sim.transcript).toBe(transcript);
  await act(async () => button('Включить микрофон').click());
  act(() => {
    captureCallbacks.onError?.('Нет доступа к микрофону.');
    setVoskState('error');
  });
  expect(voiceTitle()).toBe('На паузе');
  expect(container.querySelector('.buddee-listening [role="alert"]')?.textContent).toContain('Нет доступа');
});

it.each([['audio_empty', 'Не расслышал'], ['transcription_failed', 'На паузе']])(
  'routes a correlated Whisper %s to %s without sending a command', async (code, title) => {
    vi.stubGlobal('AudioEncoder', class {});
    vi.stubGlobal('AudioData', class {});
    mount();
    await startCsv(true);
    const socket = MockSocket.instance;
    click('Buddee');
    await act(() => sim.toggleMicrophone());
    const start = socket.messages().find(message => message.type === 'audio_start');
    act(() => socket.receive({ type: 'audio_started', reply_to_event_id: start.event_id,
      payload: { max_seconds: 15, max_bytes: 90_000 } }));
    expect(voiceTitle()).toBe('Слушаю');
    await act(() => sim.toggleMicrophone());
    expect(voiceTitle()).toBe('Обрабатываю');
    const end = socket.messages().find(message => message.type === 'audio_end');
    act(() => socket.receive({ type: 'error', reply_to_event_id: end.event_id, payload: { code } }));
    expect(voiceTitle()).toBe(title);
    expect(socket.messages().some(message => message.type === 'driver_utterance')).toBe(false);
  },
);

it('allows continuing without microphone after permission is denied', async () => {
  mockMicrophone(async () => { throw new DOMException('Denied', 'NotAllowedError'); });
  await openShiftIntro();
  goToMicrophone();
  await act(async () => button('Включить микрофон').click());
  expect(onboarding()?.querySelector('[role="alert"]')?.textContent).toContain('Микрофон недоступен');
  expect(startEvents()).toHaveLength(0);
  click('Пока без микрофона');
  expect(startEvents()).toHaveLength(1);
});

it('retains the CSV/WS connection gate and cancels onboarding if readiness is lost', async () => {
  mount();
  await act(() => sim.loadSampleShift());
  act(() => {
    sim.setAssistantMode('ws');
    sim.editWsCredentials('token', 'test_token_12345678901234567890');
    sim.editWsCredentials('driverId', '10');
  });
  click('Buddee');
  expect(button('Начать смену').disabled).toBe(true);
  act(() => sim.connectWs());
  act(() => MockSocket.instance.open());
  click('Начать смену');
  expect(onboarding()).not.toBeNull();
  act(() => sim.disconnectWs());
  expect(onboarding()).toBeNull();
  expect(button('Начать смену').disabled).toBe(true);
  expect(startEvents()).toHaveLength(0);
  act(() => sim.connectWs());
  act(() => MockSocket.instance.open());
  click('Начать смену');
  click('Пропустить');
  expect(MockSocket.instance.messages().filter(message => message.type === 'shift_start')).toHaveLength(1);
});

it('uses the WS retry on connection loss and never starts the selected shift on reconnect', async () => {
  mount();
  await act(() => sim.loadSampleShift());
  act(() => {
    sim.setAssistantMode('ws');
    sim.editWsCredentials('token', 'test_token_12345678901234567890');
    sim.editWsCredentials('driverId', '10');
  });
  click('Buddee');
  vi.useFakeTimers();
  try {
    click('Подключиться');
    expect(container.textContent).toContain('Подключаемся');
    const socket = MockSocket.instance;
    act(() => socket.open());
    click('Начать смену');
    expect(onboarding()).not.toBeNull();
    act(() => socket.onclose?.());
    expect(onboarding()).toBeNull();
    expect(container.textContent).toContain('Восстанавливаем подключение к Buddee.');
    expect(button('Начать смену').disabled).toBe(true);
    act(() => vi.advanceTimersByTime(1200));
    expect(MockSocket.instance).not.toBe(socket);
    act(() => MockSocket.instance.open());
    expect(button('Начать смену').disabled).toBe(false);
    expect(onboarding()).toBeNull();
    expect(startEvents()).toHaveLength(0);
    expect(MockSocket.instance.messages()).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

it('distinguishes a CSV/WS authorization failure from a reconnect or missing dataset', async () => {
  mount();
  await act(() => sim.loadSampleShift());
  act(() => {
    sim.setAssistantMode('ws');
    sim.editWsCredentials('token', 'test_token_12345678901234567890');
    sim.editWsCredentials('driverId', '10');
  });
  click('Buddee');
  click('Подключиться');
  act(() => MockSocket.instance.open(''));
  expect(container.textContent).toContain('Ошибка авторизации');
  expect(container.textContent).not.toContain('Нет связи');
  expect(button('Начать смену').disabled).toBe(true);
  expect(button('Открыть настройки')).toBeDefined();
  expect(startEvents()).toHaveLength(0);
});

it('keeps the replay readiness gate and starts the currently prepared selection once without mic access', async () => {
  const fetchReplay = vi.fn(async () => new Response(null, { status: 202 }));
  vi.stubGlobal('fetch', fetchReplay);
  mount(true);
  const socket = MockSocket.instance;
  const prepared = { driverId: '10', shiftId: '1', start: ts };
  const announce = (id: string) => socket.receive({ type: 'broadcast_state', runId: null, status: 'waiting',
    prepared: { id, ...prepared } });
  click('Buddee');
  expect(container.textContent).toContain('Подключаемся');
  act(() => socket.open());
  act(() => socket.receive({ type: 'broadcast_state', runId: null, status: 'waiting', prepared: null }));
  expect(container.textContent).toContain('Подготовьте смену в панели симулятора.');
  expect(container.textContent).not.toContain('Нет связи');
  expect(button('Начать смену').disabled).toBe(true);
  act(() => announce('first'));
  click('Начать смену');
  act(() => announce('second'));
  expect(onboarding()).toBeNull();
  expect(fetchReplay).not.toHaveBeenCalled();
  click('Начать смену');
  goToMicrophone();
  expect(onboarding()?.textContent).toContain('Голосовые команды недоступны');
  expect(onboarding()?.textContent).not.toContain('Включить микрофон');
  const proceed = button('Пока без микрофона');
  await act(async () => { proceed.click(); proceed.click(); });
  expect(fetchReplay).toHaveBeenCalledOnce();
  expect(fetchReplay).toHaveBeenCalledWith('/api/replay', expect.objectContaining({ body: '{"selectionId":"second"}' }));
});

const endDialog = () => container.querySelector('dialog[open]');
const summary = () => container.querySelector('.buddee-shift-summary');

it('opens and cancels the end confirmation without stopping the shift or the microphone', async () => {
  mount();
  await startCsv();
  click('Buddee');
  await act(() => sim.prepareVoice());
  await act(() => sim.toggleMicrophone());
  act(() => sim.play());
  click('Завершить смену');
  expect(endDialog()?.textContent).toContain('Завершить смену?');
  expect(document.activeElement?.textContent).toBe('Продолжить смену');
  expect(container.querySelector('[role=region][aria-live=polite]')?.getAttribute('tabindex')).toBe('0');
  click('Продолжить смену', endDialog()!);
  expect(endDialog()).toBeNull();
  expect(container.querySelector('[data-voice-activity="listening"]')).not.toBeNull();
  expect(sim).toMatchObject({ shiftPhase: 'active', isPlaying: true, isListening: true });
  expect(sim.simulationEvents.some(event => event.type === 'shift_end')).toBe(false);
});

it('ends mock playback once, retains statistics and export, and leaves the next start eligible without onboarding', async () => {
  await openShiftIntro();
  click('Пропустить');
  act(() => {
    sim.pause();
    sim.sendDriverText('ставь 500', undefined, 101);
  });
  await act(() => sim.prepareVoice());
  await act(() => sim.toggleMicrophone());
  await completeVosk('помощь');
  await act(() => sim.toggleMicrophone());
  expect(sim.isListening).toBe(true);

  click('Завершить смену');
  const confirm = button('Завершить смену', endDialog()!);
  const at = sim.currentMs;
  cancelCapture.mockClear();
  act(() => { confirm.click(); confirm.click(); });
  expect(endDialog()).toBeNull();
  expect(cancelCapture).toHaveBeenCalledOnce();
  expect(sim).toMatchObject({ shiftPhase: 'ended', endedEarly: true, isPlaying: false, isListening: false, currentMs: at });
  const completedEvents = sim.simulationEvents;
  const completedLog = sim.transcript;
  expect(completedEvents.filter(event => event.type === 'shift_end')).toHaveLength(1);
  act(() => {
    lateFinal?.('пропусти', ts, { final: performance.now() });
    sim.sendDriverText('бери', undefined, 101);
    sim.seekTo(sim.timeline!.endMs);
    sim.play();
    sim.endMockShift();
  });
  expect(sim.currentMs).toBe(at);
  expect(sim.simulationEvents).toBe(completedEvents);
  expect(sim.transcript).toBe(completedLog);
  expect(summary()?.textContent).toContain('Смена завершена досрочно');
  const values = Object.fromEntries(Array.from(summary()!.querySelectorAll('dl > div')).map(card =>
    [card.querySelector('dt')?.textContent, card.querySelector('dd')?.textContent]));
  expect(values).toMatchObject({
    'Рекомендации Buddee': String(completedLog.filter(row => row.action === 'recommend').length),
    'Команды водителя': '2', 'Голосовые команды': '1',
    'Заказы с решением': '1', 'Заказы со ставкой в симуляции': '1',
  });
  click('Скачать log.csv');
  expect(downloadLogCsv).toHaveBeenCalledOnce();
  expect(downloadLogCsv).toHaveBeenCalledWith(completedLog, 1);
  expect(serializeLogCsv(completedLog)).toContain('ставь 500');
  click('Журнал диалога');
  expect(container.querySelector('.buddee-history')?.textContent).toContain('ставь 500');
  expect(container.querySelector('.buddee-history input[type="text"]')).toBeNull();
  click('Диалог и настройки');

  await act(() => sim.loadSampleShift());
  click('Начать смену');
  expect(onboarding()).toBeNull();
  expect(sim.shiftPhase).toBe('active');
  expect(sim.endedEarly).toBe(false);
  expect(startEvents()).toHaveLength(1);
});

it.each([false, true])('shows results at the actual playback boundary (CSV/WS: %s)', async (ws) => {
  mount();
  await startCsv(ws);
  click('Buddee');
  if (ws) {
    expect(container.textContent).toContain('Досрочное завершение в CSV/WS недоступно');
    expect(container.querySelector('.buddee-end-trigger')).toBeNull();
    act(() => sim.endMockShift());
    expect(sim.shiftPhase).toBe('active');
    expect(MockSocket.instance.messages().filter(frame => frame.type === 'shift_end')).toHaveLength(0);
  }
  vi.useFakeTimers();
  try {
    act(() => { sim.setSpeed(10); sim.play(); });
    act(() => vi.advanceTimersByTime(4000));
    expect(summary()?.textContent).toContain('Смена завершена');
    expect(summary()?.querySelector('.buddee-summary-value')?.textContent).toBe('27 с');
    expect(sim).toMatchObject({ shiftPhase: 'ended', endedEarly: false, isPlaying: false });
    expect(sim.simulationEvents.filter(event => event.type === 'shift_end')).toHaveLength(1);
    if (ws) expect(MockSocket.instance.messages().filter(frame => frame.type === 'shift_end')).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps an active server replay read-only and leaves completed results without sending any stop command', () => {
  mount(true);
  const socket = MockSocket.instance;
  const announce = (status: 'running' | 'done') => socket.receive({
    type: 'broadcast_state', runId: 'historical', status, prepared: null, driverId: '10', shiftId: '1',
  });
  act(() => { socket.open(); announce('running'); });
  click('Buddee');
  expect(container.querySelector('.buddee-end-trigger')).toBeNull();
  expect(container.textContent).not.toContain('Куда поехать');
  click('Лента заказов');
  expect(feed()?.textContent).not.toContain('Куда поехать');
  click('К помощнику');
  expect(summary()).toBeNull();
  act(() => announce('done'));
  expect(summary()?.textContent).toContain('Прогон завершён');
  click('Готово', summary()!);
  expect(button('Заказы').getAttribute('aria-current')).toBe('page');
  expect(socket.messages().map(frame => frame.type)).toEqual(['watch_replay']);
  expect(fetch).not.toHaveBeenCalled();
});

const direction = () => container.querySelector('.buddee-direction');

it('opens directions from the Buddee overview and returns to the same active CSV/mock shift', async () => {
  mount();
  await startCsv();
  click('Buddee');
  const before = { dataset: sim.dataset, currentMs: sim.currentMs, transcript: sim.transcript, events: sim.simulationEvents };
  click('Куда поехать');
  expect(direction()?.textContent).toContain('Рекомендация направления недоступна');
  expect(direction()?.textContent).toContain('Текущая зона: 5');
  expect(direction()?.textContent).not.toContain('Показать маршрут');
  expect(document.activeElement?.textContent).toBe('Куда поехать');
  click('Назад', direction()!);
  expect(direction()).toBeNull();
  expect(button('Завершить смену')).toBeDefined();
  expect(sim.shiftPhase).toBe('active');
  expect(sim.dataset).toBe(before.dataset);
  expect(sim.currentMs).toBe(before.currentMs);
  expect(sim.transcript).toBe(before.transcript);
  expect(sim.simulationEvents).toBe(before.events);
});

it('returns from directions to the empty recommendation feed and drops the view when the shift ends', async () => {
  mount();
  await startCsv();
  act(() => sim.seekTo(sim.timeline!.startMs + 10_000));
  openFeed();
  expect(feed()?.textContent).toContain('Пока нет заказов');
  click('Куда поехать', feed()!);
  expect(direction()).not.toBeNull();
  act(() => direction()?.querySelector('h1')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(feed()?.textContent).toContain('Пока нет заказов');
  click('Куда поехать', feed()!);
  act(() => sim.seekTo(sim.timeline!.endMs));
  expect(direction()).toBeNull();
  expect(feed()?.textContent).not.toContain('Куда поехать');
});

it('does not use invented zones or send a direction command in CSV/WS', async () => {
  vi.mocked(loadSampleShiftDataset).mockResolvedValueOnce({
    ...fixture, snapshots: fixture.snapshots.map(snapshot => ({ ...snapshot, driver_zone: null })),
  });
  mount();
  await startCsv(true);
  const socket = MockSocket.instance;
  const sent = socket.send.mock.calls.length;
  click('Buddee');
  click('Куда поехать');
  expect(direction()?.textContent).toContain('Карта недоступна');
  expect(direction()?.textContent).not.toContain('Текущая зона');
  expect(direction()?.querySelectorAll('button')).toHaveLength(1);
  expect(socket.send).toHaveBeenCalledTimes(sent);
  click('Назад', direction()!);
  expect(socket.send).toHaveBeenCalledTimes(sent);
  expect(sim.shiftPhase).toBe('active');
});
