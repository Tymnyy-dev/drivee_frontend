import type { OrderSnapshot } from '../types/ws';
import type { ReplayEvent } from './replayProtocol';

export interface HistoricalOrder extends Omit<OrderSnapshot, 'order_id' | 'from_zone' | 'to_zone'> {
  order_id: string;
  from_zone: string | number | null;
  to_zone: string | number | null;
  /** Backend profitability score, 0..100; null when the backend has no estimate. */
  profitability?: number | null;
  /** Addresses of the card when the backend recorded them. */
  pickup?: string | null;
  destination?: string | null;
  /** Backend optimal bid (`recommendedBidRub`), rubles. */
  optimalPrice?: number | null;
  /** Backend market reference (`marketMedianRub`), rubles. */
  marketMedian?: number | null;
  /** Number «Заказ №N» issued by the backend once per run; stable while the feed reshuffles. */
  feedNumber?: number | null;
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

function positiveNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function recordedText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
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

/** The number shown on a card: the backend's feed number, or the position when it has none. */
export function orderNumber(order: FeedOrder, position: number): number {
  return 'feedNumber' in order && typeof order.feedNumber === 'number' ? order.feedNumber : position;
}

/** Visible cards in display order with the number shown on each. */
export function numberedHistoricalFeed(feed: HistoricalFeed | null, decisions: Record<string, { decision: string }> = {}) {
  const { recommended, others } = orderedHistoricalFeed(feed, decisions);
  return [...recommended, ...others].map((order, index) => ({ order, number: orderNumber(order, index + 1) }));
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
      passenger_price: recordedNumber(card.passenger_price) ?? positiveNumber(card.offeredPrice),
      pickup: recordedText(card.pickup),
      destination: recordedText(card.destination),
      optimalPrice: positiveNumber(card.recommendedBidRub),
      marketMedian: positiveNumber(card.marketMedianRub),
      recommended_price: recordedNumber(card.recommended_price),
      profitability: profitabilityScore(card.profitability),
      feedNumber: typeof card.feedNumber === 'number' && Number.isSafeInteger(card.feedNumber) && card.feedNumber > 0 ? card.feedNumber : null,
      created_ts: typeof card.created_ts === 'string' && card.created_ts.trim() ? card.created_ts : null,
    })),
  };
}

function place(address: string | null | undefined, zone: string | number | null): string {
  return address ?? (zone == null ? 'неизвестно' : `зона ${zone}`);
}

/** Where from and where to, as spoken and shown: the address, else the zone. */
export function orderPlaces(order: HistoricalOrder): { from: string; to: string } {
  return { from: place(order.pickup, order.from_zone), to: place(order.destination, order.to_zone) };
}

/** The optimal bid: the backend's, else the card's recommended price. */
export function optimalPrice(order: HistoricalOrder): number | null {
  return order.optimalPrice ?? order.recommended_price ?? null;
}

/** «Из A до B за P рублей, выгодно / рекомендуемая цена O рублей». */
export function orderAnnouncement(order: HistoricalOrder): string {
  const { from, to } = orderPlaces(order);
  const price = order.passenger_price;
  const optimal = optimalPrice(order);
  const head = `Из ${from} до ${to}${price == null ? '' : ` за ${price} рублей`}`;
  if (optimal == null) return `${head}.`;
  return price != null && price >= optimal ? `${head}, выгодно.` : `${head}, рекомендуемая цена ${optimal} рублей.`;
}

/** «Выгодный заказ из A до B, P рублей» — what the assistant says on its own about a profitable order. */
export function recommendationAnnouncement(order: HistoricalOrder): string {
  const { from, to } = orderPlaces(order);
  return `Выгодный заказ из ${from} до ${to}${order.passenger_price == null ? '' : `, ${order.passenger_price} рублей`}.`;
}

/** The most profitable recommended order that has not been announced yet and has no answer. */
export function nextRecommendation(feed: HistoricalFeed | null, decisions: Record<string, { decision: string }>,
  announced: ReadonlySet<string>): HistoricalOrder | undefined {
  return orderedHistoricalFeed(feed, decisions).recommended
    .filter(order => !announced.has(order.order_id) && !decisions[order.order_id])
    .reduce<HistoricalOrder | undefined>((best, order) =>
      !best || (order.profitability ?? 0) > (best.profitability ?? 0) ? order : best, undefined);
}
