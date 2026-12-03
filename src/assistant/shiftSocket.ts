import { driverProtocol } from './wsConfig';

export type WsConnectionStatus = 'disconnected' | 'connecting' | 'restoring' | 'connected' |
  'reconnecting' | 'error' | 'auth-error' | 'handshake-error';

const CONNECT_TIMEOUT_MS = 10_000;
const STABLE_CONNECTION_MS = 30_000;
const MAX_DELAY_MS = 30_000;
const MAX_BACKOFF_STEP = 5;
const audioBufferLimit = 64 * 1024;

export function reconnectDelayMs(step: number, random: number): number {
  const base = 1_000 * 2 ** Math.min(step, MAX_BACKOFF_STEP);
  return Math.min(MAX_DELAY_MS, Math.round(base * (1 + random * 0.1)));
}

type ConnectionRequest = { url: string; prepareRestore: () => string[]; token?: string; verified: boolean };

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

  connect(url: string, prepareRestore: () => string[], token?: string): void {
    this.cancel();
    const request = { url, prepareRestore, token, verified: false };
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

  isDriverReady(): boolean {
    return this.isReady() && this.request?.token !== undefined;
  }

  sendAudio(frame: string | ArrayBuffer): void {
    if (!this.ws || !this.isDriverReady()) throw new Error('Аудиоканал недоступен');
    const bytes = typeof frame === 'string' ? new TextEncoder().encode(frame).byteLength : frame.byteLength;
    if (this.ws.bufferedAmount + bytes > audioBufferLimit) throw new Error('Очередь WebSocket переполнена');
    this.send(frame);
  }

  send(serialized: string | ArrayBuffer): void {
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
      ws = request.token === undefined
        ? new WebSocket(request.url)
        : new WebSocket(request.url, [driverProtocol, `bearer.${request.token}`]);
    } catch {
      this.cancel();
      this.onStatus('error', 'Не удалось открыть WebSocket. Проверьте адрес и настройки браузера.');
      return;
    }

    this.ws = ws;
    const connectTimer = setTimeout(() => {
      if (this.connectTimer !== connectTimer) return;
      lost('Истекло время подключения к Buddee.');
    }, CONNECT_TIMEOUT_MS);
    this.connectTimer = connectTimer;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.clearConnectTimer();
      if (request.token !== undefined && ws.protocol !== driverProtocol) {
        this.cancel();
        this.onStatus('auth-error', 'Сервер не согласовал подпротокол водителя.');
        return;
      }
      request.verified = true;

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
    const lost = (detail: string) => {
      if (this.request !== request || this.ws !== ws) return;
      if (request.token !== undefined && !request.verified) {
        this.cancel();
        this.onStatus('handshake-error', 'Подключение не подтверждено. Проверьте токен, адрес страницы и сеть.');
        return;
      }
      this.retry(request, ws, detail);
    };
    ws.onclose = () => lost('Связь с Buddee потеряна.');
    ws.onerror = () => lost('Ошибка соединения с Buddee.');
    ws.onmessage = ({ data }) => {
      if (this.ws !== ws || !this.isReady() || typeof data !== 'string') return;
      if (request.token) {
        if (data.includes(request.token)) return;
        if (data.includes('\\u')) {
          try {
            if (JSON.stringify(JSON.parse(data)).includes(request.token)) return;
          } catch {
            // The protocol decoder handles malformed messages without exposing raw input.
          }
        }
      }
      this.onMessage(data);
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

  private sendFrame(ws: WebSocket, serialized: string | ArrayBuffer): void {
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
