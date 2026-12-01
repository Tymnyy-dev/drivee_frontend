import type { AssistantApi, AssistantBusEvent, AssistantPlugin } from '../types/simulator';
import type { ClientWsMessage, DriverEconomics, ServerWsMessage } from '../types/ws';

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

  constructor(
    private readonly onStatus: (status: WsConnectionStatus, detail?: string) => void,
    private readonly onError: (detail: string) => void,
    private readonly economics?: DriverEconomics,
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
        this.send({ ...this.shift, ts });
        if (this.feed) this.send({ ...this.feed, ts });
        // Keep the original notification timestamp so reconnect cannot extend its TTL.
        if (this.notification) this.send(this.notification);
      };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.onStatus('disconnected', 'Связь потеряна. Подключитесь снова и продолжите смену.');
      };
      ws.onerror = () => {
        if (this.ws === ws) this.onError('Ошибка подключения к Buddee');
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
    this.shift = null;
    this.feed = null;
    this.notification = null;
    this.decisions.clear();
  }

  onEvent(event: AssistantBusEvent, api: AssistantApi): void {
    this.api = api;
    const { type, event_id, ts } = event;
    const envelope = { event_id, ts };
    switch (type) {
      case 'shift_start':
        this.reset();
        this.shiftGeneration += 1;
        this.shift = { ...envelope, type, payload: {
          shift_id: event.shift_id, driver_id: event.driver_id, driver_zone: event.driver_zone,
          filters: event.filters, passenger_in_car: event.passenger_in_car, economics: this.economics,
        } };
        this.send(this.shift);
        break;
      case 'shift_end':
        if (this.shift) this.send({ ...envelope, type, payload: {} });
        this.reset();
        break;
      case 'feed_update':
        this.feed = { ...envelope, type, payload: {
          driver_zone: event.driver_zone, radius_m: event.radius_m,
          orders: event.orders.filter(order => !this.decisions.has(order.order_id)),
          added_order_ids: event.added_order_ids, removed_order_ids: event.removed_order_ids,
        } };
        this.send(this.feed);
        break;
      case 'notification': {
        if (this.decisions.has(event.order_id)) break;
        const { order_id, driver_zone, price, pickup_m, wave, ttl_s, order } = event;
        this.notification = { ...envelope, type, payload: { order_id, driver_zone, price, pickup_m, wave, ttl_s, order } };
        this.send(this.notification);
        break;
      }
      case 'notification_expired':
        if (this.notification?.payload.order_id === event.order_id) this.notification = null;
        this.send({ ...envelope, type, payload: { order_id: event.order_id } });
        break;
      case 'driver_state_changed': {
        const { passenger_in_car, filters } = event;
        if (this.shift) Object.assign(this.shift.payload, { passenger_in_car, filters });
        this.send({ ...envelope, type, payload: { passenger_in_car, filters } });
        break;
      }
      case 'driver_utterance': {
        if (!this.shift || !this.isConnected()) {
          this.onError('Команда не отправлена. Подключитесь к Buddee и запустите смену.');
          break;
        }
        const { order_id, text, real_ts, active_notification_order_id, last_announced_order_id } = event;
        this.send({ ...envelope, type, real_ts, payload: {
          text: order_id == null ? text : `${text} заказ ${order_id}`,
          active_notification_order_id, last_announced_order_id,
        } });
        break;
      }
    }
  }

  private send(message: ClientWsMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      const event_id = `${this.shiftGeneration}:${message.event_id}`;
      this.ws.send(JSON.stringify({ ...message, event_id }));
    }
  }

  private receive(raw: string): void {
    try {
      const msg = JSON.parse(raw) as ServerWsMessage;
      if (msg.reply_to_event_id && !msg.reply_to_event_id.startsWith(`${this.shiftGeneration}:`)) return;
      const api = this.api;
      if (!api) return;
      switch (msg.type) {
        case 'assistant_message':
          api.say({ ...msg.payload, ts: msg.ts });
          break;
        case 'orders_skipped':
          api.markSkipped(msg.payload.items, msg.ts);
          break;
        case 'state_sync': {
          const { driver_decision, filters, passenger_in_car } = msg.payload;
          if (this.shift && filters) this.shift.payload.filters = filters;
          if (this.shift && passenger_in_car !== undefined) this.shift.payload.passenger_in_car = passenger_in_car;
          if (driver_decision) {
            const { order_id } = driver_decision;
            this.decisions.add(order_id);
            if (this.feed) this.feed.payload.orders = this.feed.payload.orders.filter(order => order.order_id !== order_id);
            if (this.notification?.payload.order_id === order_id) this.notification = null;
          }
          api.syncState(msg.payload);
          break;
        }
        case 'error':
          this.onError(`${msg.payload.code}: ${msg.payload.message}`);
          break;
      }
    } catch {
      this.onError('Некорректное сообщение от Buddee');
    }
  }
}
