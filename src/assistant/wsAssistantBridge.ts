import type { AssistantApi, AssistantBusEvent, AssistantPlugin } from '../types/simulator';
import type { ClientWsMessage, DriverEconomics } from '../types/ws';
import { encodeShiftMessage, makeShiftMessage, shiftEconomics, shiftFilters } from './shiftProtocol';
import { parseShiftReply } from './shiftReplies';

export type WsConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

type Snapshot<T extends ClientWsMessage['type']> = Extract<ClientWsMessage, { type: T }>;

export class WsAssistantBridge implements AssistantPlugin {
  readonly name = 'Buddee Backend';
  private ws: WebSocket | null = null;
  private api: AssistantApi | null = null;
  private shift: Snapshot<'shift_start'> | null = null;
  private feed: Snapshot<'feed_update'> | null = null;
  private notification: Snapshot<'notification'> | null = null;
  private shiftGeneration = 0;
  private decisions = new Set<number>();
  private readonly recentAssistantMessages = new Set<string>();

  constructor(
    private readonly onStatus: (status: WsConnectionStatus, detail?: string) => void,
    private readonly onError: (detail: string) => void,
    private readonly economics?: unknown,
  ) {}

  connect(url: string, currentTs: () => string): void {
    this.disconnect();
    this.onStatus('connecting');
    try {
      const ws = new WebSocket(url);
      this.ws = ws;
      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.onStatus('connected');
        if (!this.shift) return;
        const ts = currentTs();
        try {
          const shift = { ...this.shift, ts, payload: {
            ...this.shift.payload, filters: shiftFilters(this.shift.payload.filters),
          } };
          this.send(encodeShiftMessage(shift, this.shiftGeneration));
          if (this.feed) this.send(encodeShiftMessage({ ...this.feed, ts }, this.shiftGeneration));
          // Keep the original notification timestamp so reconnect cannot extend its TTL.
          if (this.notification) this.send(encodeShiftMessage(this.notification, this.shiftGeneration));
        } catch (error) {
          this.onError(`Не удалось восстановить смену: ${(error as Error).message}`);
        }
      };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.onStatus('disconnected', 'Связь потеряна. Подключитесь снова и продолжите смену.');
      };
      ws.onerror = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        ws.close();
        this.onStatus('error', 'Ошибка соединения с Buddee. Подключитесь снова.');
      };
      ws.onmessage = ({ data }) => {
        if (this.ws === ws && typeof data === 'string') this.receive(data);
      };
    } catch {
      this.onStatus('error', 'Некорректный адрес WebSocket');
    }
  }

  disconnect(): void {
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.onStatus('disconnected');
  }

  isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  reset(): void {
    this.shiftGeneration += 1;
    this.clearSnapshots();
    this.recentAssistantMessages.clear();
  }

  private clearSnapshots(): void {
    this.shift = null;
    this.feed = null;
    this.notification = null;
    this.decisions.clear();
  }

  onEvent(event: AssistantBusEvent, api: AssistantApi): void {
    this.api = api;
    if (event.type === 'order_added' || event.type === 'order_removed') return;
    if (event.type === 'shift_end' && !this.shift) return;
    if (event.type === 'notification' && this.decisions.has(event.order_id)) return;
    if (event.type === 'driver_utterance' && (!this.shift || !this.isConnected())) {
      this.onError('Команда не отправлена. Подключитесь к Buddee и запустите смену.');
      return;
    }

    let economics: DriverEconomics | undefined;
    if (event.type === 'shift_start' && this.economics !== undefined) {
      try {
        economics = shiftEconomics(this.economics);
      } catch (error) {
        this.onError(`Настройки экономики пропущены: ${(error as Error).message}`);
      }
    }

    try {
      const message = makeShiftMessage(event, economics);
      if (message.type === 'feed_update') {
        message.payload.orders = message.payload.orders.filter(order => !this.decisions.has(order.order_id));
      }
      const generation = this.shiftGeneration + (message.type === 'shift_start' ? 1 : 0);
      const serialized = encodeShiftMessage(message, generation);

      switch (message.type) {
        case 'shift_start':
          this.reset();
          this.shift = message;
          break;
        case 'shift_end':
          this.clearSnapshots();
          break;
        case 'feed_update':
          this.feed = message;
          break;
        case 'notification':
          this.notification = message;
          break;
        case 'notification_expired':
          if (this.notification?.payload.order_id === message.payload.order_id) this.notification = null;
          break;
        case 'driver_state_changed':
          if (this.shift) Object.assign(this.shift.payload, message.payload);
          break;
      }
      this.send(serialized);
    } catch (error) {
      this.onError(`Сообщение ${event.type} не отправлено: ${(error as Error).message}`);
    }
  }

  private send(serialized: string): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(serialized);
  }

  private receive(raw: string): void {
    let msg;
    try {
      msg = parseShiftReply(raw);
    } catch (error) {
      this.onError(`Некорректное сообщение от Buddee: ${(error as Error).message}`);
      return;
    }
    if (!msg || (msg.reply_to_event_id && !msg.reply_to_event_id.startsWith(`${this.shiftGeneration}:`))) return;
    if (msg.type === 'error') {
      // The server error can contain input or credentials. Do not display its raw fields.
      this.onError('Buddee вернул ошибку обработки команды.');
      return;
    }

    const api = this.api;
    if (!api) return;
    switch (msg.type) {
      case 'assistant_message': {
        const key = JSON.stringify(msg);
        if (this.recentAssistantMessages.has(key)) return;
        this.recentAssistantMessages.add(key);
        if (this.recentAssistantMessages.size > 128) {
          const oldest = this.recentAssistantMessages.values().next();
          if (!oldest.done) this.recentAssistantMessages.delete(oldest.value);
        }
        const { action, order_id, bid, text, speak } = msg.payload;
        api.say({ action, order_id, bid, text, speak, ts: msg.ts });
        break;
      }
      case 'orders_skipped':
        api.markSkipped(msg.payload.items, msg.ts);
        break;
      case 'state_sync': {
        const { driver_decision, filters, passenger_in_car } = msg.payload;
        if (this.shift && filters) this.shift.payload.filters = filters;
        if (this.shift && passenger_in_car !== undefined) this.shift.payload.passenger_in_car = passenger_in_car;

        const skip = driver_decision?.decision === 'skip' ? driver_decision : undefined;
        if (skip) {
          this.decisions.add(skip.order_id);
          if (this.feed) this.feed.payload.orders = this.feed.payload.orders.filter(order => order.order_id !== skip.order_id);
          if (this.notification?.payload.order_id === skip.order_id) this.notification = null;
        }
        if (skip || filters || passenger_in_car !== undefined) {
          api.syncState({ filters, passenger_in_car, driver_decision: skip });
        }
        break;
      }
    }
  }
}
