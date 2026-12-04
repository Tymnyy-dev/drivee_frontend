import { reconnectDelayMs } from '../assistant/shiftSocket';
import { decodeReplayFrame, watchProtocol, type BroadcastState, type ReplayEvent } from './replayProtocol';
import { toHistoricalFeed, type HistoricalFeed } from './replayFeed';
import { sendReplayCommand, type ReplayCommandResult } from './replayCommand';
import { getReplayToken, isReplayTokenValid } from './replayToken';

const tokenMissing = 'Укажите сервисный токен в панели симуляции.';

const offerStatuses: Record<string, string> = {
  invalid_order: 'Заказ не найден в ленте.',
  shift_inactive: 'Смена не идёт.',
  order_unavailable: 'Заказ уже пропал из ленты.',
  already_decided: 'На этот заказ уже есть ответ.',
};

export function commandFailure(result: Extract<ReplayCommandResult, { ok: false }>): string {
  switch (result.reason) {
    case 'rejected': return offerStatuses[result.status] ?? 'Сервер отклонил ответ на заказ.';
    case 'unauthorized': return 'Токен отклонён или адрес страницы не разрешён сервером.';
    case 'not_selected': return 'В симуляторе выбран другой водитель.';
    case 'busy':
    case 'no_selection': return 'Выбор смены изменился или прогон уже запущен.';
    default: return 'Запуск не подтверждён. Проверяем состояние сервера.';
  }
}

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
    const token = getReplayToken();
    if (!isReplayTokenValid(token)) {
      this.pendingRun = undefined;
      this.update({ error: tokenMissing });
      return;
    }
    const request = new AbortController();
    this.request = request;
    this.update({ starting: true, error: null });
    const timeout = setTimeout(() => request.abort(), startTimeoutMs);
    let failure: string | null = null;
    let conflict = false;
    try {
      const result = await sendReplayCommand(this.url, token, 'replay_shift_start', selection.driverId,
        { selection_id: selection.id }, request.signal);
      if (!result.ok) {
        conflict = result.reason === 'busy' || result.reason === 'no_selection';
        failure = commandFailure(result);
        if (result.reason === 'unauthorized' || result.reason === 'not_selected') {
          this.request = undefined;
          this.pendingRun = undefined;
          clearTimeout(timeout);
          this.update({ starting: false, error: failure });
          return;
        }
      }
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

  async end(): Promise<void> {
    const { state } = this.snapshot;
    const driverId = state?.driverId ?? state?.prepared?.driverId;
    if (!driverId || this.snapshot.starting || (state?.status !== 'running' && state?.status !== 'paused')) return;
    const token = getReplayToken();
    if (!isReplayTokenValid(token)) {
      this.update({ error: tokenMissing });
      return;
    }
    this.update({ starting: true, error: null });
    const result = await sendReplayCommand(this.url, token, 'replay_shift_end', driverId, {});
    // The watcher stays authoritative: the new status arrives as broadcast_state.
    this.update({ starting: false, error: result.ok ? null : commandFailure(result) });
  }

  /** Accepts (optionally with a bid) or hides a feed order; resolves to an error text or null. */
  async answer(orderId: string, decision: 'accept' | 'decline', price?: number): Promise<string | null> {
    const { state } = this.snapshot;
    const driverId = state?.driverId ?? state?.prepared?.driverId;
    if (!driverId || (state?.status !== 'running' && state?.status !== 'paused')) return offerStatuses.shift_inactive;
    const token = getReplayToken();
    if (!isReplayTokenValid(token)) return tokenMissing;
    const result = await sendReplayCommand(this.url, token, decision === 'accept' ? 'buddee_accept' : 'buddee_hide',
      driverId, { order_id: orderId, ...(price !== undefined ? { price } : {}) });
    return result.ok ? null : commandFailure(result);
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
          // A new run, or a finished one, leaves no feed behind.
          feed: newRun || frame.status === 'done' || frame.status === 'stopped' ? null : this.snapshot.feed,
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
        feed: frame.event.type === 'feed_snapshot' ? toHistoricalFeed(frame.event)
          : frame.event.type === 'shift_end' ? null : this.snapshot.feed,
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
