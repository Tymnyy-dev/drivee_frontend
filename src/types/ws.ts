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
  pickup_m: number | null;
  pickup_duration_s?: number | null;
  from_zone: number | null;
  to_zone: number | null;
  trip_distance_m: number | null;
  trip_duration_s: number | null;
  passenger_price: number | null;
  recommended_price: number | null;
  created_ts: string | null;
}

export interface ShiftFeedOrder {
  order_id: number;
  pickup_m: number;
  to_zone: number | null;
  trip_distance_m: number | null;
  trip_duration_s: number | null;
  passenger_price: number | null;
  pickup_duration_s?: number | null;
  created_ts?: string | null;
}

type ShiftNotificationOrder = Omit<ShiftFeedOrder, 'order_id' | 'pickup_m'>;

type ShiftMessage<Type extends string, Payload> = {
  type: Type;
  event_id: string;
  ts: string;
  payload: Payload;
};

export type ClientWsMessage =
  | ShiftMessage<'shift_start', {
      shift_id: number;
      driver_id: number;
      filters: DriverFilters;
      passenger_in_car: boolean;
      economics?: DriverEconomics;
    }>
  | ShiftMessage<'shift_end', Record<string, never>>
  | ShiftMessage<'feed_update', { orders: ShiftFeedOrder[] }>
  | ShiftMessage<'notification', {
      order_id: number;
      pickup_m: number;
      price: number | null;
      ttl_s: number;
      order: ShiftNotificationOrder | null;
    }>
  | ShiftMessage<'notification_expired', { order_id: number }>
  | ShiftMessage<'driver_state_changed', { filters: DriverFilters; passenger_in_car: boolean }>
  | ShiftMessage<'driver_utterance', { text: string; time_zone?: string }>;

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
