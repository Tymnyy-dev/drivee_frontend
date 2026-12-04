import { driverProtocol } from '../assistant/wsConfig';
import { replayAccountId } from '../replay/replayCommand';

/** What the backend heard and what the assistant answered. */
export interface VoiceReply {
  transcript: string; text: string; speak: boolean;
  /** performance.now() when the driver's recording ended (set by the voice session). */
  endedAt?: number;
}

const maxFrames = 64;
const maxFrameBytes = 16 * 1024;
const stepTimeoutMs = 15_000;
const replyTimeoutMs = 45_000;

/** Splits an encoded recording into backend frames, each preceded by its `u16` length. */
export function splitFrames(body: Uint8Array): Uint8Array[] {
  const frames: Uint8Array[] = [];
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  for (let offset = 0; offset < body.length;) {
    if (offset + 2 > body.length) throw new Error('audio_invalid');
    const length = view.getUint16(offset);
    offset += 2;
    if (length < 3 || length > maxFrameBytes || offset + length > body.length) throw new Error('audio_invalid');
    const frame = body.subarray(offset, offset + length);
    if (((frame[0] << 8) | frame[1]) !== frames.length) throw new Error('audio_invalid');
    frames.push(frame);
    offset += length;
  }
  if (!frames.length || frames.length > maxFrames) throw new Error('audio_invalid');
  return frames;
}

/** `YYYY-MM-DD HH:mm:ss` simulation time, or the wall clock when the feed has none yet. */
export function envelopeTs(sourceTs?: string): string {
  const match = sourceTs && /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/.exec(sourceTs);
  return match ? `${match[1]} ${match[2]}` : new Date().toISOString().slice(0, 19).replace('T', ' ');
}

type Message = { type?: unknown; reply_to_event_id?: unknown; payload?: Record<string, unknown> };

/**
 * Sends one recording over a short-lived service connection, like buddee_web's
 * service socket: audio_start → binary Opus frames → audio_end → transcript and
 * assistant_message. Rejects with an Error whose message is the backend code.
 */
export function requestReplayAudio(
  url: string, token: string, driverId: string, body: Uint8Array, sourceTs?: string,
  signal?: AbortSignal,
): Promise<VoiceReply> {
  return new Promise<VoiceReply>((resolve, reject) => {
    let frames: Uint8Array[];
    try { frames = splitFrames(body); } catch (error) { reject(error); return; }
    const driver = replayAccountId(driverId);
    const ts = envelopeTs(sourceTs);
    const startId = crypto.randomUUID();
    const endId = crypto.randomUUID();
    let ws: WebSocket;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let transcript: string | undefined;
    let phase: 'connecting' | 'started' | 'ended' = 'connecting';

    const finish = (error?: Error, reply?: VoiceReply) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (error && phase !== 'connecting' && ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'audio_cancel', event_id: crypto.randomUUID(), ts, driver_id: driver, payload: {} }));
      }
      if (ws && ws.readyState <= WebSocket.OPEN) ws.close();
      if (error) reject(error); else resolve(reply!);
    };
    const onAbort = () => finish(new Error('aborted'));
    const wait = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(new Error('unavailable')), ms);
    };
    const envelope = (type: string, event_id: string, payload: object) =>
      JSON.stringify({ type, event_id, ts, driver_id: driver, payload });
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) { onAbort(); return; }

    try {
      ws = new WebSocket(url, [driverProtocol, `bearer.${token}`]);
    } catch {
      finish(new Error('unavailable'));
      return;
    }
    wait(stepTimeoutMs);
    ws.onopen = () => {
      if (ws.protocol !== driverProtocol) { finish(new Error('unauthorized')); return; }
      ws.send(envelope('audio_start', startId, { codec: 'opus', sample_rate: 16000 }));
    };
    ws.onerror = () => finish(new Error(phase === 'connecting' ? 'unauthorized' : 'unavailable'));
    ws.onclose = () => finish(new Error(phase === 'connecting' ? 'unauthorized' : 'unavailable'));
    ws.onmessage = ({ data }) => {
      if (typeof data !== 'string') return;
      let message: Message;
      try { message = JSON.parse(data) as Message; } catch { return; }
      if (typeof message !== 'object' || message === null) return;
      const payload = message.payload ?? {};
      if (message.type === 'error' && (message.reply_to_event_id === startId || message.reply_to_event_id === endId)) {
        finish(new Error(typeof payload.code === 'string' ? payload.code : 'unavailable'));
      } else if (phase === 'connecting' && message.type === 'audio_started' && message.reply_to_event_id === startId) {
        phase = 'started';
        try {
          for (const frame of frames) ws.send(frame);
        } catch {
          finish(new Error('unavailable'));
          return;
        }
        phase = 'ended';
        ws.send(envelope('audio_end', endId, { last_seq: frames.length - 1 }));
        wait(replyTimeoutMs);
      } else if (phase === 'ended' && message.reply_to_event_id === endId) {
        if (message.type === 'transcript' && typeof payload.text === 'string') {
          transcript = payload.text;
        } else if (message.type === 'assistant_message' && transcript !== undefined &&
          typeof payload.text === 'string' && typeof payload.speak === 'boolean') {
          finish(undefined, { transcript, text: payload.text, speak: payload.speak });
        }
      }
    };
  });
}
