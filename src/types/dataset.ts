export interface ShiftRow {
  shift_id: number;
  driver_id: number;
  shift_start: string;
  shift_end?: string | null;
}

export interface FeedSnapshotRow {
  shift_id: number;
  driver_id: number;
  ts: string;
  driver_zone: number | null;
  radius_m: number | null;
  order_ids: number[];
  pickup_m: (number | null)[];
  pickup_duration_s?: (number | null)[];
}

export interface SmartNotificationRow {
  shift_id: number;
  driver_id: number;
  order_id: number;
  sent_ts: string;
  driver_zone: number | null;
  price: number | null;
  pickup_m: number;
  pickup_duration_s?: number | null;
  wave: number | null;
}

/**
 * Sanitized order data visible to the driver and assistant in real time.
 * Future columns (status, final_price, cancel_ts) are never exposed.
 */
export interface OrderPublicData {
  order_id: number;
  created_ts: string | null;
  from_zone: number | null;
  to_zone: number | null;
  trip_distance_m: number | null;
  trip_duration_s: number | null;
  passenger_price: number | null;
  recommended_price: number | null;
}

export interface LoadedShiftDataset {
  shifts: ShiftRow[];
  selectedShift: ShiftRow;
  snapshots: FeedSnapshotRow[];
  notifications: SmartNotificationRow[];
  ordersById: Map<number, Map<string, OrderPublicData | null>>;
  observedWindow?: { firstEventTs: string; lastEventTs: string };
  zoneDistances?: { zone_a: string; zone_b: string; distance_km: number }[];
  isFinalLike: boolean;
  warnings: string[];
}
