import { expect, it } from 'vitest';
import source from './voskCapture.worklet.js?raw';

function capture(pauseMs: number, adaptive = false) {
  type Captured = { type: string; samples?: Float32Array; reason?: string };
  const events: Captured[] = [];
  const clock = { frame: 0 };
  const create = new Function('AudioWorkletProcessor', 'sampleRate', 'clock', 'registerProcessor',
    source.replaceAll('currentFrame', 'clock.frame') + '\nreturn VoskCapture;');
  const Capture = create(class {
    port = { onmessage: null, postMessage: (event: Captured) => events.push(event) };
  }, 16000, clock, () => {});
  const node = new Capture({ processorOptions: { pauseMs, adaptive } });
  return {
    events,
    feed(value: number, blocks: number) {
      for (let i = 0; i < blocks; i++) {
        node.process([[new Float32Array(128).fill(value)]]);
        clock.frame += 128;
      }
    },
    stop: () => node.port.onmessage({ data: 'flush' }),
    hint: (complete: boolean) => node.port.onmessage({ data: { type: 'endpoint-hint', complete } }),
  };
}

it('retains an internal pause and flushes the remaining samples before signalling the endpoint', () => {
  const input = capture(250);
  input.feed(.1, 25);
  input.feed(0, 15);
  expect(input.events.some(event => event.type === 'flushed')).toBe(false);
  input.feed(.1, 25);
  input.feed(0, 45);
  expect(input.events.at(-1)).toMatchObject({ type: 'flushed', reason: 'pause' });
  const samples = input.events.flatMap(event => event.samples ? Array.from(event.samples) : []);
  expect(samples.filter(sample => sample > 0)).toHaveLength(50 * 128);
  input.stop();
  expect(input.events.filter(event => event.type === 'flushed')).toHaveLength(1);
});

it('waits through an incomplete command and holds soft speech against an adapted floor', () => {
  const input = capture(0, true);
  input.feed(.009, 90);
  input.feed(.08, 25);
  input.hint(false);
  input.feed(.009, 55);
  expect(input.events.some(event => event.type === 'flushed')).toBe(false);
  input.feed(.08, 8);
  input.hint(true);
  input.feed(.017, 50);
  expect(input.events.some(event => event.type === 'flushed')).toBe(false);
  input.feed(.009, 55);
  expect(input.events.at(-1)).toMatchObject({ type: 'flushed', reason: 'pause' });
  expect(input.events.at(-2)?.samples).toBeInstanceOf(Float32Array);
});

it('invalidates an old completion hint when speech resumes after an internal pause', () => {
  const input = capture(0, true);
  input.feed(.07, 20);
  input.hint(true);
  input.feed(0, 22);
  input.feed(.06, 10);
  input.feed(0, 60);
  expect(input.events.some(event => event.type === 'flushed')).toBe(false);
  input.stop();
  expect(input.events.at(-1)).toMatchObject({ type: 'flushed', reason: 'manual' });
});

it('supports manual flushing and leaves early pause detection disabled with zero', () => {
  const input = capture(0);
  input.feed(.1, 23);
  input.feed(0, 100);
  expect(input.events.some(event => event.type === 'flushed')).toBe(false);
  input.stop();
  expect(input.events.at(-2)?.samples?.length).toBe(384);
  expect(input.events.at(-1)).toMatchObject({ type: 'flushed', reason: 'manual' });
});

it.each(['short', 'long', 'internal pause', 'noise'] as const)(
  'compares production endpoint profiles on identical synthetic quanta: %s', scenario => {
    const native = capture(0);
    const adaptive = capture(0, true);
    for (const input of [native, adaptive]) {
      input.feed(.006, 35);
      input.feed(.08, scenario === 'long' ? 130 : 26);
      if (scenario === 'internal pause') {
        input.hint(true);
        input.feed(0, 37); // 296 ms, less than adaptive silence gate
        expect(input.events.some(event => event.type === 'flushed')).toBe(false);
        input.feed(.07, 30);
      }
      input.hint(true);
      input.feed(scenario === 'noise' ? .025 : 0, 80);
      expect(input.events.some(event => event.type === 'meter' && !event.samples)).toBe(true);
    }
    expect(native.events.some(event => event.type === 'flushed')).toBe(false);
    expect(adaptive.events.some(event => event.type === 'flushed')).toBe(scenario !== 'noise');
    for (const input of [native, adaptive]) {
      input.stop();
      expect(input.events.filter(event => event.type === 'flushed')).toHaveLength(1);
    }
  },
);
