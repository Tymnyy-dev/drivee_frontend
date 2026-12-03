import { describe, expect, it } from 'vitest';
import feed_snapshots from './fixtures/final_shift/feed_snapshots.csv?raw';
import smart_notifications from './fixtures/final_shift/smart_notifications.csv?raw';
import orders from './fixtures/final_shift/orders.csv?raw';
import zone_distances from './fixtures/final_shift/zone_distances.csv?raw';
import shifts from '../../../public/sample-shift/shifts.csv?raw';
import { loadCsvFilesFromFileList, parseCsvBundle } from '../csvLoader';
import { buildTimeline, enrichOrder, initialSnapshot } from '../timeline';
import { parseCsvTimestampMs } from '../time';

const fixture = { feed_snapshots, smart_notifications, orders, zone_distances };
const notificationsHeader = smart_notifications.trim().split(/\r?\n/)[0] + '\n';
const asFiles = () => Object.entries(fixture).map(([name, content]) => new File([content], `${name}.csv`));

describe('final_shift CSV import', () => {
  it('loads exactly the four demo-derived files without shifts.csv or outcome columns', async () => {
    const files = asFiles();
    expect(files.map(file => file.name)).toEqual([
      'feed_snapshots.csv', 'smart_notifications.csv', 'orders.csv', 'zone_distances.csv',
    ]);
    const dataset = await loadCsvFilesFromFileList(files);
    expect(dataset.selectedShift).toEqual({
      shift_id: 99001, driver_id: 701, shift_start: '2026-03-14 18:00:04', shift_end: null,
    });
    expect(dataset.observedWindow).toEqual({
      firstEventTs: '2026-03-14 18:00:04', lastEventTs: '2026-03-14 18:00:58',
    });
    expect(dataset.zoneDistances?.[1]).toEqual({ zone_a: '12', zone_b: '4', distance_km: 3.2 });
    expect(dataset.isFinalLike).toBe(true);
    expect(dataset.notifications[0]).not.toHaveProperty('reaction_ts');
    expect(dataset.notifications[0]).not.toHaveProperty('status');
    const order = dataset.ordersById.get(103)?.get('2026-03-14 18:00:11');
    expect(order).toBeDefined();
    for (const column of ['status', 'final_price', 'cancel_ts']) expect(order).not.toHaveProperty(column);
    const { events, endMs } = buildTimeline(dataset);
    expect(events.map(({ kind }) => kind)).toEqual([
      'shift_start', 'feed_update', 'feed_update', 'notification',
      'feed_update', 'feed_update', 'feed_update', 'notification',
    ]);
    expect(dataset.snapshots[4].order_ids).toEqual([105, 106]);
    expect(endMs - parseCsvTimestampMs(dataset.observedWindow!.lastEventTs)).toBe(15_000);
  });

  it('supports a header-only notification file and a legacy bundle with explicit start time', () => {
    expect(parseCsvBundle({ ...fixture, smart_notifications: notificationsHeader }).notifications).toEqual([]);
    const { zone_distances: _, ...legacy } = fixture;
    const dataset = parseCsvBundle({ ...legacy, shifts });
    expect(dataset.selectedShift.shift_start).toBe('2026-03-14 18:00:00');
    expect(dataset.observedWindow).toBeUndefined();
  });

  it('keeps blank radius, wave and unavailable details unknown', () => {
    const dataset = parseCsvBundle({
      ...fixture,
      feed_snapshots: feed_snapshots.replace(',12,2000,101;102,', ',,,101;102,'),
      smart_notifications: smart_notifications.replace(',560,1100,1', ',,1100,'),
      orders: orders.replace('101,2026-03-14 17:59:50,12,4,3200,480,220,240', '101,,,,,,,'),
    });
    expect(dataset.snapshots[0]).toMatchObject({ radius_m: null, driver_zone: null });
    expect(dataset.notifications[0]).toMatchObject({ wave: null, price: null });
    expect(enrichOrder(101, 850, dataset.ordersById, dataset.snapshots[0].ts))
      .toMatchObject({ order_id: 101, pickup_m: 850, created_ts: null, passenger_price: null });
  });

  it('accepts references to subsequent versions without exposing them early', () => {
    const dataset = parseCsvBundle({
      ...fixture,
      smart_notifications: smart_notifications.replace('18:00:18', '18:00:02'),
    });
    expect(initialSnapshot(dataset)).toBeUndefined();
    const { events } = buildTimeline(dataset);
    expect(events[0]).toMatchObject({ kind: 'shift_start', driverZone: null, ts: '2026-03-14 18:00:02' });
    expect(events[1]).toMatchObject({ kind: 'notification', ts: '2026-03-14 18:00:02' });
    expect(enrichOrder(103, 1100, dataset.ordersById, events[1].ts))
      .toMatchObject({ created_ts: null, to_zone: null, recommended_price: null });
    expect(enrichOrder(103, 1100, dataset.ordersById, '2026-03-14 18:00:14'))
      .toMatchObject({ created_ts: '2026-03-14 18:00:11', to_zone: 25, recommended_price: 520 });
  });

  it.each([
    ['missing driver ID', { feed_snapshots: feed_snapshots.replace('99001,701,', '99001,,') }, /driver_id/],
    ['mixed shift IDs', { feed_snapshots: feed_snapshots.replace('99001,701,', '99002,701,') }, /shift_id и driver_id/],
    ['mixed driver IDs', { smart_notifications: smart_notifications.replace('99001,701,', '99001,702,') }, /shift_id и driver_id/],
    ['invalid calendar date', { feed_snapshots: feed_snapshots.replace('2026-03-14', '2026-02-30') }, /время события/],
    ['missing field', { feed_snapshots: feed_snapshots.replace('101;102,850;1750', '101;102') }, /разбора/],
    ['unknown feed order', { feed_snapshots: feed_snapshots.replace('101;102,', '999;102,') }, /999.*orders.csv/],
    ['unknown notification order', { smart_notifications: smart_notifications.replace(',103,', ',999,') }, /999.*orders.csv/],
    ['duplicate order', { feed_snapshots: feed_snapshots.replace('101;102,', '101;101,') }, /Повторяющиеся order_ids/],
    ['negative distance', { zone_distances: 'zone_a,zone_b,distance_km\n12,4,-1' }, /расстояние/],
    ['conflicting reversed pair', { zone_distances: 'zone_a,zone_b,distance_km\n12,4,3.2\n4,12,2.3' }, /Противоречивые/],
  ])('rejects %s', (_case, override, error) => {
    expect(() => parseCsvBundle({ ...fixture, ...override })).toThrow(error);
  });

  it('requires a distance file when there is no shifts.csv and rejects an unavailable selected ID', async () => {
    const files = asFiles().filter(file => file.name !== 'zone_distances.csv');
    await expect(loadCsvFilesFromFileList(files)).rejects.toThrow(/zone_distances.csv/);
    expect(() => parseCsvBundle(fixture, 99002)).toThrow(/shift_id/);
  });
});
