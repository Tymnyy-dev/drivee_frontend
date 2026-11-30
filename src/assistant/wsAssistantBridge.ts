import type { AssistantApi, AssistantBusEvent, AssistantPlugin } from '../types/simulator';
import type { ClientWsMessage, ServerWsMessage } from '../types/ws';

export type WsConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

interface WsBridgeCallbacks {
  onStatusChange?: (status: WsConnectionStatus, detail?: string) => void;
  onSttPartial?: (text: string) => void;
}

/**
 * WebSocket adapter matching docs/ws-contract.md for Node.js + Vosk + Piper backend.
 */
export class WsAssistantBridge implements AssistantPlugin {
  readonly name = 'WebSocket Backend (Node.js + Vosk + Piper)';

  private ws: WebSocket | null = null;
  private api: AssistantApi | null = null;
  private callbacks: WsBridgeCallbacks;
  private awaitingAudioPayload: Extract<ServerWsMessage, { type: 'assistant_message' }> | null =
    null;
  private awaitingAudioTimer: number | null = null;

  constructor(callbacks: WsBridgeCallbacks = {}) {
    this.callbacks = callbacks;
  }

  setApi(api: AssistantApi): void {
    this.api = api;
  }

  connect(url: string): void {
    this.disconnect();
    this.callbacks.onStatusChange?.('connecting');

    try {
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      ws.onopen = () => {
        this.callbacks.onStatusChange?.('connected');
      };

      ws.onclose = () => {
        this.flushPendingAudioWithoutBinary();
        this.ws = null;
        this.callbacks.onStatusChange?.('disconnected');
      };

      ws.onerror = () => {
        this.callbacks.onStatusChange?.('error', 'Ошибка WebSocket-соединения');
      };

      ws.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) {
          this.handleBinaryFrame(event.data);
          return;
        }
        if (typeof event.data === 'string') {
          this.handleJsonFrame(event.data);
        }
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Некорректный адрес WebSocket';
      this.callbacks.onStatusChange?.('error', msg);
    }
  }

  disconnect(): void {
    this.flushPendingAudioWithoutBinary();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.callbacks.onStatusChange?.('disconnected');
  }

  isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  reset(): void {
    this.flushPendingAudioWithoutBinary();
  }

  onEvent(event: AssistantBusEvent, api: AssistantApi): void {
    this.api = api;
    if (!this.isConnected()) return;

    const message = this.toWsMessage(event);
    if (message) {
      this.sendJson(message);
    }
  }

  sendJson(msg: ClientWsMessage): void {
    if (!this.isConnected()) return;
    this.ws!.send(JSON.stringify(msg));
  }

  sendPcmChunk(chunk: ArrayBuffer): void {
    if (!this.isConnected()) return;
    this.ws!.send(chunk);
  }

  private toWsMessage(event: AssistantBusEvent): ClientWsMessage | null {
    switch (event.type) {
      case 'shift_start':
        return {
          type: 'shift_start',
          event_id: event.event_id,
          ts: event.ts,
          payload: {
            shift_id: event.shift_id,
            driver_id: event.driver_id,
            driver_zone: event.driver_zone,
            passenger_in_car: event.passenger_in_car,
            filters: event.filters,
          },
        };
      case 'feed_update':
        return {
          type: 'feed_update',
          event_id: event.event_id,
          ts: event.ts,
          payload: {
            driver_zone: event.driver_zone,
            radius_m: event.radius_m,
            orders: event.orders,
            added_order_ids: event.added_order_ids,
            removed_order_ids: event.removed_order_ids,
          },
        };
      case 'notification':
        return {
          type: 'notification',
          event_id: event.event_id,
          ts: event.ts,
          payload: {
            order_id: event.order_id,
            driver_zone: event.driver_zone,
            price: event.price,
            pickup_m: event.pickup_m,
            wave: event.wave,
            ttl_s: event.ttl_s,
            order: event.order
              ? {
                  from_zone: event.order.from_zone,
                  to_zone: event.order.to_zone,
                  trip_distance_m: event.order.trip_distance_m,
                  trip_duration_s: event.order.trip_duration_s,
                  passenger_price: event.order.passenger_price,
                  recommended_price: event.order.recommended_price,
                  created_ts: event.order.created_ts,
                }
              : null,
          },
        };
      case 'notification_expired':
        return {
          type: 'notification_expired',
          event_id: event.event_id,
          ts: event.ts,
          payload: { order_id: event.order_id },
        };
      case 'driver_utterance':
        return {
          type: 'driver_utterance',
          event_id: event.event_id,
          ts: event.ts,
          real_ts: event.real_ts,
          payload: {
            text: event.text,
            active_notification_order_id: event.order_id ?? event.active_notification_order_id,
            last_announced_order_id: event.order_id ?? event.last_announced_order_id,
          },
        };
      case 'driver_state_changed':
        return {
          type: 'driver_state_changed',
          event_id: event.event_id,
          ts: event.ts,
          payload: {
            passenger_in_car: event.passenger_in_car,
            filters: event.filters,
          },
        };
      case 'order_added':
      case 'order_removed':
        // Already batched inside feed_update per ws-contract.md
        return null;
    }
  }

  private handleJsonFrame(raw: string): void {
    let msg: ServerWsMessage;
    try {
      msg = JSON.parse(raw) as ServerWsMessage;
    } catch {
      return;
    }

    const api = this.api;
    if (!api) return;

    switch (msg.type) {
      case 'stt_partial':
        this.callbacks.onSttPartial?.(msg.payload.text);
        break;

      case 'stt_final':
        this.callbacks.onSttPartial?.('');
        if (msg.payload.text.trim()) {
          api.recordDriverTranscript?.({
            text: msg.payload.text.trim(),
            ts: msg.ts,
            real_ts: msg.real_ts,
          });
        }
        break;

      case 'assistant_message':
        this.flushPendingAudioWithoutBinary();
        if (msg.payload.speak && msg.payload.has_audio) {
          this.awaitingAudioPayload = msg;
          this.awaitingAudioTimer = window.setTimeout(() => {
            this.flushPendingAudioWithoutBinary();
          }, 2000);
        } else {
          api.say({
            action: msg.payload.action,
            order_id: msg.payload.order_id,
            bid: msg.payload.bid,
            text: msg.payload.text,
            speak: msg.payload.speak,
            ts: msg.ts,
          });
        }
        break;

      case 'orders_skipped':
        api.markSkipped(msg.payload.items, msg.ts);
        break;

      case 'state_sync':
        api.syncState({
          filters: msg.payload.filters,
          passenger_in_car: msg.payload.passenger_in_car,
          driver_decision: msg.payload.driver_decision,
        });
        break;

      case 'error':
        this.callbacks.onStatusChange?.('error', `${msg.payload.code}: ${msg.payload.message}`);
        break;
    }
  }

  private handleBinaryFrame(buffer: ArrayBuffer): void {
    if (!this.awaitingAudioPayload || !this.api) return;
    if (this.awaitingAudioTimer !== null) {
      clearTimeout(this.awaitingAudioTimer);
      this.awaitingAudioTimer = null;
    }
    const msg = this.awaitingAudioPayload;
    this.awaitingAudioPayload = null;
    this.api.say({
      action: msg.payload.action,
      order_id: msg.payload.order_id,
      bid: msg.payload.bid,
      text: msg.payload.text,
      speak: msg.payload.speak,
      ts: msg.ts,
      audioBuffer: buffer,
    });
  }

  private flushPendingAudioWithoutBinary(): void {
    if (this.awaitingAudioTimer !== null) {
      clearTimeout(this.awaitingAudioTimer);
      this.awaitingAudioTimer = null;
    }
    if (this.awaitingAudioPayload && this.api) {
      const msg = this.awaitingAudioPayload;
      this.awaitingAudioPayload = null;
      this.api.say({
        action: msg.payload.action,
        order_id: msg.payload.order_id,
        bid: msg.payload.bid,
        text: msg.payload.text,
        speak: msg.payload.speak,
        ts: msg.ts,
      });
    }
  }
}
