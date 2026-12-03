export function piperThreads(requested: string | undefined, isolated: boolean): number;
export type PiperSpeechRate = 1 | 1.15 | 1.25 | 1.35 | 1.5;
export const piperSpeechRates: readonly PiperSpeechRate[];

export class PiperSpeechOutput extends EventTarget {
  constructor(options?: { engineUrl?: URL; meterUrl?: URL; threads?: number });
  prepare(): Promise<{ threads: number; modelReadyMs: number; readyMs: number }>;
  unlock(): Promise<unknown>;
  speak(text: string, options?: { replyId?: string; commandId?: string; split?: boolean; quiet?: boolean;
    isCurrent?: () => boolean; onOutputStart?: (graphAt: number) => void; onOutputComplete?: () => void;
    onPlaybackChange?: (playing: boolean) => void;
    waitForEnd?: boolean; rate?: PiperSpeechRate }): Promise<unknown>;
  cancel(): void;
  dispose(): void;
}
