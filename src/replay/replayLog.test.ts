import { beforeEach, describe, expect, it } from 'vitest';
import { appendReplayLog, clearReplayLog, replayLogCsv, replayLogRows } from './replayLog';

const sourceTs = '2026-01-02T10:00:05';

describe('server replay log.csv', () => {
  beforeEach(clearReplayLog);

  it('writes the contest header and string order ids', () => {
    appendReplayLog({ speaker: 'driver', action: 'command', text: 'Выбери заказ 3', at: 1000, sourceTs, orderId: 'ord-7' });
    const [header, row] = replayLogCsv().trim().split('\n');
    expect(header).toBe('ts,speaker,order_id,action,bid,text,real_ts');
    expect(row).toMatch(/^2026-01-02 10:00:05,driver,ord-7,command,,Выбери заказ 3,\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}$/);
  });

  it('orders rows by real time, skips empty text and quotes commas', () => {
    appendReplayLog({ speaker: 'assistant', action: 'info', text: 'Принять, да?', at: 3000, sourceTs, bid: 450 });
    appendReplayLog({ speaker: 'driver', action: 'command', text: 'прими', at: 2000, sourceTs });
    appendReplayLog({ speaker: 'driver', action: 'command', text: '   ', at: 4000, sourceTs });
    expect(replayLogRows().map(row => row.speaker)).toEqual(['driver', 'assistant']);
    expect(replayLogCsv()).toContain(',assistant,,info,450,"Принять, да?",');
  });

  it('keeps the announce action', () => {
    appendReplayLog({ speaker: 'assistant', action: 'announce', text: 'Из А до Б за 450 рублей, выгодно.', at: 1000, sourceTs, orderId: '7' });
    expect(replayLogRows()[0]).toMatchObject({ action: 'announce', order_id: '7' });
  });

  it('keeps the recommend action', () => {
    appendReplayLog({ speaker: 'assistant', action: 'recommend', text: 'Выгодный заказ из А до Б, 450 рублей.', at: 1000, sourceTs, orderId: '7' });
    expect(replayLogRows()[0]).toMatchObject({ action: 'recommend', order_id: '7' });
  });
});
