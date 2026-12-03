import type { OrderSnapshot } from '../types/ws';
import type { ReplayEvent } from './replayProtocol';

export interface HistoricalOrder extends Omit<OrderSnapshot, 'order_id' | 'from_zone' | 'to_zone'> {
  order_id: string;
  from_zone: string | number | null;
  to_zone: string | number | null;
}

export type FeedOrder = OrderSnapshot | HistoricalOrder;

export interface HistoricalFeed {
  sourceTs: string;
  driverZone: string | number | null;
  radiusM: number | null;
  orders: HistoricalOrder[];
}

function recordedNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function recordedZone(value: unknown): string | number | null {
  return typeof value === 'string' && value.trim() ? value : recordedNumber(value);
}

export function toHistoricalFeed(event: Extract<ReplayEvent['event'], { type: 'feed_snapshot' }>): HistoricalFeed {
  return {
    sourceTs: event.source_ts,
    driverZone: event.data.driver_zone,
    radiusM: recordedNumber(event.data.radius_m),
    orders: event.data.orders.map(card => ({
      order_id: card.id,
      from_zone: recordedZone(card.from_zone),
      to_zone: recordedZone(card.to_zone),
      pickup_m: recordedNumber(card.pickup_m),
      trip_distance_m: recordedNumber(card.trip_distance_m),
      trip_duration_s: recordedNumber(card.trip_duration_s),
      passenger_price: recordedNumber(card.passenger_price),
      recommended_price: recordedNumber(card.recommended_price),
      created_ts: typeof card.created_ts === 'string' && card.created_ts.trim() ? card.created_ts : null,
    })),
  };
}
