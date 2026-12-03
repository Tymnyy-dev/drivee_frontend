import type { DriverState } from '../core/driverState';
import { parseCsvTimestampMs } from '../core/time';
import type { AssistantApi, AssistantBusEvent, AssistantPlugin } from '../types/simulator';
import type { ClientWsMessage, DriverEconomics } from '../types/ws';
import { encodeShiftMessage, makeShiftMessage, shiftEconomics, shiftFilters } from './shiftProtocol';
import { parseShiftReply } from './shiftReplies';
import { ShiftSocket, type WsConnectionStatus } from './shiftSocket';
import { DEFAULT_WS_URL, validateDriverCredentials, type DriverCredentials } from './wsConfig';
import type { AudioChannel, AudioChannelListener } from './whisperProtocol';

export type { WsConnectionStatus } from './shiftSocket';

type Snapshot<T extends ClientWsMessage['type']> = Extract<ClientWsMessage, { type: T }>;

export class WsAssistantBridge implements AssistantPlugin {
  readonly name = 'Buddee Backend';
  private readonly transport: ShiftSocket;
  private api: AssistantApi | null = null;
  private shift: Snapshot<'shift_start'> | null = null;
  private feed: Snapshot<'feed_update'> | null = null;
  private notification: Snapshot<'notification'> | null = null;
  private shiftGeneration = 0;
  private readonly skippedOrderIds = new Set<number>();
  private readonly recentAssistantMessages = new Set<string>();
  private audioListener?: AudioChannelListener;

  constructor(
    onStatus: (status: WsConnectionStatus, detail?: string) => void,
    private readonly onError: (detail: string) => void,
    private readonly economics?: unknown,
    private readonly preserveRecordedEvents = false,
  ) {
    this.transport = new ShiftSocket((status, detail) => {
      if (status !== 'connected') this.retireAudioChannel();
      if (detail === undefined) onStatus(status);
      else onStatus(status, detail);
    }, raw => {
      if (!this.audioListener?.message(raw)) this.receive(raw);
    });
  }

  openAudioChannel(listener: AudioChannelListener): AudioChannel {
    if (this.audioListener || !this.transport.isDriverReady()) throw new Error('Аудиоканал недоступен');
    this.audioListener = listener;
    return {
      send: frame => {
        if (this.audioListener !== listener) throw new Error('Аудиоканал закрыт');
        this.transport.sendAudio(frame);
      },
      close: () => {
        if (this.audioListener === listener) this.audioListener = undefined;
      },
    };
  }

  hasCommandContext(): boolean {
    return this.shift !== null && this.isConnected();
  }

  canStartVoiceAudio(): boolean {
    return this.hasCommandContext() && this.transport.isDriverReady();
  }

  private retireAudioChannel(): void {
    const listener = this.audioListener;
    this.audioListener = undefined;
    listener?.disconnected();
  }

  applyAudioReply(raw: string, audioEventId: string, commandId: string, api: AssistantApi): void {
    if (!this.audioListener || !this.hasCommandContext()) return;
    this.receive(raw, { audioEventId, commandId, api });
  }

  connect(url: string, currentTs: () => string, currentDriverState: () => DriverState): void {
    this.transport.connect(url, () => this.prepareRestore(currentTs, currentDriverState));
  }

  connectDriver(input: DriverCredentials, currentTs: () => string, currentDriverState: () => DriverState): void {
    const credentials = validateDriverCredentials(input);
    if (!credentials) {
      this.disconnect();
      this.onError('Введите ID водителя и токен в допустимом формате.');
      return;
    }
    this.transport.connect(DEFAULT_WS_URL, () => this.prepareRestore(currentTs, currentDriverState), credentials.token);
  }

  disconnect(): void {
    this.transport.disconnect();
  }

  discardDriverSession(): void {
    this.reset();
    this.transport.disconnect();
  }

  isConnected(): boolean {
    return this.transport.isReady();
  }

  private prepareRestore(currentTs: () => string, currentDriverState: () => DriverState): string[] {
    if (!this.shift) return [];

    const ts = currentTs();
    const { filters, passenger_in_car } = currentDriverState();
    const shift = { ...this.shift, ts, payload: {
      ...this.shift.payload, filters: shiftFilters(filters), passenger_in_car,
    } };
    const generation = this.shiftGeneration;
    const frames = [encodeShiftMessage(shift, generation)];
    if (this.feed) frames.push(encodeShiftMessage({ ...this.feed, ts }, generation));

    const notification = this.notification;
    if (notification) {
      const sentMs = parseCsvTimestampMs(notification.ts);
      const currentMs = parseCsvTimestampMs(ts);
      if (currentMs >= sentMs && currentMs < sentMs + notification.payload.ttl_s * 1_000) {
        // Preserve the original timestamp so recovery cannot extend the virtual TTL.
        frames.push(encodeShiftMessage(notification, generation));
      }
    }
    return frames;
  }

  reset(): void {
    this.shiftGeneration += 1;
    this.clearSnapshots();
  }

  private clearSnapshots(): void {
    this.shift = null;
    this.feed = null;
    this.notification = null;
    this.skippedOrderIds.clear();
    this.recentAssistantMessages.clear();
  }

  onEvent(event: AssistantBusEvent, api: AssistantApi): true | undefined {
    this.api = api;
    if (event.type === 'order_added' || event.type === 'order_removed') return;
    if (event.type === 'driver_utterance' && (!this.shift || !this.isConnected())) {
      this.onError('Команда не отправлена. Подключитесь к Buddee и запустите смену.');
      return;
    }
    if (!this.shift && event.type !== 'shift_start') return;
    if (!this.preserveRecordedEvents && event.type === 'notification' && this.skippedOrderIds.has(event.order_id)) return;

    let economics: DriverEconomics | undefined;
    if (event.type === 'shift_start' && this.economics !== undefined) {
      try {
        economics = shiftEconomics(this.economics);
      } catch (error) {
        this.onError(`Настройки экономики пропущены: ${(error as Error).message}`);
      }
    }

    let serialized: string;
    try {
      const message = makeShiftMessage(event, economics);
      if (!this.preserveRecordedEvents && message.type === 'feed_update') {
        message.payload.orders = message.payload.orders.filter(order => !this.skippedOrderIds.has(order.order_id));
      }
      const generation = this.shiftGeneration + (message.type === 'shift_start' ? 1 : 0);
      serialized = encodeShiftMessage(message, generation);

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
      }
    } catch (error) {
      this.onError(`Сообщение ${event.type} не отправлено: ${(error as Error).message}`);
      return;
    }

    if (this.isConnected()) {
      try {
        this.transport.send(serialized);
        if (event.type === 'driver_utterance') {
          performance.mark('buddee.voice.ws-sent', { detail: { commandId: event.event_id } });
          return true;
        }
      } catch {
        if (event.type === 'driver_utterance') {
          this.onError('Результат команды неизвестен. Команда не будет повторена автоматически.');
        }
      }
    }
  }

  private receive(raw: string, audio?: { audioEventId: string; commandId: string; api: AssistantApi }): void {
    let msg;
    try {
      msg = parseShiftReply(raw);
    } catch (error) {
      this.onError(`Некорректное сообщение от Buddee: ${(error as Error).message}`);
      return;
    }
    if (!msg) return;
    if (audio ? msg.reply_to_event_id !== audio.audioEventId
      : msg.reply_to_event_id && !msg.reply_to_event_id.startsWith(`${this.shiftGeneration}:`)) return;
    if (msg.type === 'error') {
      if (this.shift && msg.reply_to_event_id === `${this.shiftGeneration}:${this.shift.event_id}`) {
        this.clearSnapshots();
        this.retireAudioChannel();
      }
      // The server error can contain input or credentials. Do not display its raw fields.
      this.onError('Buddee вернул ошибку обработки команды.');
      return;
    }

    const api = audio?.api ?? this.api;
    if (!api || !this.shift) return;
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
        const replyToEventId = audio?.commandId ?? msg.reply_to_event_id?.slice(`${this.shiftGeneration}:`.length);
        api.say({ action, order_id, bid, text, speak, ts: msg.ts,
          ...(replyToEventId ? { replyToEventId } : {}) });
        break;
      }
      case 'orders_skipped':
        api.markSkipped(msg.payload.items, msg.ts);
        break;
      case 'state_sync': {
        const { driver_decision, filters, passenger_in_car } = msg.payload;
        if (!audio && driver_decision?.decision === 'bid' && driver_decision.bid != null && msg.reply_to_event_id) {
          api.onBidConfirmed?.({ commandId: msg.reply_to_event_id.slice(`${this.shiftGeneration}:`.length),
            orderId: driver_decision.order_id, amount: driver_decision.bid });
        }
        const skip = driver_decision?.decision === 'skip' && !this.skippedOrderIds.has(driver_decision.order_id)
          ? driver_decision : undefined;
        if (skip && !this.preserveRecordedEvents) {
          this.skippedOrderIds.add(skip.order_id);
          if (this.feed) this.feed.payload.orders = this.feed.payload.orders.filter(order => order.order_id !== skip.order_id);
          if (this.notification?.payload.order_id === skip.order_id) this.notification = null;
        }
        const decision = this.preserveRecordedEvents ? driver_decision : skip;
        if (decision || filters || passenger_in_car !== undefined) {
          api.syncState({ filters, passenger_in_car, driver_decision: decision });
        }
        break;
      }
    }
  }
}
