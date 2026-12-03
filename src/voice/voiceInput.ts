import { formatRealTs } from '../core/time';

export interface VoiceTiming {
  speechEnd?: number;
  manualStop?: number;
  final: number;
}

export interface VoiceInputCallbacks {
  onInterimText?: (text: string) => void;
  onFinalText?: (text: string, realTs: string, timing?: VoiceTiming) => void;
  onNoSpeech?: () => void;
  onPcmChunk?: (chunk: ArrayBuffer) => void;
  onAudioStart?: () => void;
  onAudioEnd?: (realTs: string) => void;
  onError?: (message: string) => void;
  onStateChange?: (listening: boolean) => void;
}

export interface VoiceInput {
  readonly modeName: string;
  isSupported(): boolean;
  start(): Promise<void>;
  stop(): void;
  cancel(): void;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

/**
 * Browser Web Speech API implementation of VoiceInput (fallback / Mock mode).
 * Supports MDN `processLocally` flag for on-device recognition when available.
 */
export class WebSpeechVoiceInput implements VoiceInput {
  readonly modeName = 'Web Speech API';
  private recognition: SpeechRecognitionLike | null = null;
  private callbacks: VoiceInputCallbacks;
  private processLocally: boolean;
  private active = false;

  constructor(callbacks: VoiceInputCallbacks, processLocally = false) {
    this.callbacks = callbacks;
    this.processLocally = processLocally;
  }

  isSupported(): boolean {
    return getSpeechRecognitionCtor() !== null;
  }

  async start(): Promise<void> {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      this.callbacks.onError?.('Web Speech API не поддерживается в этом браузере');
      return;
    }
    this.cancel();

    const recognition = new Ctor();
    recognition.lang = 'ru-RU';
    recognition.continuous = false;
    recognition.interimResults = true;
    if (this.processLocally && 'processLocally' in recognition) {
      recognition.processLocally = true;
    }

    let emittedFinal = false;

    recognition.onresult = (event) => {
      let interim = '';
      let finalText = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const txt = res[0]?.transcript ?? '';
        if (res.isFinal) {
          finalText += txt;
        } else {
          interim += txt;
        }
      }
      if (interim) {
        this.callbacks.onInterimText?.(interim.trim());
      }
      if (finalText.trim()) {
        emittedFinal = true;
        this.callbacks.onInterimText?.('');
        this.callbacks.onFinalText?.(finalText.trim(), formatRealTs());
      }
    };

    recognition.onerror = (e) => {
      this.active = false;
      this.callbacks.onStateChange?.(false);
      if (e.error !== 'aborted' && e.error !== 'no-speech') {
        this.callbacks.onError?.(`Ошибка распознавания речи: ${e.error}`);
      }
    };

    recognition.onend = () => {
      this.active = false;
      this.callbacks.onStateChange?.(false);
      if (!emittedFinal) {
        this.callbacks.onInterimText?.('');
      }
    };

    this.recognition = recognition;
    this.active = true;
    this.callbacks.onStateChange?.(true);
    recognition.start();
  }

  stop(): void {
    if (this.recognition && this.active) {
      this.recognition.stop();
    }
  }

  cancel(): void {
    if (this.recognition) {
      try {
        this.recognition.abort();
      } catch {
        // ignore abort errors
      }
      this.recognition = null;
    }
    this.active = false;
    this.callbacks.onStateChange?.(false);
  }
}

/**
 * Downsamples Float32 audio from AudioContext sampleRate to 16000 Hz Int16 PCM mono for Vosk.
 */
function downsampleToInt16Pcm(input: Float32Array, inputRate: number, targetRate = 16000): ArrayBuffer {
  if (inputRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out.buffer;
  }
  const ratio = inputRate / targetRate;
  const newLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Int16Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < newLength) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < input.length; i++) {
      accum += input[i];
      count++;
    }
    const sample = count > 0 ? accum / count : 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[offsetResult] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return out.buffer;
}

/**
 * Microphone PCM 16kHz mono streamer for backend Vosk over WebSocket.
 */
export class VoskPcmVoiceInput implements VoiceInput {
  readonly modeName = 'Vosk PCM Stream (16kHz)';
  private callbacks: VoiceInputCallbacks;
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private active = false;

  constructor(callbacks: VoiceInputCallbacks) {
    this.callbacks = callbacks;
  }

  isSupported(): boolean {
    return Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  async start(): Promise<void> {
    if (!this.isSupported()) {
      this.callbacks.onError?.(
        'Микрофон недоступен. На телефоне откройте страницу по HTTPS (или localhost).'
      );
      return;
    }

    this.cleanupAudioNodes();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      const audioCtx = new AudioContext();
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }
      const source = audioCtx.createMediaStreamSource(stream);
      const processor = audioCtx.createScriptProcessor(4096, 1, 1);

      processor.onaudioprocess = (ev) => {
        if (!this.active) return;
        const floatData = ev.inputBuffer.getChannelData(0);
        const pcmBuffer = downsampleToInt16Pcm(floatData, audioCtx.sampleRate, 16000);
        this.callbacks.onPcmChunk?.(pcmBuffer);
      };

      source.connect(processor);
      processor.connect(audioCtx.destination);

      this.stream = stream;
      this.audioCtx = audioCtx;
      this.source = source;
      this.processor = processor;
      this.active = true;

      this.callbacks.onAudioStart?.();
      this.callbacks.onStateChange?.(true);
    } catch (err) {
      this.cleanupAudioNodes();
      const msg = err instanceof Error ? err.message : 'Нет доступа к микрофону';
      this.callbacks.onError?.(`Микрофон не запущен: ${msg}`);
    }
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.cleanupAudioNodes();
    this.callbacks.onStateChange?.(false);
    this.callbacks.onAudioEnd?.(formatRealTs());
  }

  cancel(): void {
    const wasActive = this.active;
    this.active = false;
    this.cleanupAudioNodes();
    this.callbacks.onStateChange?.(false);
    if (wasActive) {
      this.callbacks.onInterimText?.('');
    }
  }

  private cleanupAudioNodes(): void {
    if (this.processor) {
      this.processor.disconnect();
      this.processor.onaudioprocess = null;
      this.processor = null;
    }
    if (this.source) {
      this.source.disconnect();
      this.source = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close();
      this.audioCtx = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
  }
}
