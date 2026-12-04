import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { envelopeTs, requestReplayAudio, splitFrames } from './replayAudio';

class MockSocket {
  static instances: MockSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  protocol = 'buddee.driver.v1';
  onopen?: () => void; onclose?: () => void; onerror?: () => void;
  onmessage?: (event: { data: string }) => void;
  sent: unknown[] = [];
  constructor(readonly url: string, readonly protocols: string[]) { MockSocket.instances.push(this); }
  send(data: unknown) { this.sent.push(typeof data === 'string' ? JSON.parse(data) : data); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  reply(message: object) { this.onmessage?.({ data: JSON.stringify(message) }); }
}

function body(frames: number) {
  const parts: number[] = [];
  for (let seq = 0; seq < frames; seq++) parts.push(0, 4, seq >> 8, seq & 255, 1, 0);
  return Uint8Array.from(parts);
}

describe('replay audio request', () => {
  beforeEach(() => { MockSocket.instances = []; vi.stubGlobal('WebSocket', MockSocket); });
  afterEach(() => vi.unstubAllGlobals());

  it('splits length-prefixed frames and checks the sequence', () => {
    expect(splitFrames(body(3))).toHaveLength(3);
    expect(() => splitFrames(Uint8Array.from([0, 4, 0, 1, 1, 0]))).toThrow('audio_invalid');
    expect(() => splitFrames(new Uint8Array())).toThrow('audio_invalid');
  });

  it('formats the envelope time as simulation time', () => {
    expect(envelopeTs('2026-01-02T03:04:05.123456')).toBe('2026-01-02 03:04:05');
    expect(envelopeTs('2026-01-02 03:04:05')).toBe('2026-01-02 03:04:05');
  });

  it('sends audio_start, binary frames and audio_end and returns the assistant reply', async () => {
    const promise = requestReplayAudio('wss://host/ws/shift', 'a'.repeat(32), '10', body(2), '2026-01-02T03:04:05.1');
    const ws = MockSocket.instances[0];
    expect(ws.protocols).toEqual(['buddee.driver.v1', `bearer.${'a'.repeat(32)}`]);
    ws.open();
    const start = ws.sent[0] as { type: string; event_id: string; driver_id: string; ts: string; payload: object };
    expect(start).toMatchObject({ type: 'audio_start', driver_id: 'replay-driver-10', ts: '2026-01-02 03:04:05',
      payload: { codec: 'opus', sample_rate: 16000 } });
    ws.reply({ type: 'audio_started', reply_to_event_id: start.event_id, payload: {} });
    expect(ws.sent).toHaveLength(4);
    expect(ws.sent[1]).toBeInstanceOf(Uint8Array);
    const end = ws.sent[3] as { type: string; event_id: string; payload: object };
    expect(end).toMatchObject({ type: 'audio_end', payload: { last_seq: 1 } });
    ws.reply({ type: 'transcript', reply_to_event_id: end.event_id, payload: { text: 'выбери заказ три' } });
    ws.reply({ type: 'assistant_message', reply_to_event_id: end.event_id, payload: { text: 'Готово', speak: true } });
    await expect(promise).resolves.toEqual({ transcript: 'выбери заказ три', text: 'Готово', speak: true });
  });

  it('rejects with the backend error code', async () => {
    const promise = requestReplayAudio('wss://host/ws/shift', 'a'.repeat(32), '10', body(1));
    const ws = MockSocket.instances[0];
    ws.open();
    const start = ws.sent[0] as { event_id: string };
    ws.reply({ type: 'error', reply_to_event_id: start.event_id, payload: { code: 'driver_not_selected' } });
    await expect(promise).rejects.toThrow('driver_not_selected');
  });
});
