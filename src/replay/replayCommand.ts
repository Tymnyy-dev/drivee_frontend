import { driverProtocol } from '../assistant/wsConfig';

export type ReplayCommandType = 'replay_shift_start' | 'replay_shift_end' | 'buddee_accept' | 'buddee_hide';
export type ReplayCommandResult =
  | { ok: true }
  | { ok: false; reason: 'unauthorized' | 'busy' | 'no_selection' | 'unavailable' | 'not_selected' }
  /** The backend refused the offer answer; `status` is its code, e.g. `already_decided`. */
  | { ok: false; reason: 'rejected'; status: string };

const commandTimeoutMs = 20_000;

export const replayAccountId = (driverId: string) =>
  /^replay-driver-\d{1,19}$/.test(driverId) ? driverId : `replay-driver-${driverId}`;

function virtualTs(): string {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Sends one command of a historical driver over a short-lived service connection
 * (same protocol as buddee_web's service socket, but straight from the browser).
 */
export function sendReplayCommand(
  url: string, token: string, type: ReplayCommandType, driverId: string, payload: object,
  signal?: AbortSignal,
): Promise<ReplayCommandResult> {
  return new Promise(resolve => {
    const eventId = crypto.randomUUID();
    const driver = replayAccountId(driverId);
    let ws: WebSocket | undefined;
    let done = false;
    const finish = (result: ReplayCommandResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (ws && ws.readyState <= WebSocket.OPEN) ws.close();
      resolve(result);
    };
    const onAbort = () => finish({ ok: false, reason: 'unavailable' });
    const timer = setTimeout(() => finish({ ok: false, reason: 'unavailable' }), commandTimeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) return onAbort();
    try {
      ws = new WebSocket(url, [driverProtocol, `bearer.${token}`]);
    } catch {
      return finish({ ok: false, reason: 'unavailable' });
    }
    let opened = false;
    ws.onopen = () => {
      opened = true;
      if (ws!.protocol !== driverProtocol) return finish({ ok: false, reason: 'unauthorized' });
      ws!.send(JSON.stringify({ type, event_id: eventId, ts: virtualTs(), driver_id: driver, payload }));
    };
    ws.onerror = () => finish({ ok: false, reason: opened ? 'unavailable' : 'unauthorized' });
    ws.onclose = () => finish({ ok: false, reason: opened ? 'unavailable' : 'unauthorized' });
    ws.onmessage = ({ data }) => {
      if (typeof data !== 'string') return;
      let message: unknown;
      try { message = JSON.parse(data); } catch { return; }
      if (typeof message !== 'object' || message === null) return;
      const m = message as { type?: unknown; reply_to_event_id?: unknown; payload?: { status?: unknown; code?: unknown } };
      if (m.reply_to_event_id !== eventId) return;
      if (m.type === 'error') {
        finish({ ok: false, reason: m.payload?.code === 'driver_not_selected' ? 'not_selected' : 'unavailable' });
      } else if (m.type === type) {
        const status = m.payload?.status;
        if (status === 'ok') finish({ ok: true });
        else if (type === 'buddee_accept' || type === 'buddee_hide') {
          finish({ ok: false, reason: 'rejected', status: typeof status === 'string' ? status : 'unknown' });
        } else if (status === 'busy' || status === 'no_selection') finish({ ok: false, reason: status });
        else finish({ ok: false, reason: 'unavailable' });
      }
    };
  });
}
