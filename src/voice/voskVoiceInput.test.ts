import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoskVoiceInput } from './voskVoiceInput';

const mocks = vi.hoisted(() => ({
  modelEvents: new Map<string, (event: unknown) => void>(),
  recognizers: [] as FakeRecognizer[],
  terminate: vi.fn(),
}));

class FakeRecognizer {
  handlers = new Map<string, (event: unknown) => void>();
  on = (name: string, fn: (event: unknown) => void) => this.handlers.set(name, fn);
  acceptWaveformFloat = vi.fn();
  retrieveFinalResult = vi.fn();
  remove = vi.fn();
  emit(text: string) {
    this.handlers.get('result')?.({ event: 'result', result: { text } });
  }
}

vi.mock('vosk-browser', () => ({
  Model: class {
    ready = true;
    on = (name: string, fn: (event: unknown) => void) => mocks.modelEvents.set(name, fn);
    terminate = mocks.terminate;
    get KaldiRecognizer() {
      return class extends FakeRecognizer {
        constructor() {
          super();
          mocks.recognizers.push(this);
        }
      };
    }
  },
}));

const stop = vi.fn();
const close = vi.fn(async () => {});
const disconnect = vi.fn();
const portClose = vi.fn();
const postMessage = vi.fn();
const track = Object.assign(new EventTarget(), { stop, readyState: 'live' });
const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
const getUserMedia = vi.fn(async () => stream);
const port = { close: portClose, postMessage, onmessage: null as ((event: { data: unknown }) => void) | null };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.modelEvents.clear();
  mocks.recognizers.length = 0;
  vi.stubGlobal('location', { href: 'https://localhost/' });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('AudioContext', class {
    sampleRate = 16000;
    currentTime = 0;
    audioWorklet = { addModule: vi.fn(async () => {}) };
    resume = vi.fn(async () => {});
    close = close;
    createMediaStreamSource = () => ({ connect: vi.fn(), disconnect });
  });
  vi.stubGlobal('AudioWorkletNode', class {
    port = port;
    disconnect = disconnect;
  });
});
afterEach(() => vi.unstubAllGlobals());

function setup() {
  const onStatus = vi.fn();
  const onError = vi.fn();
  const onInterimText = vi.fn();
  const onFinalText = vi.fn();
  const onNoSpeech = vi.fn();
  const input = new VoskVoiceInput({ onStatus, onError, onInterimText, onFinalText, onNoSpeech });
  const prepare = async (success = true) => {
    const pending = input.prepare();
    await vi.waitFor(() => expect(mocks.modelEvents.has('load')).toBe(true));
    mocks.modelEvents.get('load')?.({ event: 'load', result: success });
    await pending;
  };
  return { input, prepare, onStatus, onError, onInterimText, onFinalText, onNoSpeech };
}

describe('VoskVoiceInput with simulated browser and recognizer', () => {
  it('reports a confirmed empty final once without dispatching text', async () => {
    const test = setup();
    await test.prepare();
    await test.input.start();
    const recognizer = mocks.recognizers.at(-1)!;
    recognizer.emit('');
    expect(test.onNoSpeech).not.toHaveBeenCalled();
    test.input.stop();
    recognizer.emit('   ');
    recognizer.emit('');
    expect(test.onNoSpeech).toHaveBeenCalledOnce();
    expect(test.onFinalText).not.toHaveBeenCalled();
    test.input.dispose();
  });
  it('prepares one model and opens a recognizer on demand', async () => {
    const { input, prepare, onStatus } = setup();
    await prepare();
    expect(onStatus.mock.calls).toEqual([['preparing'], ['ready']]);
    expect(getUserMedia).not.toHaveBeenCalled();
    await input.start();
    expect(mocks.recognizers).toHaveLength(1);
    input.dispose();
    expect(mocks.terminate).toHaveBeenCalledOnce();
  });

  it('handles model failure and permits retry', async () => {
    const { input, prepare, onError } = setup();
    await prepare(false);
    expect(input.state).toBe('error');
    expect(onError).toHaveBeenLastCalledWith('Модель Vosk не загрузилась.');
    mocks.modelEvents.clear();
    await prepare();
    expect(input.state).toBe('ready');
    input.dispose();
  });

  it('dispatches a single final despite duplicate and late events, then accepts a new command', async () => {
    const handler = vi.fn();
    const log: string[] = [];
    const { input, prepare, onFinalText, onInterimText } = setup();
    onFinalText.mockImplementation((text: string) => { log.push(text); handler(text); });
    await prepare();
    await input.start();
    const first = mocks.recognizers[0];
    first.handlers.get('partialresult')?.({ event: 'partialresult', result: { partial: 'сбрось' } });
    expect(onInterimText).toHaveBeenCalledWith('сбрось');
    first.emit('сбрось фильтры');
    first.emit('сбрось фильтры');
    await input.start();
    first.emit('запоздалый результат');
    mocks.recognizers[1].emit('исключи зону 37');
    expect(log).toEqual(['сбрось фильтры', 'исключи зону 37']);
    expect(handler).toHaveBeenCalledTimes(2);
    expect(stop).toHaveBeenCalledTimes(2);
    expect(portClose).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(2);
    input.dispose();
  });

  it('flushes the capture before manual finalization and discards the result after cancellation', async () => {
    const { input, prepare, onFinalText } = setup();
    await prepare();
    await input.start();
    const recognizer = mocks.recognizers[0];
    input.stop();
    expect(postMessage).toHaveBeenCalledWith('flush');
    port.onmessage?.({ data: { type: 'flushed' } });
    expect(recognizer.retrieveFinalResult).toHaveBeenCalledOnce();
    input.cancel();
    recognizer.emit('запоздалый результат');
    expect(onFinalText).not.toHaveBeenCalled();
    expect(recognizer.remove).toHaveBeenCalledOnce();
    input.dispose();
  });

  it('releases a microphone granted after cancellation', async () => {
    const { input, prepare } = setup();
    await prepare();
    let grant!: (value: typeof stream) => void;
    getUserMedia.mockImplementationOnce(() => new Promise(resolve => { grant = resolve; }));
    const start = input.start();
    input.cancel();
    grant(stream);
    await start;
    expect(stop).toHaveBeenCalledOnce();
    expect(mocks.recognizers).toHaveLength(0);
    input.dispose();
  });

  it('forwards the final audio buffer before requesting early finalization and ignores duplicate results', async () => {
    const { input, prepare, onFinalText } = setup();
    await prepare();
    await input.start();
    const recognizer = mocks.recognizers[0];
    const samples = new Float32Array(128);
    port.onmessage?.({ data: { type: 'audio', samples, lastSpeechFrame: null, frame: 6400 } });
    port.onmessage?.({ data: { type: 'flushed', reason: 'pause', speechFrame: null, frame: 6400 } });
    expect(input.state).toBe('processing');
    expect(recognizer.acceptWaveformFloat).toHaveBeenCalledWith(samples, 16000);
    expect(recognizer.acceptWaveformFloat.mock.invocationCallOrder[0])
      .toBeLessThan(recognizer.retrieveFinalResult.mock.invocationCallOrder[0]);
    recognizer.emit('сбрось фильтры');
    recognizer.emit('сбрось фильтры');
    expect(onFinalText).toHaveBeenCalledOnce();
    input.dispose();
  });
});
