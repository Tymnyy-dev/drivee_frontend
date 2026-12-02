export function piperThreads(requested: string | undefined, isolated: boolean): number;

export class PiperSpeechOutput extends EventTarget {
  constructor(options?: { engineUrl?: URL; meterUrl?: URL; threads?: number });
  prepare(): Promise<{ threads: number; modelReadyMs: number; readyMs: number }>;
  unlock(): Promise<unknown>;
  speak(text: string, options?: { replyId?: string; commandId?: string; split?: boolean; quiet?: boolean }): Promise<unknown>;
  cancel(): void;
  dispose(): void;
}
