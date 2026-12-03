import Papa from 'papaparse';
import type {
  FeedSnapshotRow,
  LoadedShiftDataset,
  OrderPublicData,
  ShiftRow,
  SmartNotificationRow,
} from '../types/dataset';
import { csvOrderTimestamp, parseCsvTimestampMs } from './time';

export interface CsvTextBundle {
  shifts: string;
  feed_snapshots: string;
  smart_notifications: string;
  orders: string;
}

const REQUIRED_FILES = [
  'shifts.csv',
  'feed_snapshots.csv',
  'smart_notifications.csv',
  'orders.csv',
] as const;

const REQUIRED_COLUMNS: Record<(typeof REQUIRED_FILES)[number], string[]> = {
  'shifts.csv': ['shift_id', 'driver_id', 'shift_start'],
  'feed_snapshots.csv': ['shift_id', 'driver_id', 'ts', 'driver_zone', 'radius_m', 'order_ids', 'pickup_m'],
  'smart_notifications.csv': ['shift_id', 'driver_id', 'order_id', 'sent_ts', 'driver_zone', 'price', 'pickup_m', 'wave'],
  'orders.csv': [
    'order_id',
    'created_ts',
    'from_zone',
    'to_zone',
    'trip_distance_m',
    'trip_duration_s',
    'passenger_price',
    'recommended_price',
  ],
};

function parseCsvTable(
  csvText: string,
  filename: (typeof REQUIRED_FILES)[number]
): { rows: Record<string, string>[]; fields: string[] } {
  const result = Papa.parse<Record<string, string>>(csvText, {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: (h) => h.replace(/^\uFEFF/, '').trim(),
  });

  if (result.errors.length > 0 && result.data.length === 0) {
    throw new Error(`Ошибка разбора ${filename}: ${result.errors[0].message}`);
  }

  const fields = result.meta.fields ?? [];
  const missing = REQUIRED_COLUMNS[filename].filter((col) => !fields.includes(col));
  if (missing.length > 0) {
    throw new Error(
      `В файле ${filename} отсутствуют обязательные колонки: ${missing.join(', ')}`
    );
  }

  return { rows: result.data, fields };
}

function parseOptionalInt(raw: string | undefined): number | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num)) {
    throw new Error('CSV содержит некорректное целое число.');
  }
  return num;
}

function parseRequiredInt(raw: string | undefined, fieldName: string, filename: string): number {
  const value = parseOptionalInt(raw);
  if (value === null) {
    throw new Error(`Пустое или некорректное число в колонке "${fieldName}" (${filename})`);
  }
  return value;
}

function parseSemicolonIntList(raw: string | undefined): number[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  return trimmed
    .split(';')
    .map((part) => part.trim())
    .map((part) => parseRequiredInt(part, 'order_ids', 'feed_snapshots.csv'));
}

export function parseCsvBundle(
  bundle: CsvTextBundle,
  preferredShiftId?: number
): LoadedShiftDataset {
  const warnings: string[] = [];

  const shiftsParsed = parseCsvTable(bundle.shifts, 'shifts.csv');
  const feedParsed = parseCsvTable(bundle.feed_snapshots, 'feed_snapshots.csv');
  const notifParsed = parseCsvTable(bundle.smart_notifications, 'smart_notifications.csv');
  const ordersParsed = parseCsvTable(bundle.orders, 'orders.csv');

  if (shiftsParsed.rows.length === 0) {
    throw new Error('В файле shifts.csv нет ни одной смены.');
  }

  const shifts: ShiftRow[] = shiftsParsed.rows.map((r) => ({
    shift_id: parseRequiredInt(r.shift_id, 'shift_id', 'shifts.csv'),
    driver_id: parseRequiredInt(r.driver_id, 'driver_id', 'shifts.csv'),
    shift_start: r.shift_start.trim(),
    shift_end: r.shift_end?.trim() || null,
  }));

  const selectedShift =
    (preferredShiftId != null
      ? shifts.find((s) => s.shift_id === preferredShiftId)
      : undefined) ?? shifts[0];

  const targetShiftId = selectedShift.shift_id;

  const snapshots: FeedSnapshotRow[] = feedParsed.rows
    .map((r, idx): FeedSnapshotRow | null => {
      const shiftId = parseRequiredInt(r.shift_id, 'shift_id', 'feed_snapshots.csv');
      if (shiftId !== targetShiftId) return null;
      const orderIds = parseSemicolonIntList(r.order_ids);
      const pickupM = r.pickup_m?.trim() ? r.pickup_m.split(';').map(parseOptionalInt) : [];
      if (orderIds.length !== pickupM.length) {
        warnings.push(
          `Строка ${idx + 2} в feed_snapshots.csv: длина order_ids (${orderIds.length}) != pickup_m (${pickupM.length})`
        );
      }
      const ts = r.ts.trim();
      parseCsvTimestampMs(ts);
      return {
        shift_id: shiftId,
        driver_id: parseRequiredInt(r.driver_id, 'driver_id', 'feed_snapshots.csv'),
        ts,
        driver_zone: parseOptionalInt(r.driver_zone),
        radius_m: parseOptionalInt(r.radius_m) ?? 0,
        order_ids: orderIds,
        pickup_m: pickupM,
        pickup_duration_s: r.pickup_duration_s?.split(';').map(parseOptionalInt),
      };
    })
    .filter((item): item is FeedSnapshotRow => item !== null);

  const notifications: SmartNotificationRow[] = notifParsed.rows
    .map((r): SmartNotificationRow | null => {
      const shiftId = parseRequiredInt(r.shift_id, 'shift_id', 'smart_notifications.csv');
      if (shiftId !== targetShiftId) return null;
      const sentTs = r.sent_ts.trim();
      parseCsvTimestampMs(sentTs);
      return {
        shift_id: shiftId,
        driver_id: parseRequiredInt(r.driver_id, 'driver_id', 'smart_notifications.csv'),
        order_id: parseRequiredInt(r.order_id, 'order_id', 'smart_notifications.csv'),
        sent_ts: sentTs,
        driver_zone: parseOptionalInt(r.driver_zone),
        price: parseOptionalInt(r.price),
        pickup_m: parseRequiredInt(r.pickup_m, 'pickup_m', 'smart_notifications.csv'),
        pickup_duration_s: parseOptionalInt(r.pickup_duration_s ?? ''),
        wave: parseOptionalInt(r.wave) ?? 1,
      };
    })
    .filter((item): item is SmartNotificationRow => item !== null);

  const ordersById = new Map<number, Map<string, OrderPublicData | null>>();
  for (const r of ordersParsed.rows) {
    const orderId = parseRequiredInt(r.order_id, 'order_id', 'orders.csv');
    const created = csvOrderTimestamp(r.created_ts);
    if (!created) continue;
    const order: OrderPublicData = {
      order_id: orderId,
      created_ts: created,
      from_zone: parseOptionalInt(r.from_zone),
      to_zone: parseOptionalInt(r.to_zone),
      trip_distance_m: parseOptionalInt(r.trip_distance_m),
      trip_duration_s: parseOptionalInt(r.trip_duration_s),
      passenger_price: parseOptionalInt(r.passenger_price),
      recommended_price: parseOptionalInt(r.recommended_price),
    };
    const history = ordersById.get(orderId) ?? new Map<string, OrderPublicData | null>();
    // Tied, conflicting rows have no reliable relative order in this CSV format.
    const previous = history.get(created);
    if (previous === undefined) history.set(created, order);
    else if (previous && JSON.stringify(previous) !== JSON.stringify(order)) history.set(created, null);
    ordersById.set(orderId, history);
  }

  const hasFutureColumns =
    feedParsed.fields.includes('reaction_ts') ||
    feedParsed.fields.includes('status') ||
    notifParsed.fields.includes('reaction_ts') ||
    notifParsed.fields.includes('status') ||
    ordersParsed.fields.includes('status') ||
    ordersParsed.fields.includes('final_price') ||
    ordersParsed.fields.includes('cancel_ts');

  if (hasFutureColumns) {
    warnings.push(
      'Обнаружены колонки результата/будущего (status, final_price, reaction_ts, cancel_ts) — они автоматически скрыты от помощника по правилу 4.7.'
    );
  }

  return {
    shifts,
    selectedShift,
    snapshots,
    notifications,
    ordersById,
    isFinalLike: !hasFutureColumns,
    warnings,
  };
}

export async function loadCsvFilesFromFileList(
  files: FileList | File[],
  preferredShiftId?: number
): Promise<LoadedShiftDataset> {
  const fileArray = Array.from(files);
  const byName = new Map<string, File>();

  for (const file of fileArray) {
    const baseName = file.name.split(/[\\/]/).pop()?.toLowerCase() ?? file.name.toLowerCase();
    byName.set(baseName, file);
  }

  const missingFiles = REQUIRED_FILES.filter((name) => !byName.has(name));
  if (missingFiles.length > 0) {
    throw new Error(
      `Не хватает обязательных файлов: ${missingFiles.join(', ')}. Загрузите все 4 файла смены сразу.`
    );
  }

  const [shifts, feed_snapshots, smart_notifications, orders] = await Promise.all([
    byName.get('shifts.csv')!.text(),
    byName.get('feed_snapshots.csv')!.text(),
    byName.get('smart_notifications.csv')!.text(),
    byName.get('orders.csv')!.text(),
  ]);

  return parseCsvBundle({ shifts, feed_snapshots, smart_notifications, orders }, preferredShiftId);
}

export async function loadSampleShiftDataset(): Promise<LoadedShiftDataset> {
  const [shifts, feed_snapshots, smart_notifications, orders] = await Promise.all(
    REQUIRED_FILES.map(async (name) => {
      const resp = await fetch(`/sample-shift/${name}`);
      if (!resp.ok) {
        throw new Error(`Не удалось загрузить демо-файл ${name} (${resp.status})`);
      }
      return resp.text();
    })
  );

  return parseCsvBundle({ shifts, feed_snapshots, smart_notifications, orders });
}
