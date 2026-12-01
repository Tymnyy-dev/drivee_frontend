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
  radius_m: number;
  order_ids: number[];
  pickup_m: number[];
  pickup_duration_s?: (number | null)[];
}

export interface SmartNotificationRow {
  shift_id: number;
  driver_id: number;
  order_id: number;
  sent_ts: string;
  driver_zone: number | null;
  price: number;
  pickup_m: number;
  pickup_duration_s?: number | null;
  wave: number;
}

/**
 * Sanitized order data visible to the driver and assistant in real time.
 * Future columns (status, final_price, cancel_ts) are never exposed.
 */
export interface OrderPublicData {
  order_id: number;
  created_ts: string;
  from_zone: number;
  to_zone: number;
  trip_distance_m: number;
  trip_duration_s: number;
  passenger_price: number;
  recommended_price: number;
}

export interface LoadedShiftDataset {
  shifts: ShiftRow[];
  selectedShift: ShiftRow;
  snapshots: FeedSnapshotRow[];
  notifications: SmartNotificationRow[];
  ordersById: Map<number, OrderPublicData>;
  isFinalLike: boolean;
  warnings: string[];
}
