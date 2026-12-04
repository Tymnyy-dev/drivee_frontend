import type { KaldiRecognizer, Model } from 'vosk-browser';
import { PiperSpeechOutput } from '../voice/piperSpeechOutput.js';
import workletUrl from './replayCapture.worklet.js?url&no-inline';
import { commandGrammar, confirmationGrammar, startsWithWakeWord, stripWakeWord } from './commands';
import { audioSampleRate, encodeRecording, opusSupported } from './opusEncoder';
import type { VoiceReply } from './replayAudio';

export type ListeningStatus = 'loading' | 'listening' | 'recording' | 'recognizing';

export interface VoiceListener {
  status(value: ListeningStatus): void;
  partial(text: string): void;
  /** A complete command recognized locally, without the wake word. */
  command(text: string): void;
  reply(reply: VoiceReply): Promise<void>;
  requestError(reason?: string): void;
  captureError(error: unknown): void;
}

/** Uploads an encoded recording; rejects with an `Error` whose message is the backend code. */
export type VoiceUpload = (body: Uint8Array) => Promise<VoiceReply>;

/** Microphone and audio context obtained inside the user's click. */
export interface VoiceInput {
  microphone: Promise<MediaStream>;
  context: AudioContext;
  close(): void;
}

const sampleRate = audioSampleRate;
/** Fastest Piper rate (see piperSpeechRates): the assistant's replies stay short. */
const speechRate = 1.5;
/** Silence after speech that ends a request. */
const silenceTail = 0.6;
/** The backend rejects recordings longer than 15 s. */
const maxRequestSeconds = 14;
/** Audio kept before the wake word was recognized, so the first words are not lost. */
const wakeMargin = 0.2;
const minSpeechEnergy = 1e-4;
const maxSpeechEnergy = 3e-3;
const noiseMargin = 4;
const modelLoadTimeoutMs = 180_000;

export function voskModelUrl() {
  return new URL(import.meta.env.BASE_URL + 'voice-models/vosk-model-small-ru-0.22.tar.gz', location.href).href;
}

/** Requests the microphone and opens Web Audio within the driver's click. */
export function prepareVoiceInput(): VoiceInput {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined') {
    throw new Error('Нужен HTTPS или localhost и браузер с доступом к микрофону.');
  }
  const context = new AudioContext();
  void context.resume().catch(() => undefined);
  const microphone = navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  void microphone.catch(() => undefined);
  return {
    microphone, context,
    close() {
      void microphone.then(stream => stream.getTracks().forEach(track => track.stop())).catch(() => undefined);
      void context.close().catch(() => undefined);
    },
  };
}

function resample(input: Float32Array, sourceRate: number) {
  if (sourceRate === sampleRate) return input;
  const ratio = sourceRate / sampleRate;
  const output = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < output.length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.max(start + 1, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    output[i] = sum / (end - start);
  }
  return output;
}

interface RequestAudio { samples: Float32Array; length: number; wakeEnd: number; speechEnd?: number }

/**
 * Port of buddee_web's VoiceSession: Vosk with a command grammar listens for the
 * wake word, then a request is recorded, encoded to Opus and sent to the backend.
 * Replies are spoken with Piper.
 */
export class VoiceSession {
  private vosk?: Model;
  private recognizer?: KaldiRecognizer;
  private stream?: MediaStream;
  private source?: MediaStreamAudioSourceNode;
  private capture?: AudioWorkletNode;
  private context?: AudioContext;
  private piper?: PiperSpeechOutput;
  private piperReady?: Promise<unknown>;
  private listener?: VoiceListener;
  private request?: RequestAudio;
  private recent: Float32Array[] = [];
  private recentLength = 0;
  private confirmationOnly = false;
  private muted = false;
  private transcribing = false;
  private noiseFloor = minSpeechEnergy / noiseMargin;
  private generation = 0;
  private cancelLoad?: () => void;

  constructor(private readonly upload: VoiceUpload) {}

  async start(input: VoiceInput, listener: VoiceListener) {
    const generation = ++this.generation;
    this.listener = listener;
    listener.status('loading');
    this.context = input.context;
    const stream = await input.microphone;
    if (generation !== this.generation) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    this.stream = stream;
    for (const track of stream.getTracks()) {
      track.addEventListener('ended', () => {
        if (generation === this.generation) listener.captureError(new Error('Микрофон отключён.'));
      });
    }
    const context = this.context;
    if (!context.audioWorklet) throw new Error('AudioWorklet недоступен.');
    if (!await opusSupported()) throw new Error('Кодек Opus в браузере недоступен.');
    if (generation !== this.generation) return;
    await Promise.all([context.audioWorklet.addModule(workletUrl), this.loadVosk(generation)]);
    if (generation !== this.generation) return;
    this.source = context.createMediaStreamSource(stream);
    this.capture = new AudioWorkletNode(context, 'buddee-capture', {
      channelCount: 1, channelCountMode: 'explicit', numberOfOutputs: 0,
    });
    this.capture.port.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (data instanceof Float32Array) this.accept(resample(data, context.sampleRate));
    };
    this.capture.onprocessorerror = () => listener.captureError(new Error('Не удалось обработать звук микрофона.'));
    this.source.connect(this.capture);
    this.resumeVosk();
    this.preparePiper();
  }

  private async loadVosk(generation: number) {
    if (this.vosk?.ready) return;
    this.vosk?.terminate();
    this.vosk = undefined;
    const { Model } = await import('vosk-browser');
    if (generation !== this.generation) return;
    const model = new Model(voskModelUrl(), -1);
    this.vosk = model;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        const fail = () => reject(new Error('Модель Vosk не загрузилась. Проверьте локальную модель.'));
        this.cancelLoad = fail;
        timeout = setTimeout(fail, modelLoadTimeoutMs);
        model.on('error', fail);
        model.on('load', event => event.event === 'load' && event.result ? resolve() : fail());
      });
    } finally {
      clearTimeout(timeout);
      if (generation === this.generation) this.cancelLoad = undefined;
    }
  }

  private preparePiper() {
    this.piper ??= new PiperSpeechOutput();
    const piper = this.piper;
    this.piperReady ??= piper.unlock().then(() => piper.prepare());
    void this.piperReady.catch(() => { this.piperReady = undefined; });
  }

  /** While a confirmation is pending only «да»/«нет» phrases are recognized. */
  setConfirmationOnly(value: boolean) {
    if (value === this.confirmationOnly) return;
    this.confirmationOnly = value;
    if (this.recognizer) {
      this.suspendVosk();
      this.resumeVosk();
    }
  }

  private suspendVosk() {
    this.recognizer?.remove();
    this.recognizer = undefined;
    this.recent = [];
    this.recentLength = 0;
  }

  private resumeVosk() {
    if (!this.vosk?.ready || this.muted || this.request || this.transcribing || this.recognizer) return;
    const recognizer = new this.vosk.KaldiRecognizer(
      sampleRate, this.confirmationOnly ? confirmationGrammar : commandGrammar,
    );
    this.recognizer = recognizer;
    recognizer.on('partialresult', message => {
      if (this.recognizer !== recognizer || message.event !== 'partialresult') return;
      this.hear(message.result.partial, false);
    });
    recognizer.on('result', message => {
      if (this.recognizer !== recognizer || message.event !== 'result') return;
      this.hear(message.result.text, true);
    });
    recognizer.on('error', error => {
      if (this.recognizer === recognizer) this.listener?.captureError(error);
    });
    this.listener?.status('listening');
  }

  private hear(text: string, final: boolean) {
    this.listener?.partial(text);
    if (!this.confirmationOnly && startsWithWakeWord(text)) {
      const samples = new Float32Array(22 * sampleRate);
      let length = 0;
      for (const part of this.recent) {
        samples.set(part, length);
        length += part.length;
      }
      this.request = { samples, length, wakeEnd: length };
      if (stripWakeWord(text).replaceAll('[unk]', '').trim()) this.request.speechEnd = length;
      this.suspendVosk();
      this.listener?.status('recording');
    } else if (final && text) {
      this.listener?.command(text);
    }
  }

  private measureEnergy(pcm: Float32Array) {
    let energy = 0;
    for (const sample of pcm) energy += sample * sample;
    return energy / pcm.length;
  }

  /** Follows the quietest recent level, so background noise raises the speech threshold. */
  private trackNoise(pcm: Float32Array) {
    const energy = this.measureEnergy(pcm);
    this.noiseFloor = energy < this.noiseFloor ? energy : this.noiseFloor * 1.002 + 1e-9;
  }

  private speechThreshold() {
    return Math.min(maxSpeechEnergy, Math.max(minSpeechEnergy, this.noiseFloor * noiseMargin));
  }

  private accept(pcm: Float32Array) {
    if (this.muted || this.transcribing || !pcm.length) return;
    const request = this.request;
    if (request) {
      const part = pcm.subarray(0, request.samples.length - request.length);
      request.samples.set(part, request.length);
      request.length += part.length;
      const elapsed = request.length - request.wakeEnd;
      if (elapsed >= sampleRate / 4 && this.measureEnergy(part) > this.speechThreshold()) {
        request.speechEnd = request.length;
      }
      if (request.speechEnd !== undefined &&
          (request.length - request.speechEnd >= silenceTail * sampleRate || elapsed >= maxRequestSeconds * sampleRate)) {
        void this.sendRequest(request);
      } else if (request.speechEnd === undefined && elapsed >= 5 * sampleRate) {
        this.request = undefined;
        this.listener?.partial('');
        this.resumeVosk();
      }
      return;
    }
    if (!this.recognizer) return;
    this.trackNoise(pcm);
    this.recent.push(pcm);
    this.recentLength += pcm.length;
    while (this.recentLength > 2 * sampleRate) this.recentLength -= this.recent.shift()!.length;
    this.recognizer.acceptWaveformFloat(pcm, sampleRate);
  }

  private async sendRequest(request: RequestAudio) {
    const generation = this.generation;
    this.request = undefined;
    this.transcribing = true;
    this.listener?.status('recognizing');
    try {
      const start = Math.max(0, request.wakeEnd - Math.round(wakeMargin * sampleRate));
      const end = Math.min(request.length, request.speechEnd! + sampleRate / 4);
      const { body } = await encodeRecording(request.samples.slice(start, end));
      const endedAt = performance.now();
      const reply = await this.upload(body);
      if (generation !== this.generation) return;
      const text = stripWakeWord(reply.transcript);
      if (text) await this.listener?.reply({ ...reply, transcript: text, endedAt });
      else this.listener?.requestError();
    } catch (error) {
      if (generation !== this.generation) return;
      this.listener?.requestError(error instanceof Error ? error.message : undefined);
    } finally {
      if (generation === this.generation) {
        this.transcribing = false;
        this.listener?.partial('');
        this.resumeVosk();
      }
    }
  }

  /** Speaks a reply; the recognizer is paused meanwhile so the assistant does not hear itself. */
  async speak(text: string, onStart?: (at: number) => void) {
    const generation = this.generation;
    this.preparePiper();
    this.muted = true;
    this.request = undefined;
    this.listener?.partial('');
    this.suspendVosk();
    try {
      await this.piperReady;
      if (generation !== this.generation) return;
      await this.piper!.speak(text, { waitForEnd: true, rate: speechRate, onOutputStart: onStart });
      await new Promise(resolve => setTimeout(resolve, 250));
    } finally {
      if (generation === this.generation) {
        this.muted = false;
        this.resumeVosk();
      }
    }
  }

  close() {
    this.generation++;
    this.listener = undefined;
    this.cancelLoad?.();
    this.cancelLoad = undefined;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = undefined;
    this.source?.disconnect();
    this.source = undefined;
    this.capture?.port.close();
    this.capture = undefined;
    this.suspendVosk();
    this.piper?.cancel();
    this.piper?.dispose();
    this.piper = undefined;
    this.piperReady = undefined;
    this.vosk?.terminate();
    this.vosk = undefined;
    this.request = undefined;
    this.muted = false;
    this.transcribing = false;
    this.confirmationOnly = false;
    void this.context?.close().catch(() => undefined);
    this.context = undefined;
  }
}
