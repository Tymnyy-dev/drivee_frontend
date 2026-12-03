import {
  audioErrors, encodeAudioRequest, readAudioEnvelope, readAudioLimits, readAudioTranscript,
  type AudioChannel, type AudioChannelListener, type AudioRequest, type AudioTranscript,
} from '../assistant/whisperProtocol';
import { createBrowserOpusEncoder, type OpusEncoderSession } from './browserOpusEncoder';
import { OpusFrameBatcher } from './opusFrames';
import { prepareOpusMicrophone, type OpusMicrophone } from './opusMicrophone';

export type WhisperAudioState =
  | { phase: 'idle' | 'preparing' | 'waiting-start' | 'recording' | 'flushing' | 'waiting-transcript' | 'cancelled' }
  | { phase: 'transcribed'; transcript: AudioTranscript; ts: string }
  | { phase: 'error'; message: string; offerVosk?: boolean; noSpeech?: true }
  | { phase: 'unconfirmed'; message: string };

interface WhisperAudioOptions {
  openChannel: (listener: AudioChannelListener) => AudioChannel;
  currentTs: () => string;
  onState: (state: WhisperAudioState) => void;
  onReply: (reply: NonNullable<ReturnType<typeof readAudioEnvelope>>, raw: string) => void;
  timeZone?: string;
  createEncoder?: typeof createBrowserOpusEncoder;
  prepareMicrophone?: typeof prepareOpusMicrophone;
}

const startTimeoutMs = 5000;
const flushTimeoutMs = 5000;
const transcriptTimeoutMs = 30_000;
const unconfirmedMessage = 'Результат команды не подтверждён.';

/** One recording on the current authenticated socket. An instance is never reused after reconnect. */
export class WhisperAudioSession {
  private snapshot: WhisperAudioState = { phase: 'idle' };
  private channel?: AudioChannel;
  private microphone?: OpusMicrophone;
  private encoder?: OpusEncoderSession;
  private batcher?: OpusFrameBatcher;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly cancellation = new AbortController();
  private readonly startId = `audio-start-${crypto.randomUUID()}`;
  private readonly endId = `audio-end-${crypto.randomUUID()}`;
  private startSent = false;
  private endTs = '';
  private samplesRemaining = 0;

  constructor(private readonly options: WhisperAudioOptions) {}

  get state(): WhisperAudioState {
    return this.snapshot;
  }

  async start(): Promise<void> {
    if (this.state.phase !== 'idle') return;
    this.update({ phase: 'preparing' });
    if (this.cancellation.signal.aborted) return;
    try {
      this.channel = this.options.openChannel({
        message: raw => this.receive(raw),
        disconnected: () => this.disconnected(),
      });
      const createEncoder = this.options.createEncoder ?? createBrowserOpusEncoder;
      let encoder: OpusEncoderSession;
      try {
        encoder = await createEncoder(packet => this.addPacket(packet),
          () => this.fail('Не удалось закодировать аудио.', true));
      } catch {
        this.fail('Браузер не поддерживает совместимое кодирование Opus.', true);
        return;
      }
      if (this.cancellation.signal.aborted) {
        encoder.close();
        return;
      }
      this.encoder = encoder;
      const prepareMicrophone = this.options.prepareMicrophone ?? prepareOpusMicrophone;
      const microphone = await prepareMicrophone(encoder.sampleRate, samples => this.encode(samples),
        message => this.fail(message), this.cancellation.signal);
      if (this.cancellation.signal.aborted) {
        microphone.close();
        return;
      }
      this.microphone = microphone;
      const request: AudioRequest = {
        type: 'audio_start',
        payload: { codec: 'opus', sample_rate: 16000, time_zone: this.options.timeZone },
      };
      const frame = encodeAudioRequest(request, this.startId, this.options.currentTs());
      this.update({ phase: 'waiting-start' });
      if (this.cancellation.signal.aborted) return;
      this.timer = setTimeout(() => this.fail('Сервер не подтвердил начало записи.', true), startTimeoutMs);
      this.startSent = true;
      this.channel.send(frame);
    } catch (error) {
      this.fail(error instanceof Error ? error.message : 'Не удалось начать запись.');
    }
  }

  async stop(): Promise<void> {
    if (this.state.phase !== 'recording') return;
    this.update({ phase: 'flushing' });
    if (this.cancellation.signal.aborted) return;
    this.timer = setTimeout(() => this.fail('Истекло время подготовки последнего аудиокадра.'), flushTimeoutMs);
    try {
      await this.microphone?.flush();
      if (this.cancellation.signal.aborted) return;
      this.microphone?.close();
      await this.encoder?.flush();
      if (this.cancellation.signal.aborted) return;
      this.encoder?.close();
      this.batcher?.flush();
      const lastSequence = this.batcher?.lastSequence ?? -1;
      if (lastSequence < 0) {
        this.fail('Запись пуста.');
        return;
      }
      this.endTs = this.options.currentTs();
      const frame = encodeAudioRequest({ type: 'audio_end', payload: { last_seq: lastSequence } },
        this.endId, this.endTs);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.end({ phase: 'unconfirmed', message: unconfirmedMessage }), transcriptTimeoutMs);
      this.update({ phase: 'waiting-transcript' });
      if (!this.cancellation.signal.aborted) this.channel?.send(frame);
    } catch {
      if (this.afterEnd()) this.end({ phase: 'unconfirmed', message: unconfirmedMessage });
      else this.fail('Не удалось завершить передачу аудио.');
    }
  }

  cancel(): boolean {
    if (this.afterEnd() || this.cancellation.signal.aborted) return false;
    this.sendCancel();
    this.end({ phase: 'cancelled' });
    return true;
  }

  /** Releases the reply subscription. Server replies have no documented end-of-response frame. */
  dispose(): void {
    if (this.state.phase === 'transcribed') this.cleanup();
    else if (this.afterEnd()) this.end({ phase: 'unconfirmed', message: unconfirmedMessage });
    else this.cancel();
  }

  private afterEnd(): boolean {
    return this.state.phase === 'waiting-transcript' || this.state.phase === 'transcribed';
  }

  private disconnected(): void {
    if (this.afterEnd()) this.end({ phase: 'unconfirmed', message: unconfirmedMessage });
    else this.end({ phase: 'error', message: 'Соединение потеряно до завершения записи.' });
  }

  private receive(raw: string): boolean {
    const reply = readAudioEnvelope(raw);
    if (!reply) return false;
    if (reply.type === 'audio_started') {
      if (this.state.phase === 'waiting-start' && reply.id === this.startId) {
        const limits = readAudioLimits(reply.payload);
        const completeFrames = limits ? Math.floor(limits.max_seconds * 50) - 1 : 0;
        if (!limits || completeFrames < 1 || !this.encoder) {
          this.fail('Сервер вернул некорректные лимиты аудио.', true);
        }
        else {
          clearTimeout(this.timer);
          // Reserve one 20 ms packet for the observed Chromium encoder tail.
          this.samplesRemaining = completeFrames * this.encoder.sampleRate / 50;
          this.batcher = new OpusFrameBatcher(limits.max_bytes, limits.max_seconds * 1000, frame => {
            if (!this.channel) throw new Error('Аудиоканал закрыт.');
            this.channel.send(frame);
          });
          this.update({ phase: 'recording' });
          try { this.microphone?.start(); } catch { this.fail('Не удалось запустить микрофон.'); }
        }
      }
      return true;
    }
    if (reply.type === 'transcript') {
      if (this.state.phase === 'waiting-transcript' && reply.id === this.endId) {
        const transcript = readAudioTranscript(reply.payload);
        if (transcript) {
          clearTimeout(this.timer);
          this.update({ phase: 'transcribed', transcript, ts: this.endTs });
        }
      }
      return true;
    }
    if (reply.type === 'error') {
      const code = reply.payload.code;
      const audioError = typeof code === 'string' && Object.hasOwn(audioErrors, code)
        ? audioErrors[code as keyof typeof audioErrors] : undefined;
      if (this.state.phase === 'waiting-transcript' && reply.id === this.endId && audioError) {
        this.end(code === 'audio_empty' ? { phase: 'error', message: audioError, noSpeech: true }
          : { phase: 'error', message: audioError });
        return true;
      }
      if (this.afterEnd() && reply.id === this.endId) {
        this.end({ phase: 'unconfirmed', message: unconfirmedMessage });
        return true;
      }
      if (reply.id === this.startId ||
          (!reply.id && audioError && ['recording', 'flushing'].includes(this.state.phase))) {
        this.fail(audioError ?? 'Сервер отклонил начало записи.', this.state.phase === 'waiting-start');
        return true;
      }
      if (audioError) return true;
    }
    if (reply.id !== this.endId || !this.afterEnd()) return false;
    this.options.onReply(reply, raw);
    return true;
  }

  private encode(samples: Float32Array): void {
    if (this.state.phase !== 'recording' && this.state.phase !== 'flushing') return;
    const count = Math.min(samples.length, this.samplesRemaining);
    if (!count) return;
    try {
      this.samplesRemaining -= count;
      this.encoder?.encode(samples.subarray(0, count));
      if (!this.samplesRemaining && this.state.phase === 'recording') void this.stop();
    } catch { this.fail('Не удалось закодировать аудио.'); }
  }

  private addPacket(packet: Uint8Array): void {
    if (this.state.phase !== 'recording' && this.state.phase !== 'flushing') return;
    try { this.batcher?.push(packet); } catch (error) {
      this.fail(error instanceof Error ? error.message : 'Не удалось отправить аудио.');
    }
  }

  private sendCancel(): void {
    if (!this.startSent) return;
    this.startSent = false;
    try {
      this.channel?.send(encodeAudioRequest({ type: 'audio_cancel', payload: {} },
        `audio-cancel-${crypto.randomUUID()}`, this.options.currentTs()));
    } catch {
      // A closed or congested channel cannot confirm cancellation.
    }
  }

  private fail(message: string, offerVosk = false): void {
    if (this.cancellation.signal.aborted || this.afterEnd()) return;
    this.sendCancel();
    this.end({ phase: 'error', message, ...(offerVosk ? { offerVosk: true } : {}) });
  }

  private end(state: WhisperAudioState): void {
    if (this.cancellation.signal.aborted) return;
    this.cleanup();
    this.update(state);
  }

  private cleanup(): void {
    clearTimeout(this.timer);
    this.channel?.close();
    this.channel = undefined;
    this.cancellation.abort();
    this.microphone?.close();
    this.encoder?.close();
    this.batcher = undefined;
  }

  private update(state: WhisperAudioState): void {
    this.snapshot = state;
    this.options.onState(state);
  }
}
