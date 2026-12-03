import type { Model, KaldiRecognizer } from 'vosk-browser';
import { formatRealTs } from '../core/time';
import type { VoiceInput, VoiceInputCallbacks } from './voiceInput';
import workletUrl from './voskCapture.worklet.js?url&no-inline';
import { hasCompleteEndpointHint } from './voskEndpointHint';

export type VoskVoiceState = 'idle' | 'preparing' | 'ready' | 'requesting' | 'listening' | 'processing' | 'error';

type CaptureMessage =
  | { type: 'audio'; samples: Float32Array; lastSpeechFrame: number | null; frame: number }
  | { type: 'meter'; rms: number; peak: number; noise: number | null; silenceMs: number | null; lastSpeechMs: number | null; hint: boolean }
  | { type: 'flushed'; reason: 'pause' | 'manual'; frame: number; speechFrame: number | null };

interface Session {
  id: number;
  recognizer?: KaldiRecognizer;
  stream?: MediaStream;
  context?: AudioContext;
  source?: MediaStreamAudioSourceNode;
  capture?: AudioWorkletNode;
  timer?: ReturnType<typeof setTimeout>;
  lastSpeechAt?: number;
  stoppedAt?: number;
  flushRequestedAt?: number;
  pauseEndpoint?: boolean;
}

const sampleRate = 16000;

export class VoskVoiceInput implements VoiceInput {
  readonly modeName = 'Vosk';
  state: VoskVoiceState = 'idle';
  private model?: Model;
  private preparation?: Promise<void>;
  private endPreparation?: (error?: string, cancelled?: boolean) => void;
  private session?: Session;
  private nextId = 0;

  constructor(
    private callbacks: VoiceInputCallbacks & { onStatus: (status: VoskVoiceState) => void },
    private pauseMs = Number(import.meta.env.VITE_VOSK_PAUSE_MS || 0),
    private adaptive = import.meta.env.VITE_VOSK_ADAPTIVE_ENDPOINT === '1',
  ) {}

  isSupported(): boolean {
    return typeof AudioWorkletNode !== 'undefined' && typeof AudioContext !== 'undefined'
      && Boolean(navigator.mediaDevices?.getUserMedia);
  }

  prepare(): Promise<void> {
    if (this.model?.ready) {
      this.callbacks.onError?.('');
      this.setState('ready');
      return Promise.resolve();
    }
    if (this.preparation) return this.preparation;
    this.callbacks.onError?.('');
    if (!this.isSupported()) {
      this.fail('Нужен браузер с AudioWorklet и доступом к микрофону через HTTPS или localhost.');
      return Promise.resolve();
    }
    this.setState('preparing');
    const startedAt = performance.now();
    const preparation = import('vosk-browser').then(({ Model }) => new Promise<void>((resolve) => {
      if (this.preparation !== preparation) {
        resolve();
        return;
      }
      const url = new URL(import.meta.env.BASE_URL + 'voice-models/vosk-model-small-ru-0.22.tar.gz', location.href);
      const timer = setTimeout(() => finish('Превышено время подготовки Vosk.'), 45000);
      const finish = (error?: string, cancelled = false) => {
        if (this.endPreparation !== finish) return;
        clearTimeout(timer);
        this.endPreparation = undefined;
        this.preparation = undefined;
        if (error || cancelled) {
          this.model?.terminate();
          this.model = undefined;
          if (error) this.fail(error);
        } else {
          performance.measure('buddee.vosk.prepare', { start: startedAt, end: performance.now() });
          this.setState('ready');
        }
        resolve();
      };
      this.endPreparation = finish;
      try {
        const model = new Model(url.href, -1);
        this.model = model;
        model.on('load', (event) => finish(event.event === 'load' && event.result ? undefined : 'Модель Vosk не загрузилась.'));
        model.on('error', () => finish('Не удалось подготовить Vosk. Проверьте наличие локальной модели и повторите попытку.'));
      } catch {
        finish('Не удалось запустить Worker Vosk.');
      }
    })).catch(() => {
      if (this.preparation !== preparation) return;
      this.preparation = undefined;
      this.fail('Не удалось загрузить браузерный модуль Vosk.');
    });
    this.preparation = preparation;
    return preparation;
  }

  async start(): Promise<void> {
    const model = this.model;
    if (!model?.ready || this.session) return;
    const session: Session = { id: ++this.nextId };
    this.session = session;
    this.callbacks.onError?.('');
    this.setState('requesting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      if (this.session !== session) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      session.stream = stream;
      const audioTrack = stream.getAudioTracks()[0];
      if (!audioTrack || audioTrack.readyState === 'ended') throw new Error('microphone unavailable');
      audioTrack.addEventListener('ended', () => this.sessionError(session, 'Микрофон отключён.'), { once: true });
      const context = new AudioContext({ sampleRate });
      session.context = context;
      performance.mark('buddee.voice.capture-open', { detail: {
        captureId: session.id, deviceRate: audioTrack.getSettings?.().sampleRate ?? null,
        contextRate: context.sampleRate, adaptive: this.adaptive,
      } });
      if (context.sampleRate !== sampleRate) throw new Error('unsupported sample rate');
      await context.audioWorklet.addModule(workletUrl);
      if (this.session !== session) return;
      await context.resume();
      if (this.session !== session) return;
      const requestedAt = performance.now();
      const recognizer = new model.KaldiRecognizer(sampleRate);
      session.recognizer = recognizer;
      const node = new AudioWorkletNode(context, 'vosk-capture', {
        channelCount: 1, numberOfOutputs: 0, processorOptions: { pauseMs: this.pauseMs, adaptive: this.adaptive },
      });
      session.capture = node;
      const source = context.createMediaStreamSource(stream);
      session.source = source;
      let confirmed = false;
      const confirmReady = () => {
        if (confirmed) return;
        confirmed = true;
        performance.measure('buddee.vosk.recognizer', { start: requestedAt, end: performance.now(), detail: { sessionId: session.id } });
      };
      recognizer.on('partialresult', (event) => {
        if (this.session !== session || event.event !== 'partialresult') return;
        confirmReady();
        if (this.state === 'listening') {
          const partial = event.result.partial;
          if (this.adaptive) node.port.postMessage({ type: 'endpoint-hint', complete: hasCompleteEndpointHint(partial) });
          this.callbacks.onInterimText?.(partial);
        }
      });
      recognizer.on('result', (event) => {
        if (this.session !== session || event.event !== 'result') return;
        confirmReady();
        const text = event.result.text.trim();
        if (!text && this.state !== 'processing') return;
        this.finalize(session, text);
      });
      recognizer.on('error', () => this.sessionError(session, 'Ошибка распознавания Vosk.'));
      node.onprocessorerror = () => this.sessionError(session, 'Ошибка захвата звука.');
      node.port.onmessage = ({ data }: MessageEvent<CaptureMessage>) => {
        if (this.session !== session) return;
        if (data.type === 'meter') {
          const { rms, peak, noise, silenceMs, lastSpeechMs, hint } = data;
          performance.mark('buddee.voice.capture-meter', { detail: { captureId: session.id, rms, peak, noise, silenceMs, lastSpeechMs, hint } });
          return;
        }
        if (data.type === 'flushed') {
          if (data.reason === 'pause') {
            session.pauseEndpoint = true;
            if (data.speechFrame !== null) {
              const pauseMs = (data.frame - data.speechFrame) / sampleRate * 1000;
              const endpointAt = performance.now() - Math.max(0, context.currentTime - data.frame / sampleRate) * 1000;
              performance.measure('buddee.vosk.pauseWait', {
                start: Math.max(0, endpointAt - pauseMs), end: endpointAt,
                detail: { sessionId: session.id },
              });
            }
            this.setState('processing');
            session.timer ??= setTimeout(() => this.sessionError(session, 'Vosk не завершил распознавание.'), 5000);
          }
          session.flushRequestedAt = performance.now();
          recognizer.retrieveFinalResult();
          return;
        }
        if (data.lastSpeechFrame !== null) {
          session.lastSpeechAt = performance.now() - Math.max(0, context.currentTime - data.lastSpeechFrame / sampleRate) * 1000;
        }
        recognizer.acceptWaveformFloat(data.samples, sampleRate);
      };
      source.connect(node);
      this.setState('listening');
    } catch {
      this.sessionError(session, 'Не удалось запустить микрофон. Проверьте разрешение и подключение устройства.');
    }
  }

  stop(): void {
    const session = this.session;
    if (!session || this.state !== 'listening') return;
    session.stoppedAt = performance.now();
    this.setState('processing');
    session.capture?.port.postMessage('flush');
    session.timer = setTimeout(() => this.sessionError(session, 'Vosk не завершил распознавание.'), 5000);
  }

  cancel(): void {
    if (this.session) this.release(this.session, 'cancel');
  }

  dispose(): void {
    this.cancel();
    this.endPreparation?.(undefined, true);
    this.preparation = undefined;
    this.model?.terminate();
    this.model = undefined;
    this.setState('idle');
  }

  private finalize(session: Session, text: string): void {
    const resultAt = performance.now();
    const detail = { sessionId: session.id, stop: session.stoppedAt !== undefined ? 'manual' : session.pauseEndpoint ? 'pause' : 'automatic' };
    if (session.flushRequestedAt !== undefined) {
      performance.measure('buddee.vosk.flushToResult', { start: session.flushRequestedAt, end: resultAt, detail });
    }
    if (session.lastSpeechAt !== undefined) {
      performance.measure('buddee.vosk.estimatedSpeechEndToFinal', { start: session.lastSpeechAt, end: resultAt, detail });
    }
    if (session.stoppedAt !== undefined) {
      performance.measure('buddee.vosk.manualStopToFinal', { start: session.stoppedAt, end: resultAt, detail });
    }
    this.release(session, detail.stop, Boolean(text));
    if (text) {
      performance.measure('buddee.vosk.finalToCommand', { start: resultAt, end: performance.now(), detail });
      this.callbacks.onFinalText?.(text, formatRealTs(), {
        speechEnd: session.lastSpeechAt, manualStop: session.stoppedAt, final: resultAt,
      });
    } else this.callbacks.onNoSpeech?.();
  }

  private release(session: Session, reason: string, hasFinal = false): void {
    this.session = undefined;
    clearTimeout(session.timer);
    if (session.capture) {
      session.capture.port.onmessage = null;
      session.capture.port.close();
      session.capture.disconnect();
    }
    session.source?.disconnect();
    for (const track of session.stream?.getTracks() ?? []) track.stop();
    if (session.context && session.context.state !== 'closed') void session.context.close();
    session.recognizer?.remove();
    performance.mark('buddee.voice.capture-closed', { detail: { captureId: session.id, reason, hasFinal } });
    this.callbacks.onInterimText?.('');
    this.setState('ready');
  }

  private sessionError(session: Session, message: string): void {
    if (this.session !== session) return;
    this.release(session, 'error');
    this.fail(message);
  }

  private fail(message: string): void {
    this.callbacks.onError?.(message);
    this.setState('error');
  }

  private setState(state: VoskVoiceState): void {
    this.state = state;
    this.callbacks.onStatus(state);
  }
}
