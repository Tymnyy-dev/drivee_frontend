import type { LogEntry } from '../types/simulator';
import { formatRealTs, formatVirtualTs } from './time';

export const LOG_CSV_HEADERS = [
  'ts',
  'speaker',
  'order_id',
  'action',
  'bid',
  'text',
  'real_ts',
] as const;

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** Server replay order IDs are strings, so the CSV accepts both. */
export type CsvLogEntry = Omit<LogEntry, 'order_id'> & { order_id: number | string | null };

export function serializeLogCsv(entries: CsvLogEntry[]): string {
  const lines: string[] = [LOG_CSV_HEADERS.join(',')];
  for (const row of entries) {
    const cells = [
      row.ts,
      row.speaker,
      row.order_id != null ? String(row.order_id) : '',
      row.action,
      row.bid != null ? String(row.bid) : '',
      row.text,
      row.real_ts,
    ].map(escapeCsvCell);
    lines.push(cells.join(','));
  }
  return `${lines.join('\n')}\n`;
}

export function contestLogFilename(teamName: string): string | null {
  const name = teamName.trim();
  return name && !/[<>:"/\\|?*\x00-\x1f\x7f]/.test(name) ? `${name}_log.csv` : null;
}

/** Explicitly named order numbers only. Availability is checked by the caller. */
export function spokenOrderIds(text: string): number[] {
  const groups = text.matchAll(/(?:^|[^\p{L}\p{N}])заказ(?:ы|ов|а)?\s+(?:[№#]\s*)?(\d+(?:(?:\s+и\s+|,\s*)(?:[№#]\s*)?\d+)*)(?!\d)/giu);
  return [...groups].flatMap(match => {
    const numbers = [...match[1].matchAll(/\d+/g)];
    const after = text.slice(match.index + match[0].length);
    // A trailing number with a price, distance or duration unit is not an order ID.
    if (/^\s*(?:[.,]\d+\s*)?(?:₽|руб|км|метр|минут|секунд)/i.test(after)) numbers.pop();
    return numbers.map(item => Number(item[0]));
  });
}

export function contestSpeechRows(
  phrase: Omit<LogEntry, 'ts' | 'real_ts' | 'order_id'>,
  orderIds: readonly number[],
  virtualMs: number,
  speechAt: number,
): LogEntry[] {
  if (!phrase.text.trim() || !Number.isFinite(speechAt) || speechAt < 0 || !Number.isFinite(virtualMs)) return [];
  const action = phrase.speaker === 'driver' ? 'command'
    : ['info', 'confirm', 'answer'].includes(phrase.action) ? 'info' : phrase.action;
  if (phrase.speaker === 'assistant' && !['announce', 'recommend', 'info'].includes(action)) return [];
  const ids = [...new Set(orderIds.filter(id => Number.isSafeInteger(id) && id > 0))];
  const ts = formatVirtualTs(virtualMs);
  const real_ts = formatRealTs(new Date(performance.timeOrigin + speechAt));
  return (ids.length ? ids : [null]).map(order_id => ({ ...phrase, action, order_id, ts, real_ts }));
}

export function logCsvBlob(entries: CsvLogEntry[], excel = false): Blob {
  return new Blob([excel ? '\uFEFF' : '', serializeLogCsv(entries)], { type: 'text/csv;charset=utf-8' });
}

export function downloadLogCsv(entries: CsvLogEntry[], shiftId?: number, filename?: string, excel = false): void {
  const blob = logCsvBlob(entries, excel);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename ?? (shiftId != null ? `log_shift_${shiftId}.csv` : 'log.csv');
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
