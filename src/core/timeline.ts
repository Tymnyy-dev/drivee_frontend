import type { LoadedShiftDataset, SmartNotificationRow } from '../types/dataset';
import type { TimelineEvent } from '../types/simulator';
import type { OrderSnapshot } from '../types/ws';
import { csvOrderTimestamp, parseCsvTimestampMs } from './time';

export interface TimelineBuildResult {
  events: TimelineEvent[];
  startMs: number;
  endMs: number;
}

export function buildTimeline(dataset: LoadedShiftDataset): TimelineBuildResult {
  const events: TimelineEvent[] = [];
  let seq = 0;

  const shiftStartMs = parseCsvTimestampMs(dataset.selectedShift.shift_start);
  const firstZone = dataset.snapshots[0]?.driver_zone ?? null;

  events.push({
    id: `shift_start_${dataset.selectedShift.shift_id}`,
    kind: 'shift_start',
    ts: dataset.selectedShift.shift_start,
    tsMs: shiftStartMs,
    priority: 0,
    seq: seq++,
    driverZone: firstZone,
  });

  for (const snap of dataset.snapshots) {
    events.push({
      id: `feed_${seq}`,
      kind: 'feed_update',
      ts: snap.ts,
      tsMs: parseCsvTimestampMs(snap.ts),
      priority: 1,
      seq: seq++,
      snapshot: snap,
    });
  }

  for (const notif of dataset.notifications) {
    events.push({
      id: `notif_${seq}_${notif.order_id}`,
      kind: 'notification',
      ts: notif.sent_ts,
      tsMs: parseCsvTimestampMs(notif.sent_ts),
      priority: 2,
      seq: seq++,
      notification: notif,
    });
  }

  events.sort((a, b) => {
    if (a.tsMs !== b.tsMs) return a.tsMs - b.tsMs;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.seq - b.seq;
  });

  const lastEventMs = events[events.length - 1]?.tsMs ?? shiftStartMs;
  const shiftEndMs = dataset.selectedShift.shift_end
    ? parseCsvTimestampMs(dataset.selectedShift.shift_end)
    : lastEventMs + 15_000;

  return {
    events,
    startMs: Math.min(shiftStartMs, events[0]?.tsMs ?? shiftStartMs),
    endMs: Math.max(shiftEndMs, lastEventMs + 15_000),
  };
}

export function enrichOrder(
  orderId: number,
  pickupM: number | null,
  ordersById: LoadedShiftDataset['ordersById'],
  eventTs: string,
): OrderSnapshot {
  const history = ordersById.get(orderId);
  let latest = '';
  const cutoff = csvOrderTimestamp(eventTs);
  if (history && cutoff) {
    for (const created of history.keys()) {
      if (created <= cutoff && created > latest) latest = created;
    }
  }
  const order = history?.get(latest);
  if (!order) {
    return {
      order_id: orderId,
      pickup_m: pickupM,
      from_zone: null,
      to_zone: null,
      trip_distance_m: null,
      trip_duration_s: null,
      passenger_price: null,
      recommended_price: null,
      created_ts: null,
    };
  }
  return {
    order_id: orderId,
    pickup_m: pickupM,
    from_zone: order.from_zone,
    to_zone: order.to_zone,
    trip_distance_m: order.trip_distance_m,
    trip_duration_s: order.trip_duration_s,
    passenger_price: order.passenger_price,
    recommended_price: order.recommended_price,
    created_ts: order.created_ts,
  };
}

export function notificationOrder(row: SmartNotificationRow, dataset: LoadedShiftDataset): OrderSnapshot {
  return {
    ...enrichOrder(row.order_id, row.pickup_m, dataset.ordersById, row.sent_ts),
    pickup_duration_s: row.pickup_duration_s,
    passenger_price: row.price,
  };
}

export function diffOrderIds(prevIds: number[], nextIds: number[]): {
  added: number[];
  removed: number[];
} {
  const prevSet = new Set(prevIds);
  const nextSet = new Set(nextIds);
  const added = nextIds.filter((id) => !prevSet.has(id));
  const removed = prevIds.filter((id) => !nextSet.has(id));
  return { added, removed };
}
