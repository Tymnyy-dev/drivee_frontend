import type { OrderSnapshot } from '../types/ws';
import type { ReplayEvent } from './replayProtocol';

export interface HistoricalOrder extends Omit<OrderSnapshot, 'order_id' | 'from_zone' | 'to_zone'> {
  order_id: string;
  from_zone: string | number | null;
  to_zone: string | number | null;
  /** Backend profitability score, 0..100; null when the backend has no estimate. */
  profitability?: number | null;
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

export const recommendedScore = 76;

function profitabilityScore(value: unknown): number | null {
  if (typeof value !== 'object' || value === null || !('score' in value)) return null;
  const { score } = value;
  return typeof score === 'number' && Number.isFinite(score) ? Math.min(100, Math.max(0, Math.round(score))) : null;
}

export function profitabilityLabel(score: number | null | undefined): string {
  if (score == null) return 'Подробнее';
  return score >= recommendedScore ? 'Выгодно' : score > 50 ? 'Подходит' : 'Не выгодно';
}

/** Feed cards in the order they are shown and numbered: profitable ones first, then the rest. */
export function orderedHistoricalFeed(feed: HistoricalFeed | null, decisions: Record<string, { decision: string }> = {}): { recommended: HistoricalOrder[]; others: HistoricalOrder[] } {
  const orders = (feed?.orders ?? []).filter(order => decisions[order.order_id]?.decision !== 'decline');
  const profitable = (order: HistoricalOrder) => (order.profitability ?? -1) >= recommendedScore;
  return { recommended: orders.filter(profitable), others: orders.filter(order => !profitable(order)) };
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
      profitability: profitabilityScore(card.profitability),
      created_ts: typeof card.created_ts === 'string' && card.created_ts.trim() ? card.created_ts : null,
    })),
  };
}
