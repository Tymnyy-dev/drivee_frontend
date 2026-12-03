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
  shifts?: string;
  feed_snapshots: string;
  smart_notifications: string;
  orders: string;
  zone_distances?: string;
}

const LEGACY_FILES = [
  'shifts.csv',
  'feed_snapshots.csv',
  'smart_notifications.csv',
  'orders.csv',
] as const;

const FINAL_FILES = ['zone_distances.csv', 'feed_snapshots.csv', 'smart_notifications.csv', 'orders.csv'] as const;

const REQUIRED_COLUMNS: Record<(typeof LEGACY_FILES | typeof FINAL_FILES)[number], string[]> = {
  'shifts.csv': ['shift_id', 'driver_id', 'shift_start'],
  'zone_distances.csv': ['zone_a', 'zone_b', 'distance_km'],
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
  filename: keyof typeof REQUIRED_COLUMNS
): { rows: Record<string, string>[]; fields: string[] } {
  const result = Papa.parse<Record<string, string>>(csvText, {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: (h) => h.replace(/^\uFEFF/, '').trim(),
  });

  if (result.errors.length > 0) {
    throw new Error(`Ошибка разбора ${filename}: ${result.errors[0].message}`);
  }
  if (Object.keys(result.meta.renamedHeaders ?? {}).length > 0) {
    throw new Error(`Повторяющиеся колонки в ${filename}.`);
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

function parseOrderIds(raw: string | undefined, contest: boolean): number[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  return trimmed
    .split(';')
    .map((part) => contest ? positiveId(part, 'order_ids', 'feed_snapshots.csv')
      : parseRequiredInt(part, 'order_ids', 'feed_snapshots.csv'));
}

function positiveId(raw: string | undefined, field: string, file: string): number {
  const value = parseRequiredInt(raw, field, file);
  if (!/^\d+$/.test(raw?.trim() ?? '') || value <= 0) {
    throw new Error(`Некорректный ${field} в ${file}: ожидается положительное целое ID.`);
  }
  return value;
}

function inferShift(
  feed: Record<string, string>[],
  notifications: Record<string, string>[],
  preferredShiftId?: number,
) {
  const events = [
    ...feed.map(row => ({ row, ts: row.ts, file: 'feed_snapshots.csv' })),
    ...notifications.map(row => ({ row, ts: row.sent_ts, file: 'smart_notifications.csv' })),
  ];
  let identity: { shift_id: number; driver_id: number } | undefined;
  let firstEventTs = '';
  let lastEventTs = '';
  for (const { row, ts, file } of events) {
    const shift_id = positiveId(row.shift_id, 'shift_id', file);
    const driver_id = positiveId(row.driver_id, 'driver_id', file);
    if ((identity && (shift_id !== identity.shift_id || driver_id !== identity.driver_id)) ||
        (preferredShiftId != null && shift_id !== preferredShiftId)) {
      throw new Error('Без shifts.csv файлы должны описывать одну и ту же пару shift_id и driver_id.');
    }
    identity ??= { shift_id, driver_id };
    const timestamp = csvOrderTimestamp(ts);
    if (!timestamp) throw new Error(`Некорректное время события в ${file}.`);
    if (!firstEventTs || timestamp < firstEventTs) firstEventTs = timestamp;
    if (!lastEventTs || timestamp > lastEventTs) lastEventTs = timestamp;
  }
  if (!identity) throw new Error('Без shifts.csv нужна хотя бы одна строка ленты или уведомления.');
  return {
    shift: { ...identity, shift_start: firstEventTs, shift_end: null },
    observedWindow: { firstEventTs, lastEventTs },
  };
}

function parseZoneDistances(csv: string): NonNullable<LoadedShiftDataset['zoneDistances']> {
  const distances = new Map<string, number>();
  return parseCsvTable(csv, 'zone_distances.csv').rows.map((row, index) => {
    const zone_a = row.zone_a.trim();
    const zone_b = row.zone_b.trim();
    const raw = row.distance_km.trim();
    const distance_km = Number(raw);
    if (!zone_a || !zone_b || zone_a.length > 32 || zone_b.length > 32 ||
        !/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) ||
        !Number.isFinite(distance_km) || (zone_a === zone_b && distance_km !== 0)) {
      throw new Error(`Некорректное расстояние в zone_distances.csv, строка ${index + 2}.`);
    }
    const key = JSON.stringify([zone_a, zone_b].sort());
    const previous = distances.get(key);
    if (previous !== undefined && previous !== distance_km) {
      throw new Error(`Противоречивые расстояния в zone_distances.csv, строка ${index + 2}.`);
    }
    distances.set(key, distance_km);
    return { zone_a, zone_b, distance_km };
  });
}

export function parseCsvBundle(
  bundle: CsvTextBundle,
  preferredShiftId?: number
): LoadedShiftDataset {
  const warnings: string[] = [];

  const contest = bundle.shifts === undefined;
  if (contest && bundle.zone_distances === undefined) {
    throw new Error('Без shifts.csv требуется zone_distances.csv.');
  }
  const zoneDistances = bundle.zone_distances === undefined ? undefined : parseZoneDistances(bundle.zone_distances);
  const feedParsed = parseCsvTable(bundle.feed_snapshots, 'feed_snapshots.csv');
  const notifParsed = parseCsvTable(bundle.smart_notifications, 'smart_notifications.csv');
  const ordersParsed = parseCsvTable(bundle.orders, 'orders.csv');

  const inferred = contest ? inferShift(feedParsed.rows, notifParsed.rows, preferredShiftId) : undefined;
  const shifts: ShiftRow[] = bundle.shifts === undefined ? [inferred!.shift] : parseCsvTable(bundle.shifts, 'shifts.csv').rows.map((r) => ({
    shift_id: parseRequiredInt(r.shift_id, 'shift_id', 'shifts.csv'),
    driver_id: parseRequiredInt(r.driver_id, 'driver_id', 'shifts.csv'),
    shift_start: r.shift_start.trim(),
    shift_end: r.shift_end?.trim() || null,
  }));
  if (shifts.length === 0) throw new Error('В файле shifts.csv нет ни одной смены.');
  if (inferred) {
    warnings.push('Границы смены отсутствуют. Старт по первому событию, последнее событие не задаёт время окончания смены.');
  }

  const selectedShift =
    (preferredShiftId != null
      ? shifts.find((s) => s.shift_id === preferredShiftId)
      : undefined) ?? shifts[0];

  const targetShiftId = selectedShift.shift_id;

  const snapshots: FeedSnapshotRow[] = feedParsed.rows
    .map((r, idx): FeedSnapshotRow | null => {
      const shiftId = parseRequiredInt(r.shift_id, 'shift_id', 'feed_snapshots.csv');
      if (shiftId !== targetShiftId) return null;
      const orderIds = parseOrderIds(r.order_ids, contest);
      const pickupM = r.pickup_m?.trim() ? r.pickup_m.split(';').map(parseOptionalInt) : [];
      if (contest && new Set(orderIds).size !== orderIds.length) {
        throw new Error(`Повторяющиеся order_ids в feed_snapshots.csv, строка ${idx + 2}.`);
      }
      if (orderIds.length !== pickupM.length) {
        if (contest && pickupM.length > 0) {
          throw new Error(`Несовпадающие order_ids и pickup_m в feed_snapshots.csv, строка ${idx + 2}.`);
        }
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
        radius_m: parseOptionalInt(r.radius_m) ?? (contest ? null : 0),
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
        order_id: contest ? positiveId(r.order_id, 'order_id', 'smart_notifications.csv')
          : parseRequiredInt(r.order_id, 'order_id', 'smart_notifications.csv'),
        sent_ts: sentTs,
        driver_zone: parseOptionalInt(r.driver_zone),
        price: parseOptionalInt(r.price),
        pickup_m: parseRequiredInt(r.pickup_m, 'pickup_m', 'smart_notifications.csv'),
        pickup_duration_s: parseOptionalInt(r.pickup_duration_s ?? ''),
        wave: parseOptionalInt(r.wave) ?? (contest ? null : 1),
      };
    })
    .filter((item): item is SmartNotificationRow => item !== null);

  const ordersById = new Map<number, Map<string, OrderPublicData | null>>();
  const orderIdsInFile = new Set<number>();
  for (const r of ordersParsed.rows) {
    const orderId = contest ? positiveId(r.order_id, 'order_id', 'orders.csv')
      : parseRequiredInt(r.order_id, 'order_id', 'orders.csv');
    if (contest) orderIdsInFile.add(orderId);
    const created = csvOrderTimestamp(r.created_ts);
    if (contest && !created && r.created_ts.trim()) throw new Error('Некорректный created_ts в orders.csv.');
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
  if (contest) {
    for (const source of [
      { file: 'feed_snapshots.csv', ids: snapshots.flatMap(row => row.order_ids) },
      { file: 'smart_notifications.csv', ids: notifications.map(row => row.order_id) },
    ]) {
      for (const id of source.ids) {
        if (!orderIdsInFile.has(id)) throw new Error(`Заказ ${id} из ${source.file} отсутствует в orders.csv.`);
      }
    }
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
    observedWindow: inferred?.observedWindow,
    zoneDistances,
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

  const missingFiles = (byName.has('shifts.csv') ? LEGACY_FILES : FINAL_FILES).filter((name) => !byName.has(name));
  if (missingFiles.length > 0) {
    throw new Error(
      `Не хватает обязательных файлов: ${missingFiles.join(', ')}. Загрузите все 4 файла смены сразу.`
    );
  }

  const [shifts, feed_snapshots, smart_notifications, orders, zone_distances] = await Promise.all([
    byName.get('shifts.csv')?.text(),
    byName.get('feed_snapshots.csv')!.text(),
    byName.get('smart_notifications.csv')!.text(),
    byName.get('orders.csv')!.text(),
    byName.get('zone_distances.csv')?.text(),
  ]);

  return parseCsvBundle({ shifts, feed_snapshots, smart_notifications, orders, zone_distances }, preferredShiftId);
}

export async function loadSampleShiftDataset(): Promise<LoadedShiftDataset> {
  const [shifts, feed_snapshots, smart_notifications, orders] = await Promise.all(
    LEGACY_FILES.map(async (name) => {
      const resp = await fetch(`/sample-shift/${name}`);
      if (!resp.ok) {
        throw new Error(`Не удалось загрузить демо-файл ${name} (${resp.status})`);
      }
      return resp.text();
    })
  );

  return parseCsvBundle({ shifts, feed_snapshots, smart_notifications, orders });
}
