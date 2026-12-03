export type SpeechPriority = 'recommendation' | 'notification' | 'reply';

interface SpeechJob {
  priority: SpeechPriority;
  isCurrent: () => boolean;
  play: (isCurrent: () => boolean) => Promise<unknown>;
  stop: () => void;
  onSkip: (reason: string) => void;
  onWait?: () => void;
}

const priorities: SpeechPriority[] = ['reply', 'notification', 'recommendation'];

export class VoicePlaybackQueue {
  private recording = false;
  private active?: SpeechJob;
  private pending = new Map<SpeechPriority, SpeechJob>();

  setRecording(recording: boolean): void {
    this.recording = recording;
    if (recording) this.stopActive('recording-start');
    else this.drain();
  }

  enqueue(job: SpeechJob): void {
    if (!job.isCurrent()) {
      job.onSkip('stale-before-queue');
      return;
    }
    this.pending.get(job.priority)?.onSkip('replaced-in-queue');
    this.pending.set(job.priority, job);
    if (this.recording) job.onWait?.();
    if (this.active && priorities.indexOf(job.priority) < priorities.indexOf(this.active.priority)) {
      this.stopActive('higher-priority');
    }
    this.drain();
  }

  refresh(): void {
    if (this.active && !this.active.isCurrent()) this.stopActive('expired-or-replaced');
    for (const [priority, job] of this.pending) {
      if (job.isCurrent()) continue;
      this.pending.delete(priority);
      job.onSkip('expired-or-replaced');
    }
    this.drain();
  }

  cancel(reason: string): void {
    for (const job of this.pending.values()) job.onSkip(reason);
    this.pending.clear();
    this.stopActive(reason);
  }

  private stopActive(reason: string): void {
    const previous = this.active;
    this.active = undefined;
    if (!previous) return;
    previous.onSkip(reason);
    previous.stop();
  }

  private drain(): void {
    if (this.recording || this.active) return;
    for (const priority of priorities) {
      const job = this.pending.get(priority);
      if (!job) continue;
      this.pending.delete(priority);
      if (!job.isCurrent()) {
        job.onSkip('stale-before-synthesis');
        continue;
      }
      this.active = job;
      void job.play(() => {
        if (this.active !== job) return false;
        if (job.isCurrent()) return true;
        job.onSkip('stale-during-playback-preparation');
        return false;
      }).finally(() => {
        if (this.active !== job) return;
        this.active = undefined;
        this.drain();
      });
      return;
    }
  }
}
