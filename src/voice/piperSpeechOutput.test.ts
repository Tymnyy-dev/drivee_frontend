import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PiperSpeechOutput, piperThreads } from './piperSpeechOutput';
import { maySpeakReply } from './voiceReplyPolicy';
import { prepareVoiceEngines } from './prepareVoiceEngines';

let engine: FakeWorker;
let meter: FakeMeter;
let source: FakeSource;
const samples = () => new Float32Array(3200).fill(0.1);

class FakeWorker {
  requests: Array<{ id: number; type: string; text?: string }> = [];
  onmessage?: (event: { data: unknown }) => void;
  terminate = vi.fn();
  constructor() { engine = this; }
  postMessage(message: { id: number; type: string; text?: string }) { this.requests.push(message); }
  answer(value?: unknown, error?: string) {
    const request = this.requests.shift();
    if (!request) throw Error('No request');
    this.onmessage?.({ data: { id: request.id, value, error } });
  }
}

class FakeMeter {
  port = { onmessage: null as null | ((event: { data: unknown }) => void), close: vi.fn(), postMessage: vi.fn() };
  connect = vi.fn();
  disconnect = vi.fn();
  constructor() { meter = this; }
}

class FakeSource {
  connect = (meter: FakeMeter) => meter;
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
  constructor() { source = this; }
}

beforeEach(() => {
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('AudioWorkletNode', FakeMeter);
  vi.stubGlobal('AudioContext', class {
    state = 'running';
    currentTime = 1;
    audioWorklet = { addModule: vi.fn(async () => {}) };
    resume = async () => {};
    close = async () => {};
    getOutputTimestamp = () => ({ performanceTime: 1, contextTime: 1 });
    createBuffer = () => ({ duration: 0.1, copyToChannel: vi.fn() });
    createBufferSource = () => new FakeSource();
  });
});
afterEach(() => vi.unstubAllGlobals());

function create() {
  const url = new URL('http://localhost/piper/test.js');
  return new PiperSpeechOutput({ engineUrl: url, meterUrl: url });
}

async function prepare(output: PiperSpeechOutput) {
  const ready = output.prepare();
  engine.answer({ threads: 1 });
  await Promise.resolve();
  expect(engine.requests[0]?.text).toBe('Голос готов.');
  engine.answer({ samples: samples() });
  await ready;
  await output.unlock();
}

it('falls back to one thread without isolation and allows 1, 2 and 4 with isolation', () => {
  expect(piperThreads('4', false)).toBe(1);
  expect(['1', '2', '4', '8'].map(value => piperThreads(value, true))).toEqual([1, 2, 4, 1]);
});

it('retries preparation after a failed worker request', async () => {
  const output = create();
  const failed = output.prepare();
  engine.answer(undefined, 'missing asset');
  await expect(failed).rejects.toThrow('missing asset');
  expect(engine.terminate).toHaveBeenCalledOnce();
  await prepare(output);
  await output.prepare();
  expect(engine.requests).toEqual([]);
  output.dispose();
});

it('invalidates PCM during inference and stops output while retaining reply IDs', async () => {
  const output = create();
  await prepare(output);
  const ready = vi.fn();
  const started = vi.fn();
  output.addEventListener('audio-ready', ready);
  output.addEventListener('output-start', started);
  const cancelled = output.speak('Фильтры сброшены', { replyId: 'first' });
  await Promise.resolve();
  output.cancel();
  engine.answer({ samples: samples(), sampleRate: 16000 });
  await expect(cancelled).resolves.toEqual({ cancelled: true });
  expect(ready).not.toHaveBeenCalled();
  const active = output.speak('Фильтры сброшены', { replyId: 'second', commandId: 'drv_1' });
  await Promise.resolve();
  engine.answer({ samples: samples(), sampleRate: 16000 });
  await Promise.resolve();
  expect(ready.mock.calls[0][0].detail).toMatchObject({ replyId: 'second', commandId: 'drv_1' });
  const deliver = meter.port.onmessage;
  deliver?.({ data: { contextTime: 1, firstFrame: 1 } });
  await active;
  expect(started).toHaveBeenCalledOnce();
  output.cancel();
  deliver?.({ data: { contextTime: 1, firstFrame: 1 } });
  expect(source.stop).toHaveBeenCalledOnce();
  expect(started).toHaveBeenCalledOnce();
  output.dispose();
});

it('allows only prepared, audible and current replies', () => {
  expect(maySpeakReply(true, true, true, false, 'drv_1', 'drv_1')).toBe(true);
  expect(maySpeakReply(true, false, true, false, 'drv_1', 'drv_1')).toBe(false);
  expect(maySpeakReply(true, true, false, false, 'drv_1', 'drv_1')).toBe(false);
  expect(maySpeakReply(true, true, true, true, 'drv_1', 'drv_1')).toBe(false);
  expect(maySpeakReply(false, true, true, false, 'drv_1', 'drv_1')).toBe(false);
  expect(maySpeakReply(true, true, true, false, 'drv_1', 'drv_2')).toBe(false);
});

it('waits for audio unlock and both engines, and reports a failed Vosk preparation', async () => {
  let acknowledge!: () => void;
  const piper = { unlock: () => Promise.resolve(), prepare: async () => ({ threads: 2 }) };
  const vosk = { prepare: () => new Promise<void>(resolve => { acknowledge = resolve; }), state: 'preparing' };
  const done = vi.fn();
  const pending = prepareVoiceEngines(piper, vosk).then(done);
  await Promise.resolve();
  expect(done).not.toHaveBeenCalled();
  vosk.state = 'ready';
  acknowledge();
  await pending;
  expect(done).toHaveBeenCalledWith({ threads: 2 });
  await expect(prepareVoiceEngines(piper, { ...vosk, state: 'error', prepare: async () => {} }))
    .resolves.toBeUndefined();
});
