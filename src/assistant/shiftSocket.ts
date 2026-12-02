export type WsConnectionStatus = 'disconnected' | 'connecting' | 'restoring' | 'connected' | 'reconnecting' | 'error';

const CONNECT_TIMEOUT_MS = 10_000;
const STABLE_CONNECTION_MS = 30_000;
const MAX_DELAY_MS = 30_000;
const MAX_BACKOFF_STEP = 5;

export function reconnectDelayMs(step: number, random: number): number {
  const base = 1_000 * 2 ** Math.min(step, MAX_BACKOFF_STEP);
  return Math.min(MAX_DELAY_MS, Math.round(base * (1 + random * 0.1)));
}

type ConnectionRequest = { url: string; prepareRestore: () => string[] };

export class ShiftSocket {
  private request: ConnectionRequest | null = null;
  private ws: WebSocket | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private connectTimer: ReturnType<typeof setTimeout> | undefined;
  private backoffStep = 0;
  private readyAt: number | null = null;

  constructor(
    private readonly onStatus: (status: WsConnectionStatus, detail?: string) => void,
    private readonly onMessage: (raw: string) => void,
  ) {}

  connect(url: string, prepareRestore: () => string[]): void {
    this.cancel();
    const request = { url, prepareRestore };
    this.request = request;
    this.onStatus('connecting');
    this.open(request);
  }

  disconnect(): void {
    this.cancel();
    this.onStatus('disconnected');
  }

  isReady(): boolean {
    return this.readyAt !== null && this.ws?.readyState === WebSocket.OPEN;
  }

  send(serialized: string): void {
    const { ws, request } = this;
    if (!ws || !request || !this.isReady()) throw new Error('Соединение недоступно');
    try {
      this.sendFrame(ws, serialized);
    } catch {
      this.retry(request, ws, 'Связь потеряна при отправке. Результат команды неизвестен.');
      throw new Error('Результат отправки неизвестен');
    }
  }

  private open(request: ConnectionRequest): void {
    if (this.request !== request || this.ws) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(request.url);
    } catch {
      this.cancel();
      this.onStatus('error', 'Не удалось открыть WebSocket. Проверьте адрес и настройки браузера.');
      return;
    }

    this.ws = ws;
    const connectTimer = setTimeout(() => {
      if (this.connectTimer !== connectTimer) return;
      this.retry(request, ws, 'Истекло время подключения к Buddee.');
    }, CONNECT_TIMEOUT_MS);
    this.connectTimer = connectTimer;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.clearConnectTimer();

      let frames: string[];
      try {
        frames = request.prepareRestore();
      } catch {
        this.cancel();
        this.onStatus('error', 'Не удалось подготовить снимки смены. Проверьте параметры симуляции.');
        return;
      }
      if (frames.length) this.onStatus('restoring');
      if (this.ws !== ws) return;
      try {
        for (const frame of frames) this.sendFrame(ws, frame);
        if (ws.readyState !== WebSocket.OPEN) throw new Error('WebSocket закрыт');
      } catch {
        this.retry(request, ws, 'Связь потеряна при отправке снимков смены.');
        return;
      }
      this.readyAt = performance.now();
      this.onStatus('connected');
    };
    ws.onclose = () => this.retry(request, ws, 'Связь с Buddee потеряна.');
    ws.onerror = () => this.retry(request, ws, 'Ошибка соединения с Buddee.');
    ws.onmessage = ({ data }) => {
      if (this.ws === ws && this.isReady() && typeof data === 'string') this.onMessage(data);
    };
  }

  private retry(request: ConnectionRequest, ws: WebSocket, detail: string): void {
    if (this.request !== request || this.ws !== ws) return;
    if (this.readyAt !== null && performance.now() - this.readyAt >= STABLE_CONNECTION_MS) {
      this.backoffStep = 0;
    }
    this.retireSocket();
    const delay = reconnectDelayMs(this.backoffStep, Math.random());
    this.backoffStep = Math.min(this.backoffStep + 1, MAX_BACKOFF_STEP);
    const timer = setTimeout(() => {
      if (this.retryTimer !== timer || this.request !== request) return;
      this.retryTimer = undefined;
      this.open(request);
    }, delay);
    this.retryTimer = timer;
    this.onStatus('reconnecting', detail);
  }

  private sendFrame(ws: WebSocket, serialized: string): void {
    if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) throw new Error('WebSocket закрыт');
    ws.send(serialized);
    if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) throw new Error('WebSocket закрыт');
  }

  private cancel(): void {
    this.request = null;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.backoffStep = 0;
    this.retireSocket();
  }

  private clearConnectTimer(): void {
    clearTimeout(this.connectTimer);
    this.connectTimer = undefined;
  }

  private retireSocket(): void {
    this.clearConnectTimer();
    const ws = this.ws;
    this.ws = null;
    this.readyAt = null;
    if (ws && ws.readyState <= WebSocket.OPEN) ws.close();
  }
}
