import { expect, it } from 'vitest';
import Papa from 'papaparse';
import { contestLogFilename, contestSpeechRows, logCsvBlob, LOG_CSV_HEADERS, spokenOrderIds } from '../logger';
import { formatRealTs, formatVirtualTs } from '../time';

it('exports comma CSV with exact columns and UTF-8 Cyrillic, quotes, newlines and Unicode', async () => {
  const text = 'Заказы «А», "Б"\n🙂';
  const rows = contestSpeechRows({ speaker: 'assistant', action: 'recommend', bid: 550, text },
    spokenOrderIds('Заказы №101, 102 и 101, 550 рублей.'), 1700000000000, 1234);
  const official = logCsvBlob(rows);
  const bytes = new Uint8Array(await official.arrayBuffer());
  const csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const parsed = Papa.parse(csv, { header: true, skipEmptyLines: true });
  expect(official.type).toBe('text/csv;charset=utf-8');
  expect(Array.from(bytes.slice(0, 3))).toEqual([116, 115, 44]);
  expect(parsed.meta.fields).toEqual([...LOG_CSV_HEADERS]);
  expect(parsed.errors).toEqual([]);
  expect(parsed.data).toEqual([101, 102].map(id => ({
    ts: formatVirtualTs(1700000000000), speaker: 'assistant', order_id: String(id), action: 'recommend',
    bid: '550', text, real_ts: formatRealTs(new Date(performance.timeOrigin + 1234)),
  })));
  const excel = new Uint8Array(await logCsvBlob(rows, true).arrayBuffer());
  expect(Array.from(excel.slice(0, 3))).toEqual([239, 187, 191]);
  expect(excel.slice(3)).toEqual(bytes);
});

it('normalizes spoken confirmations, excludes technical actions and respects a safe team name', () => {
  const phrase = { speaker: 'assistant' as const, action: 'confirm', bid: null, text: 'Подтверждаете?' };
  expect(contestSpeechRows(phrase, [], 1700000000000, 0)[0]).toMatchObject({ action: 'info', order_id: null });
  expect(contestSpeechRows({ ...phrase, action: 'tool_result' }, [101], 1700000000000, 0)).toEqual([]);
  expect(contestSpeechRows({ ...phrase, text: '' }, [], 1700000000000, 0)).toEqual([]);
  expect(contestSpeechRows(phrase, [], 1700000000000, NaN)).toEqual([]);
  expect(contestLogFilename(' Команда 21 ')).toBe('Команда 21_log.csv');
  expect(contestLogFilename('../path')).toBeNull();
});
