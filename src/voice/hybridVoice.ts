export type RecognitionMode = 'auto' | 'whisper' | 'vosk';
export type RecognitionEngine = 'whisper' | 'vosk';
export type VoiceActivity = 'idle' | 'setup' | 'listening' | 'processing' | 'reply' | 'no-speech';

export interface VoiceControl {
  label: string;
  statusText: string;
  disabled: boolean;
  canPrepare: boolean;
}

export function selectRecognitionEngine(mode: RecognitionMode, server: boolean,
  audioChannelReady: boolean, opusAvailable: boolean, preferFallback: boolean): RecognitionEngine | null {
  if (!server || mode === 'vosk') return 'vosk';
  const canTryWhisper = audioChannelReady && opusAvailable;
  if (mode === 'whisper') return canTryWhisper ? 'whisper' : null;
  return canTryWhisper && !preferFallback ? 'whisper' : 'vosk';
}

export interface VoiceTurn {
  id: string;
  engine: RecognitionEngine;
}

export class VoiceTurnOwner {
  private turn?: VoiceTurn;
  private consumed = false;

  get current(): VoiceTurn | undefined { return this.turn; }

  begin(id: string, engine: RecognitionEngine): VoiceTurn | undefined {
    if (this.turn) return;
    this.consumed = false;
    return this.turn = { id, engine };
  }

  consume(turn: VoiceTurn, engine: RecognitionEngine): boolean {
    if (this.turn !== turn || turn.engine !== engine || this.consumed) return false;
    this.consumed = true;
    return true;
  }

  clear(turn = this.turn): void {
    if (this.turn === turn) this.turn = undefined;
  }
}
import type { LogEntry } from '../types/simulator';
import type { WhisperAudioState } from './whisperAudioSession';


export function whisperTranscriptEntry(owner: VoiceTurnOwner, turn: VoiceTurn,
  state: WhisperAudioState, realTs: string): LogEntry | undefined {
  if (state.phase !== 'transcribed' || !owner.consume(turn, 'whisper')) return;
  return { ts: state.ts, text: state.transcript.text, real_ts: realTs,
    speaker: 'driver', order_id: null, action: 'command', bid: null };
}
