export type AssistantAction = string;
export type LogAction = string;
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

export interface ShiftDriverDecision {
  order_id: number;
  decision: 'accept' | 'bid' | 'skip';
  bid: number | null;
}

type ShiftReply<Type extends string, Payload> = {
  type: Type;
  reply_to_event_id?: string;
  ts: string;
  payload: Payload;
};

export type ServerWsMessage =
  | ShiftReply<'assistant_message', {
      action: string;
      order_id: number | null;
      bid: number | null;
      text: string;
      speak: boolean;
      has_audio: false;
      audio_mime: null;
    }>
  | ShiftReply<'orders_skipped', { items: Array<{ order_id: number; reason: string }> }>
  | ShiftReply<'state_sync', {
      filters?: DriverFilters;
      passenger_in_car?: boolean;
      driver_decision?: ShiftDriverDecision;
    }>
  | (Omit<ShiftReply<'error', { code: string; message: string }>, 'ts'> & { ts?: string });
