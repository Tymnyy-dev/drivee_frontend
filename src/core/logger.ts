import type { LogEntry } from '../types/simulator';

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

export function serializeLogCsv(entries: LogEntry[]): string {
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

export function downloadLogCsv(entries: LogEntry[], shiftId?: number): void {
  const csv = serializeLogCsv(entries);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = shiftId != null ? `log_shift_${shiftId}.csv` : 'log.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
