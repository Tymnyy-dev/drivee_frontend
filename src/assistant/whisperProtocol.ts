import { validTimestamp } from './shiftProtocol';

export interface AudioChannel {
  send(frame: string | ArrayBuffer): void;
  close(): void;
}

export interface AudioChannelListener {
  message(raw: string): boolean;
  disconnected(): void;
}

export type AudioRequest =
  | { type: 'audio_start'; payload: { codec: 'opus'; sample_rate: 16000; time_zone?: string } }
  | { type: 'audio_end'; payload: { last_seq: number } }
  | { type: 'audio_cancel'; payload: Record<string, never> };

export interface AudioLimits {
  max_seconds: number;
  max_bytes: number;
}

export interface AudioTranscript {
  text: string;
  audio_ms: number;
  processing_ms: number;
}

export const audioErrors = {
  audio_unsupported: 'Серверное распознавание недоступно.',
  audio_invalid: 'Сервер отклонил запись или последовательность кадров.',
  audio_too_long: 'Запись превышает ограничение сервера.',
  audio_busy: 'Сервер распознавания занят.',
  audio_empty: 'Речь не распознана.',
  transcription_failed: 'Серверу не удалось распознать речь.',
};

export function encodeAudioRequest(request: AudioRequest, eventId: string, ts: string): string {
  if (!validTimestamp(ts)) throw new Error('Некорректное время команды помощника.');
  return JSON.stringify({ ...request, event_id: eventId, ts });
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readAudioEnvelope(raw: string) {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!object(value) || typeof value.type !== 'string' || !object(value.payload)) return null;
  const { type, payload, reply_to_event_id } = value;
  return { type, payload, id: typeof reply_to_event_id === 'string' ? reply_to_event_id : undefined };
}

export function readAudioLimits(payload: Record<string, unknown>): AudioLimits | null {
  const { max_seconds, max_bytes } = payload;
  return typeof max_seconds === 'number' && Number.isFinite(max_seconds) && max_seconds > 0 &&
    typeof max_bytes === 'number' && Number.isSafeInteger(max_bytes) && max_bytes > 0
    ? { max_seconds, max_bytes } : null;
}

export function readAudioTranscript(payload: Record<string, unknown>): AudioTranscript | null {
  const { text, audio_ms, processing_ms } = payload;
  return typeof text === 'string' && text.trim().length > 0 &&
    typeof audio_ms === 'number' && Number.isFinite(audio_ms) && audio_ms >= 0 &&
    typeof processing_ms === 'number' && Number.isFinite(processing_ms) && processing_ms >= 0
    ? { text, audio_ms, processing_ms } : null;
}
