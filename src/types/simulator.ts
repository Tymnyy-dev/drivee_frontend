import type { FeedSnapshotRow, SmartNotificationRow } from './dataset';
import type { AssistantAction, DriverFilters, LogAction, OrderSnapshot, Speaker } from './ws';

export type PlaybackSpeed = 1 | 2 | 5 | 10;

export type TimelineEvent =
  | {
      id: string;
      kind: 'shift_start';
      ts: string;
      tsMs: number;
      priority: 0;
      seq: number;
      driverZone: number | null;
    }
  | {
      id: string;
      kind: 'feed_update';
      ts: string;
      tsMs: number;
      priority: 1;
      seq: number;
      snapshot: FeedSnapshotRow;
    }
  | {
      id: string;
      kind: 'notification';
      ts: string;
      tsMs: number;
      priority: 2;
      seq: number;
      notification: SmartNotificationRow;
    };

export interface ActiveNotification {
  presentationId?: number;
  eventId?: string;
  receivedAt?: number;
  order_id: number;
  driver_zone: number | null;
  price: number | null;
  pickup_m: number;
  wave: number | null;
  sentTs: string;
  sentTsMs: number;
  expiresAtMs: number;
  ttlSeconds: number;
  order: OrderSnapshot | null;
}

export interface SkippedOrderItem {
  order_id: number;
  reason: string;
  ts: string;
  order?: OrderSnapshot;
}

export interface TranscriptItem {
  id: string;
  ts: string;
  real_ts: string;
  speaker: Speaker;
  action: LogAction;
  order_id: number | null;
  bid: number | null;
  text: string;
  source?: 'voice';
}

export interface LogEntry {
  ts: string;
  speaker: Speaker;
  order_id: number | null;
  action: LogAction;
  bid: number | null;
  text: string;
  real_ts: string;
}

export interface DriverDecision {
  order_id: number;
  decision: 'accept' | 'bid' | 'skip';
  bid: number | null;
  ts: string;
}

export type AssistantBusEvent =
  | { type: 'shift_end'; event_id: string; ts: string }
  | {
      type: 'shift_start';
      silentRestore?: boolean;
      event_id: string;
      ts: string;
      shift_id: number;
      driver_id: number;
      driver_zone: number | null;
      passenger_in_car: boolean;
      filters: DriverFilters;
    }
  | {
      type: 'feed_update';
      event_id: string;
      ts: string;
      driver_zone: number | null;
      radius_m: number | null;
      orders: OrderSnapshot[];
      added_order_ids: number[];
      removed_order_ids: number[];
    }
  | {
      type: 'order_added';
      event_id: string;
      ts: string;
      order: OrderSnapshot;
    }
  | {
      type: 'order_removed';
      event_id: string;
      ts: string;
      order_id: number;
    }
  | {
      type: 'notification';
      event_id: string;
      ts: string;
      order_id: number;
      driver_zone: number | null;
      price: number | null;
      pickup_m: number;
      wave: number | null;
      ttl_s: number;
      order: OrderSnapshot | null;
    }
  | {
      type: 'notification_expired';
      event_id: string;
      ts: string;
      order_id: number;
    }
  | {
      type: 'driver_utterance';
      voiceTarget?: VoiceOrderTarget;
      order_id?: number;
      event_id: string;
      ts: string;
      real_ts: string;
      text: string;
      active_notification_order_id: number | null;
      last_announced_order_id: number | null;
    }
  | {
      type: 'driver_state_changed';
      event_id: string;
      ts: string;
      passenger_in_car: boolean;
      filters: DriverFilters;
    };

export interface AssistantSayInput {
  orderIds?: readonly number[];
  spokenText?: string;
  notificationId?: string;
  action: AssistantAction;
  order_id?: number | null;
  bid?: number | null;
  text: string;
  speak?: boolean;
  ts?: string;
  replyToEventId?: string;
}

export interface AssistantApi {
  onBidConfirmed?: (confirmation: { commandId: string; orderId: number; amount: number }) => void;
  setSoundEnabled?: (enabled: boolean) => void;
  say: (input: AssistantSayInput) => void;
  log: (entry: LogEntry) => void;
  markSkipped: (items: Array<{ order_id: number; reason: string }>, ts?: string) => void;
  syncState: (patch: {
    filters?: DriverFilters;
    passenger_in_car?: boolean;
    driver_decision?: { order_id: number; decision: 'accept' | 'bid' | 'skip'; bid: number | null } | null;
  }) => void;
  recordDriverTranscript?: (input: {
    text: string;
    ts: string;
    real_ts: string;
    order_id?: number | null;
    bid?: number | null;
  }) => void;
}

export interface AssistantPlugin {
  readonly name: string;
  onEvent: (event: AssistantBusEvent, api: AssistantApi) => void;
  reset?: () => void;
}
import type { VoiceOrderTarget } from '../voice/voiceOrderContext';
