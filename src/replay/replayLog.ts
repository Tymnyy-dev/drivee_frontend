import { useSyncExternalStore } from 'react';
import { contestLogFilename, downloadLogCsv, serializeLogCsv, type CsvLogEntry } from '../core/logger';
import { formatRealTs } from '../core/time';
import type { LogEntry } from '../types/simulator';
import { envelopeTs } from '../replayVoice/replayAudio';

/**
 * log.csv of the server replay: only the voice dialogue, kept in memory.
 * Rows are the contest format (ts, speaker, order_id, action, bid, text, real_ts).
 */
let rows: CsvLogEntry[] = [];
let version = 0;
const listeners = new Set<() => void>();

function changed() {
  version++;
  listeners.forEach(listener => listener());
}

export interface ReplayLogPhrase {
  speaker: LogEntry['speaker'];
  action: LogEntry['action'];
  text: string;
  orderId?: string | number | null;
  bid?: number | null;
  /** performance.now() moment: the driver finished speaking / the assistant started. */
  at: number;
  /** Simulation time of the feed (`source_ts`). */
  sourceTs?: string;
}

export function appendReplayLog(phrase: ReplayLogPhrase) {
  const text = phrase.text.replace(/\s+/g, ' ').trim();
  if (!text || !Number.isFinite(phrase.at) || phrase.at < 0) return;
  const entry: CsvLogEntry = {
    ts: envelopeTs(phrase.sourceTs),
    speaker: phrase.speaker,
    order_id: phrase.orderId ?? null,
    action: phrase.action,
    bid: phrase.bid ?? null,
    text,
    real_ts: formatRealTs(new Date(performance.timeOrigin + phrase.at)),
  };
  // Keep the log ordered by real time: replies may be written after the next phrase.
  rows = [...rows, entry].sort((a, b) => (a.real_ts < b.real_ts ? -1 : a.real_ts > b.real_ts ? 1 : 0));
  changed();
}

export function clearReplayLog() {
  if (!rows.length) return;
  rows = [];
  changed();
}

export function replayLogRows(): CsvLogEntry[] {
  return rows;
}

export function replayLogCsv(): string {
  return serializeLogCsv(rows);
}

export function exportReplayLog(teamName = '') {
  downloadLogCsv(rows, undefined, contestLogFilename(teamName) ?? 'log.csv');
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useReplayLogCount(): number {
  useSyncExternalStore(subscribe, () => version, () => 0);
  return rows.length;
}
