import { reconnectDelayMs } from '../assistant/shiftSocket';
import { decodeReplayFrame, watchProtocol, type BroadcastState, type ReplayEvent } from './replayProtocol';
import { toHistoricalFeed, type HistoricalFeed } from './replayFeed';

const stateTimeoutMs = 10_000;
const startTimeoutMs = 20_000;

export interface ReplaySnapshot {
  connection: 'connecting' | 'connected' | 'reconnecting';
  state: BroadcastState | null;
  sequence: number;
  feed: HistoricalFeed | null;
  starting: boolean;
  error: string | null;
}

export const initialReplaySnapshot: ReplaySnapshot = {
  connection: 'connecting', state: null, sequence: 0, feed: null, starting: false, error: null,
};

export function canStartReplay({ connection, state, starting }: ReplaySnapshot): boolean {
  return connection === 'connected' && !starting && Boolean(state?.prepared) &&
    state?.status !== 'running' && state?.status !== 'paused';
}

export class ReplayClient {
  private socket?: WebSocket;
  private active = false;
  private retryStep = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private stateTimer?: ReturnType<typeof setTimeout>;
  private confirmationTimer?: ReturnType<typeof setTimeout>;
  private request?: AbortController;
  private events: ReplayEvent[] = [];
  private snapshot: ReplaySnapshot = initialReplaySnapshot;
  private pendingRun?: { previousId: string | null; driverId: string; shiftId: string; observed: boolean };

  constructor(
    private readonly url: string,
    private readonly onChange: (snapshot: ReplaySnapshot) => void,
  ) {}

  connect(): void {
    if (this.active) return;
    this.active = true;
    this.open();
  }

  disconnect(): void {
    this.active = false;
    this.retireSocket();
    clearTimeout(this.retryTimer);
    clearTimeout(this.confirmationTimer);
    this.request?.abort();
    this.request = undefined;
    this.pendingRun = undefined;
    this.snapshot = { ...this.snapshot, connection: 'connecting', starting: false, error: null };
    this.retryStep = 0;
  }

  async start(): Promise<void> {
    const { state } = this.snapshot;
    const selection = state?.prepared;
    if (!state || !selection || !canStartReplay(this.snapshot)) return;

    const pendingRun = {
      previousId: state.runId, driverId: selection.driverId, shiftId: selection.shiftId, observed: false,
    };
    this.pendingRun = pendingRun;
    const request = new AbortController();
    this.request = request;
    this.update({ starting: true, error: null });
    const timeout = setTimeout(() => request.abort(), startTimeoutMs);
    let failure: string | null = null;
    let conflict = false;
    try {
      const response = await fetch('/api/replay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selectionId: selection.id }),
        credentials: 'omit',
        redirect: 'error',
        signal: request.signal,
      });
      if (response.status === 409) {
        conflict = true;
        failure = 'Выбор смены изменился или прогон уже запущен.';
      } else if (response.status !== 202) {
        failure = 'Запуск не подтверждён. Проверяем состояние сервера.';
      }
    } catch {
      failure = 'Не удалось подтвердить запуск. Проверяем состояние сервера.';
    } finally {
      clearTimeout(timeout);
    }
    if (this.request !== request) return;
    this.request = undefined;

    if (failure && (conflict || !pendingRun.observed)) {
      this.refreshAfterStart(failure);
    } else if (pendingRun.observed) {
      this.finishStart(null);
    } else {
      // The watcher is authoritative. The HTTP ID need not match the broadcast ID.
      this.confirmationTimer = setTimeout(() => {
        this.refreshAfterStart('Сервер принял запрос, но прогон пока не появился.');
      }, stateTimeoutMs);
    }
  }

  private update(patch: Partial<ReplaySnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.onChange(this.snapshot);
  }

  private finishStart(error: string | null): void {
    clearTimeout(this.confirmationTimer);
    this.pendingRun = undefined;
    this.update({ starting: false, error });
  }

  private refreshAfterStart(error: string): void {
    this.pendingRun = undefined;
    this.reconnect();
    this.finishStart(error);
  }

  private open(): void {
    if (!this.active) return;
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url, watchProtocol);
    } catch {
      this.reconnect();
      return;
    }
    this.socket = socket;
    this.stateTimer = setTimeout(() => this.reconnect(), stateTimeoutMs);
    socket.onopen = () => {
      if (this.socket !== socket) return;
      try {
        if (socket.protocol !== watchProtocol) throw new Error('Unexpected replay protocol');
        socket.send(JSON.stringify({
          type: 'watch_replay', runId: this.snapshot.state?.runId ?? null, after: this.events.length,
        }));
      } catch {
        this.reconnect();
      }
    };
    const lost = () => {
      if (this.socket === socket) this.reconnect();
    };
    socket.onerror = lost;
    socket.onclose = lost;
    socket.onmessage = ({ data }) => {
      if (this.socket !== socket) return;
      const frame = decodeReplayFrame(data);
      if (!frame) {
        this.reconnect();
        return;
      }
      if (frame.type === 'broadcast_state') {
        clearTimeout(this.stateTimer);
        const newRun = frame.runId !== this.snapshot.state?.runId;
        if (newRun) this.events = [];
        this.update({
          state: frame, connection: 'connected', sequence: this.events.length,
          feed: newRun ? null : this.snapshot.feed,
        });
        const pending = this.pendingRun;
        if (pending && frame.runId !== null && frame.runId !== pending.previousId &&
            frame.driverId === pending.driverId && frame.shiftId === pending.shiftId) {
          pending.observed = true;
          if (!this.request) this.finishStart(null);
        }
        return;
      }
      if (this.snapshot.connection !== 'connected' || frame.runId !== this.snapshot.state?.runId ||
          frame.sequence > this.events.length + 1) {
        this.reconnect();
        return;
      }
      if (frame.sequence <= this.events.length) return;
      this.events.push(frame);
      this.retryStep = 0;
      this.update({
        sequence: frame.sequence,
        feed: frame.event.type === 'feed_snapshot' ? toHistoricalFeed(frame.event) : this.snapshot.feed,
      });
    };
  }

  private reconnect(): void {
    this.retireSocket();
    clearTimeout(this.retryTimer);
    this.update({ connection: 'reconnecting' });
    const delay = reconnectDelayMs(this.retryStep, Math.random());
    this.retryStep = Math.min(this.retryStep + 1, 5);
    this.retryTimer = setTimeout(() => this.open(), delay);
  }

  private retireSocket(): void {
    clearTimeout(this.stateTimer);
    const socket = this.socket;
    this.socket = undefined;
    if (socket && socket.readyState <= WebSocket.OPEN) socket.close();
  }
}
