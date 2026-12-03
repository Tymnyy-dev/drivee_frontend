import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PiperSpeechOutput, piperThreads } from './piperSpeechOutput';
import { maySpeakReply } from './voiceReplyPolicy';
import { prepareVoiceEngines } from './prepareVoiceEngines';

let engine: FakeWorker;
let meter: FakeMeter;
let source: FakeSource;
const samples = () => new Float32Array(3200).fill(0.1);

class FakeWorker {
  requests: Array<{ id: number; type: string; text?: string; rate?: number }> = [];
  onmessage?: (event: { data: unknown }) => void;
  terminate = vi.fn();
  constructor() { engine = this; }
  postMessage(message: { id: number; type: string; text?: string; rate?: number }) { this.requests.push(message); }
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
  onended?: () => void;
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

it('rejects audio that expires after synthesis starts, including a late PCM result', async () => {
  const output = create();
  await prepare(output);
  const ready = vi.fn();
  output.addEventListener('audio-ready', ready);
  let current = true;
  const work = output.speak('Новый заказ', { isCurrent: () => current });
  await Promise.resolve();
  current = false;
  engine.answer({ samples: samples(), sampleRate: 16000 });
  await expect(work).resolves.toEqual({ cancelled: true });
  expect(ready).not.toHaveBeenCalled();
  output.dispose();
});

it('holds a queued response until its source actually ends', async () => {
  const output = create();
  await prepare(output);
  const ended = vi.fn();
  const work = output.speak('Новый заказ', { waitForEnd: true }).then(ended);
  await Promise.resolve();
  engine.answer({ samples: samples(), sampleRate: 16000 });
  await Promise.resolve();
  meter.port.onmessage?.({ data: { contextTime: 1, firstFrame: 1 } });
  await Promise.resolve();
  expect(ended).not.toHaveBeenCalled();
  source.onended?.();
  await work;
  expect(ended).toHaveBeenCalledOnce();
  output.dispose();
});

it.each(['before', 'during', 'complete', 'error'])('fires completion only for a fully rendered phrase (%s)', async phase => {
  const output = create();
  await prepare(output);
  const onOutputStart = vi.fn();
  const onOutputComplete = vi.fn();
  const work = output.speak('Тестовая реплика', { onOutputStart, onOutputComplete });
  await Promise.resolve();
  if (phase === 'error') {
    engine.answer(undefined, 'test TTS failure');
    await expect(work).rejects.toThrow('test TTS failure');
  } else {
    engine.answer({ samples: samples(), sampleRate: 16000 });
    await Promise.resolve();
    if (phase !== 'before') meter.port.onmessage?.({ data: { contextTime: 1, firstFrame: 1 } });
    expect(onOutputComplete).not.toHaveBeenCalled();
    if (phase === 'complete') source.onended?.();
    else output.cancel();
    await work;
  }
  expect(onOutputStart).toHaveBeenCalledTimes(phase === 'during' || phase === 'complete' ? 1 : 0);
  expect(onOutputComplete).toHaveBeenCalledTimes(phase === 'complete' ? 1 : 0);
  output.dispose();
});

it.each(['ended', 'cancelled'])('reports audio output only from the meter until the source is %s', async end => {
  const output = create();
  await prepare(output);
  const playback = vi.fn();
  const work = output.speak('Ответ', { onPlaybackChange: playback });
  await Promise.resolve();
  engine.answer({ samples: samples(), sampleRate: 16000 });
  await Promise.resolve();
  expect(source.start).toHaveBeenCalledOnce();
  expect(playback).not.toHaveBeenCalled();
  meter.port.onmessage?.({ data: { contextTime: 1, firstFrame: 1 } });
  await work;
  expect(playback.mock.calls).toEqual([[true]]);
  if (end === 'ended') source.onended?.();
  else output.cancel();
  expect(playback.mock.calls).toEqual([[true], [false]]);
  output.dispose();
});

it('keeps a replacement out of the worker queue until cancelled inference settles', async () => {
  const output = create();
  await prepare(output);
  const old = output.speak('Первый заказ', { waitForEnd: true });
  await Promise.resolve();
  output.cancel();
  const latest = output.speak('Новый заказ', { waitForEnd: true });
  await Promise.resolve();
  expect(engine.requests.map(request => request.text)).toEqual(['Первый заказ']);
  engine.answer({ samples: samples(), sampleRate: 16000 });
  await expect(old).resolves.toEqual({ cancelled: true });
  await vi.waitFor(() => expect(engine.requests.map(request => request.text)).toEqual(['Новый заказ']));
  output.cancel();
  engine.answer({ samples: samples(), sampleRate: 16000 });
  await expect(latest).resolves.toEqual({ cancelled: true });
  output.dispose();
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

it('uses the user-triggered resume to recover a suspended AudioContext', async () => {
  const resume = vi.fn();
  vi.stubGlobal('AudioContext', class {
    state = 'suspended';
    audioWorklet = { addModule: vi.fn(async () => {}) };
    resume = async () => { resume(); this.state = 'running'; };
    close = async () => {};
  });
  const output = create();
  await output.unlock();
  expect(resume).toHaveBeenCalledOnce();
  output.dispose();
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

it('sends the rate per message and keeps equal text separate in the PCM cache', async () => {
  const output = create();
  try {
    await prepare(output);
    for (const [rate, expectedHits] of [[1, 0], [1.35, 0], [1.35, 1], [1, 1]] as const) {
      const work = output.speak('Принято.', { rate });
      await Promise.resolve();
      expect(engine.requests).toHaveLength(1 - expectedHits);
      if (!expectedHits) {
        expect(engine.requests[0]).toMatchObject({ text: 'Принято.', rate });
        engine.answer({ samples: samples(), sampleRate: 16000 });
        await Promise.resolve();
      }
      meter.port.onmessage?.({ data: { contextTime: 1, firstFrame: 1 } });
      const result = await work;
      expect(result).toMatchObject({ cacheHits: expectedHits });
    }
  } finally {
    output.dispose();
  }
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
