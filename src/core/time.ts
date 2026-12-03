const TS_REGEX = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/;

export function validTimestamp(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return false;
  const iso = value.replace(' ', 'T') + '.000Z';
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) && date.toISOString() === iso;
}

/** Canonical wall-clock seconds shared by CSV order rows and their observing events. */
export function csvOrderTimestamp(value: string | undefined): string | null {
  const timestamp = value?.trim().replace('T', ' ');
  return timestamp && validTimestamp(timestamp) ? timestamp : null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad3(n: number): string {
  return String(n).padStart(3, '0');
}

/**
 * Parses "YYYY-MM-DD HH:MM:SS" as local wall-clock time in milliseconds.
 */
export function parseCsvTimestampMs(ts: string): number {
  const trimmed = ts.trim();
  const match = TS_REGEX.exec(trimmed);
  if (!match) {
    const fallback = Date.parse(trimmed);
    if (Number.isNaN(fallback)) {
      throw new Error(`Некорректный формат времени: "${ts}" (ожидается YYYY-MM-DD HH:MM:SS)`);
    }
    return fallback;
  }
  const [, y, m, d, hh, mm, ss] = match;
  return new Date(
    Number(y),
    Number(m) - 1,
    Number(d),
    Number(hh),
    Number(mm),
    Number(ss),
    0
  ).getTime();
}

export function formatVirtualTs(ms: number): string {
  const d = new Date(ms);
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  );
}

/**
 * Formats real wall-clock timestamp with milliseconds: YYYY-MM-DD HH:MM:SS.SSS
 */
export function formatRealTs(date: Date = new Date()): string {
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ` +
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${pad3(
      date.getMilliseconds()
    )}`
  );
}

export function formatDurationSeconds(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '—';
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `${mins} мин`;
  const h = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${h} ч ${rem} мин` : `${h} ч`;
}

export function formatDistanceMeters(meters: number | null | undefined): string {
  if (meters == null || !Number.isFinite(meters)) return '—';
  if (meters < 1000) return `${Math.round(meters)} м`;
  return `${(meters / 1000).toFixed(1)} км`;
}
