import { formatRealTs } from '../core/time';

/**
 * Plays Piper WAV buffers (via AudioContext) or falls back to Web Speech Synthesis,
 * capturing exact `real_ts` when the assistant begins speaking.
 */
export class SpeechOutputController {
  private audioCtx: AudioContext | null = null;
  private activeSource: AudioBufferSourceNode | null = null;

  unlock(): void {
    if (!this.audioCtx && typeof AudioContext !== 'undefined') {
      this.audioCtx = new AudioContext();
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume();
    }
  }

  stopAll(): void {
    if (this.activeSource) {
      try {
        this.activeSource.stop();
      } catch {
        // ignore if already ended
      }
      this.activeSource.disconnect();
      this.activeSource = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  async playWavBuffer(
    wavBuffer: ArrayBuffer,
    onStart: (realTs: string) => void
  ): Promise<void> {
    this.stopAll();
    try {
      this.unlock();
      if (!this.audioCtx) {
        onStart(formatRealTs());
        return;
      }
      const decoded = await this.audioCtx.decodeAudioData(wavBuffer.slice(0));
      const source = this.audioCtx.createBufferSource();
      source.buffer = decoded;
      source.connect(this.audioCtx.destination);
      source.onended = () => {
        if (this.activeSource === source) {
          this.activeSource = null;
        }
      };
      this.activeSource = source;
      onStart(formatRealTs());
      source.start(0);
    } catch {
      onStart(formatRealTs());
    }
  }

  speakWithSynthesis(text: string, onStart: (realTs: string) => void): void {
    this.stopAll();
    if (
      typeof window === 'undefined' ||
      !('speechSynthesis' in window) ||
      typeof SpeechSynthesisUtterance === 'undefined'
    ) {
      onStart(formatRealTs());
      return;
    }

    let started = false;
    const markStarted = () => {
      if (started) return;
      started = true;
      onStart(formatRealTs());
    };

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'ru-RU';
    utterance.rate = 1.08;

    // MDN SpeechSynthesisUtterance "start" event fires when utterance actually begins playback
    utterance.addEventListener('start', markStarted);
    utterance.addEventListener('error', markStarted);

    // Safety fallback if browser blocks autoplay without audio focus
    const fallbackTimer = window.setTimeout(markStarted, 350);
    utterance.addEventListener('start', () => window.clearTimeout(fallbackTimer), { once: true });

    window.speechSynthesis.speak(utterance);
  }
}
