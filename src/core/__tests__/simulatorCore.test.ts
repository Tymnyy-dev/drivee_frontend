import { describe, expect, it } from 'vitest';
import { parseCsvBundle } from '../csvLoader';
import { LOG_CSV_HEADERS, serializeLogCsv } from '../logger';
import { buildTimeline, diffOrderIds } from '../timeline';

describe('csvLoader', () => {
  it('parses final-like CSVs without reaction_ts, status, final_price, cancel_ts and handles empty zone/lists', () => {
    const dataset = parseCsvBundle({
      shifts: 'shift_id,driver_id,shift_start\n1,10,2026-03-14 18:00:00\n',
      feed_snapshots: [
        'shift_id,driver_id,ts,driver_zone,radius_m,order_ids,pickup_m',
        '1,10,2026-03-14 18:00:05,,2000,,',
        '1,10,2026-03-14 18:00:10,5,2500,101;102,400;1200',
      ].join('\n'),
      smart_notifications: [
        'shift_id,driver_id,order_id,sent_ts,driver_zone,price,pickup_m,wave',
        '1,10,102,2026-03-14 18:00:10,,550,1200,1',
      ].join('\n'),
      orders: [
        'order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price,recommended_price',
        '101,2026-03-14 17:59:50,5,7,3000,420,280,270',
        '102,2026-03-14 18:00:02,5,12,9500,900,550,510',
      ].join('\n'),
    });

    expect(dataset.isFinalLike).toBe(true);
    expect(dataset.snapshots).toHaveLength(2);
    expect(dataset.snapshots[0].driver_zone).toBeNull();
    expect(dataset.snapshots[0].order_ids).toEqual([]);
    expect(dataset.snapshots[1].order_ids).toEqual([101, 102]);
    expect(dataset.notifications[0].driver_zone).toBeNull();
  });

  it('strips future columns in full-format CSVs per rule 4.7', () => {
    const dataset = parseCsvBundle({
      shifts: 'shift_id,driver_id,shift_start,shift_end,rides,earnings\n1,10,2026-03-14 18:00:00,2026-03-14 22:00:00,8,4200\n',
      feed_snapshots: 'shift_id,driver_id,ts,driver_zone,radius_m,order_ids,pickup_m,reaction_ts,status\n1,10,2026-03-14 18:00:05,5,2000,101,400,,\n',
      smart_notifications: 'shift_id,driver_id,order_id,sent_ts,reaction_ts,status,driver_zone,price,pickup_m,wave\n1,10,101,2026-03-14 18:00:06,2026-03-14 18:00:08,accept,5,300,400,1\n',
      orders: 'order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price,recommended_price,status,final_price,cancel_ts\n101,2026-03-14 17:59:50,5,7,3000,420,300,290,done,320,\n',
    });

    expect(dataset.isFinalLike).toBe(false);
    const order = dataset.ordersById.get(101)!.get('2026-03-14 17:59:50') as unknown as Record<string, unknown>;
    expect(order.status).toBeUndefined();
    expect(order.final_price).toBeUndefined();
    expect(order.cancel_ts).toBeUndefined();
  });

  it('throws clear error when required column is missing', () => {
    expect(() =>
      parseCsvBundle({
        shifts: 'shift_id,driver_id,shift_start\n1,10,2026-03-14 18:00:00\n',
        feed_snapshots: 'shift_id,driver_id,ts,driver_zone,radius_m,order_ids\n',
        smart_notifications: 'shift_id,driver_id,order_id,sent_ts,driver_zone,price,pickup_m,wave\n',
        orders: 'order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price,recommended_price\n',
      })
    ).toThrow(/pickup_m/);
  });
});

describe('timeline & diff', () => {
  it('orders events at identical timestamps deterministically (shift_start -> feed_update -> notification)', () => {
    const dataset = parseCsvBundle({
      shifts: 'shift_id,driver_id,shift_start\n1,10,2026-03-14 18:00:00\n',
      feed_snapshots: [
        'shift_id,driver_id,ts,driver_zone,radius_m,order_ids,pickup_m',
        '1,10,2026-03-14 18:00:00,5,2000,101,400',
        '1,10,2026-03-14 18:00:00,5,2500,101;102,400;900',
      ].join('\n'),
      smart_notifications: [
        'shift_id,driver_id,order_id,sent_ts,driver_zone,price,pickup_m,wave',
        '1,10,102,2026-03-14 18:00:00,5,550,900,1',
      ].join('\n'),
      orders: [
        'order_id,created_ts,from_zone,to_zone,trip_distance_m,trip_duration_s,passenger_price,recommended_price',
        '101,2026-03-14 17:59:50,5,7,3000,420,280,270',
        '102,2026-03-14 17:59:55,5,12,9500,900,550,510',
      ].join('\n'),
    });

    const { events } = buildTimeline(dataset);
    expect(events.map((e) => e.kind)).toEqual([
      'shift_start',
      'feed_update',
      'feed_update',
      'notification',
    ]);
  });

  it('computes added and removed order ids between snapshots', () => {
    expect(diffOrderIds([101, 102], [102, 103])).toEqual({
      added: [103],
      removed: [101],
    });
  });
});

describe('log.csv serializer', () => {
  it('writes exact document columns and escapes commas and quotes', () => {
    const csv = serializeLogCsv([
      {
        ts: '2026-03-14 18:00:10',
        speaker: 'assistant',
        order_id: 102,
        action: 'recommend',
        bid: 550,
        text: 'Зона 12, подача 1.2 км, "выгодно"',
        real_ts: '2026-11-28 21:05:10.123',
      },
      {
        ts: '2026-03-14 18:00:12',
        speaker: 'driver',
        order_id: null,
        action: 'command',
        bid: null,
        text: 'сколько я заработал',
        real_ts: '2026-11-28 21:05:12.450',
      },
    ]);

    const lines = csv.trim().split('\n');
    expect(lines[0]).toBe(LOG_CSV_HEADERS.join(','));
    expect(lines[1]).toBe(
      '2026-03-14 18:00:10,assistant,102,recommend,550,"Зона 12, подача 1.2 км, ""выгодно""",2026-11-28 21:05:10.123'
    );
    expect(lines[2]).toBe(
      '2026-03-14 18:00:12,driver,,command,,сколько я заработал,2026-11-28 21:05:12.450'
    );
  });
});
