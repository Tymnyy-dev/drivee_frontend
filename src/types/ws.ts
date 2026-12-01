export type AssistantAction = 'announce' | 'recommend' | 'info';
export type LogAction = AssistantAction | 'command';
export type Speaker = 'assistant' | 'driver';

export interface DriverFilters {
  min_price: number | null;
  max_pickup_m: number | null;
  excluded_zones: number[];
}

export interface DriverEconomics {
  commissionRate: number;
  costPerKm: number;
  targetHourlyIncome: number;
  additionalCosts: number;
  roundingStep?: number;
}

export interface OrderSnapshot {
  order_id: number;
  pickup_m: number;
  pickup_duration_s?: number | null;
  from_zone: number | null;
  to_zone: number | null;
  trip_distance_m: number | null;
  trip_duration_s: number | null;
  passenger_price: number | null;
  recommended_price: number | null;
  created_ts: string | null;
}

export type ClientWsMessage =
  | {
      type: 'shift_start';
      event_id: string;
      ts: string;
      payload: {
        shift_id: number;
        economics?: DriverEconomics;
        driver_id: number;
        driver_zone: number | null;
        passenger_in_car: boolean;
        filters: DriverFilters;
      };
    }
  | {
      type: 'feed_update';
      event_id: string;
      ts: string;
      payload: {
        driver_zone: number | null;
        radius_m: number;
        orders: OrderSnapshot[];
        added_order_ids: number[];
        removed_order_ids: number[];
      };
    }
  | {
      type: 'notification';
      event_id: string;
      ts: string;
      payload: {
        order_id: number;
        driver_zone: number | null;
        price: number;
        pickup_m: number;
        wave: number;
        ttl_s: number;
        order: Omit<OrderSnapshot, 'order_id' | 'pickup_m'> | null;
      };
    }
  | {
      type: 'notification_expired';
      event_id: string;
      ts: string;
      payload: { order_id: number };
    }
  | {
      type: 'audio_start';
      event_id: string;
      ts: string;
      payload: {
        sample_rate: 16000;
        channels: 1;
        encoding: 'pcm_s16le';
        active_notification_order_id: number | null;
        last_announced_order_id: number | null;
      };
    }
  | {
      type: 'audio_end';
      event_id: string;
      ts: string;
      real_ts: string;
      payload: {
        active_notification_order_id: number | null;
        last_announced_order_id: number | null;
      };
    }
  | {
      type: 'audio_cancel';
      event_id: string;
      ts: string;
      payload: Record<string, never>;
    }
  | {
      type: 'driver_utterance';
      event_id: string;
      ts: string;
      real_ts: string;
      payload: {
        text: string;
        active_notification_order_id: number | null;
        last_announced_order_id: number | null;
      };
    }
  | {
      type: 'driver_state_changed';
      event_id: string;
      ts: string;
      payload: {
        passenger_in_car: boolean;
        filters: DriverFilters;
      };
    }
  | {
      type: 'shift_end';
      event_id: string;
      ts: string;
      payload: Record<string, never>;
    };

export type ServerWsMessage =
  | {
      type: 'stt_partial';
      reply_to_event_id: string;
      payload: { text: string };
    }
  | {
      type: 'stt_final';
      reply_to_event_id: string;
      ts: string;
      real_ts: string;
      payload: { text: string };
    }
  | {
      type: 'assistant_message';
      reply_to_event_id?: string;
      ts: string;
      payload: {
        action: AssistantAction;
        order_id: number | null;
        bid: number | null;
        text: string;
        speak: boolean;
        has_audio: boolean;
        audio_mime: 'audio/wav' | null;
      };
    }
  | {
      type: 'orders_skipped';
      reply_to_event_id?: string;
      ts: string;
      payload: {
        items: Array<{ order_id: number; reason: string }>;
      };
    }
  | {
      type: 'state_sync';
      reply_to_event_id?: string;
      ts: string;
      payload: {
        filters?: DriverFilters;
        passenger_in_car?: boolean;
        driver_decision?: {
          order_id: number;
          decision: 'accept' | 'bid' | 'skip';
          bid: number | null;
        } | null;
      };
    }
  | {
      type: 'error';
      reply_to_event_id?: string;
      payload: {
        code: string;
        message: string;
      };
    };
