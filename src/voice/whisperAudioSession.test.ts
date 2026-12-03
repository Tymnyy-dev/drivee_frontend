import { afterEach, expect, it, vi } from 'vitest';
import type { AudioChannelListener } from '../assistant/whisperProtocol';
import { maxOpusFrameBytes, opusPacketDurationMs, OpusFrameBatcher, packOpusFrame } from './opusFrames';
import { WhisperAudioSession } from './whisperAudioSession';

const packet = Uint8Array.of(0xf8, 0xff, 0xfe);
const ts = '2026-12-03 00:00:00';

it('packs the big-endian sequence and enforces protocol sizes and packet duration', () => {
  expect([...new Uint8Array(packOpusFrame(0x1234, [packet]))]).toEqual([0x12, 0x34, 1, 3, ...packet]);
  expect(opusPacketDurationMs(packet)).toBe(20);
  expect(() => packOpusFrame(65536, [packet])).toThrow('номер');
  expect(() => packOpusFrame(0, [])).toThrow('число');
  expect(() => packOpusFrame(0, [new Uint8Array(0)])).toThrow('размер');
  expect(() => packOpusFrame(0, [new Uint8Array(256)])).toThrow('размер');
  expect(() => packOpusFrame(0, Array(256).fill(packet))).toThrow('число');
  expect(() => packOpusFrame(0, Array(64).fill(new Uint8Array(255)))).toThrow('большой');
  expect(packOpusFrame(65535, Array(63).fill(new Uint8Array(255))).byteLength).toBeLessThan(maxOpusFrameBytes);
});

it('checks payload-byte and TOC-duration limits before transmission', () => {
  const send = vi.fn();
  const limitedBytes = new OpusFrameBatcher(3, 1000, send);
  limitedBytes.push(packet);
  expect(() => limitedBytes.push(packet)).toThrow('ограничение');
  const limitedMs = new OpusFrameBatcher(1000, 20, send);
  limitedMs.push(packet);
  expect(() => limitedMs.push(packet)).toThrow('ограничение');
  expect(send).not.toHaveBeenCalled();
});

function setup(lastPacket = true, microphoneDenied = false) {
  let listener!: AudioChannelListener;
  let produce!: (packet: Uint8Array) => void;
  let capture!: (samples: Float32Array) => void;
  const sent: Array<string | ArrayBuffer> = [];
  const closeChannel = vi.fn();
  const onReply = vi.fn();
  const microphone = { start: vi.fn(), flush: vi.fn(async () => {}), close: vi.fn() };
  const encode = vi.fn();
  const session = new WhisperAudioSession({
    openChannel: handlers => {
      listener = handlers;
      return { send: frame => sent.push(frame), close: closeChannel };
    },
    currentTs: () => ts, onState: vi.fn(), onReply,
    createEncoder: async output => {
      produce = output;
      return { sampleRate: 48000, encode, close: vi.fn(),
        flush: async () => { if (lastPacket) output(packet); } };
    },
    prepareMicrophone: async (_, onSamples) => {
      if (microphoneDenied) throw new Error('Нет доступа к микрофону.');
      capture = onSamples;
      return microphone;
    },
  });
  const messages = () => sent.flatMap(frame => typeof frame === 'string' ? [JSON.parse(frame)] : []);
  const reply = (type: string, id: string | undefined, payload: object) =>
    listener.message(JSON.stringify({ type, reply_to_event_id: id, payload }));
  const acknowledge = () => reply('audio_started', messages()[0].event_id, { max_seconds: 15, max_bytes: 90000 });
  return { session, sent, messages, acknowledge, reply, onReply, closeChannel, microphone, encode,
    capture: (samples: Float32Array) => capture(samples),
    packet: () => produce(packet), disconnect: () => listener.disconnected() };
}

afterEach(() => vi.useRealTimers());

it('waits for matching audio_started, batches in order, flushes the tail and correlates transcript and replies', async () => {
  const test = setup();
  await test.session.start();
  expect(test.messages()[0]).toMatchObject({
    type: 'audio_start', ts, payload: { codec: 'opus', sample_rate: 16000 },
  });
  test.reply('audio_started', 'stale', { max_seconds: 15, max_bytes: 90000 });
  test.packet();
  expect(test.sent).toHaveLength(1);
  expect(test.microphone.start).not.toHaveBeenCalled();
  test.acknowledge();
  for (let index = 0; index < 16; index++) test.packet();
  await test.session.stop();
  const frames = test.sent.filter(frame => frame instanceof ArrayBuffer);
  expect(frames.map(frame => new DataView(frame).getUint16(0))).toEqual([0, 1]);
  expect(frames.map(frame => new Uint8Array(frame)[2])).toEqual([15, 2]);
  const [start, end] = test.messages();
  expect(end).toMatchObject({ type: 'audio_end', payload: { last_seq: 1 } });
  expect(end.event_id).not.toBe(start.event_id);
  const transcript = { text: 'Нейтральная фраза', audio_ms: 340, processing_ms: 15 };
  test.reply('transcript', start.event_id, transcript);
  expect(test.session.state.phase).toBe('waiting-transcript');
  test.reply('transcript', end.event_id, transcript);
  expect(test.session.state).toEqual({ phase: 'transcribed', transcript, ts });
  expect(test.reply('assistant_message', end.event_id, { text: 'Ответ' })).toBe(true);
  expect(test.reply('assistant_message', 'text-command', { text: 'Ответ' })).toBe(false);
  expect(test.onReply).toHaveBeenCalledOnce();
  expect(test.messages().map(message => message.type)).toEqual(['audio_start', 'audio_end']);
  test.session.dispose();
  expect(test.closeChannel).toHaveBeenCalledOnce();
});

it('stops at a complete PCM boundary with one trailing Opus packet reserved', async () => {
  const test = setup();
  await test.session.start();
  test.reply('audio_started', test.messages()[0].event_id, { max_seconds: 0.1, max_bytes: 90000 });
  test.capture(new Float32Array(4800));
  expect(test.encode.mock.calls[0][0]).toHaveLength(3840);
  await vi.waitFor(() => expect(test.session.state.phase).toBe('waiting-transcript'));
  expect(test.messages().map(message => message.type)).toEqual(['audio_start', 'audio_end']);
  test.session.dispose();
});

it('times out without audio_started and cancels without sending a binary frame', async () => {
  vi.useFakeTimers();
  const test = setup();
  await test.session.start();
  vi.advanceTimersByTime(5000);
  expect(test.session.state).toMatchObject({ phase: 'error', message: expect.stringContaining('не подтвердил') });
  expect(test.messages().map(message => message.type)).toEqual(['audio_start', 'audio_cancel']);
  expect(test.sent).toHaveLength(2);
});

it('does not begin server recording if microphone permission is refused', async () => {
  const test = setup(true, true);
  await test.session.start();
  expect(test.session.state).toEqual({ phase: 'error', message: 'Нет доступа к микрофону.' });
  expect(test.sent).toEqual([]);
  expect(test.closeChannel).toHaveBeenCalledOnce();
});

it('treats a missing transcript after commit as unconfirmed and never sends cancel or retry', async () => {
  vi.useFakeTimers();
  const test = setup();
  await test.session.start();
  test.acknowledge();
  await test.session.stop();
  vi.advanceTimersByTime(30_000);
  expect(test.session.state.phase).toBe('unconfirmed');
  expect(test.messages().map(message => message.type)).toEqual(['audio_start', 'audio_end']);
});

it('discards empty audio or aborted capture without committing it', async () => {
  const empty = setup(false);
  await empty.session.start();
  empty.acknowledge();
  await empty.session.stop();
  expect(empty.session.state).toEqual({ phase: 'error', message: 'Запись пуста.' });
  expect(empty.messages().map(message => message.type)).toEqual(['audio_start', 'audio_cancel']);

  const cancelled = setup();
  await cancelled.session.start();
  cancelled.acknowledge();
  cancelled.packet();
  expect(cancelled.session.cancel()).toBe(true);
  await cancelled.session.stop();
  expect(cancelled.session.state.phase).toBe('cancelled');
  expect(cancelled.messages().map(message => message.type)).toEqual(['audio_start', 'audio_cancel']);
});

it.each([false, true])('does not resume audio or resend commands after a disconnect (committed=%s)', async committed => {
  const test = setup();
  await test.session.start();
  test.acknowledge();
  if (committed) {
    await test.session.stop();
    expect(test.session.cancel()).toBe(false);
  }
  test.disconnect();
  await test.session.start();
  await test.session.stop();
  expect(test.session.state.phase).toBe(committed ? 'unconfirmed' : 'error');
  expect(test.messages().map(message => message.type)).toEqual(committed ? ['audio_start', 'audio_end'] : ['audio_start']);
});

it.each(['audio_unsupported', 'audio_invalid', 'audio_too_long', 'audio_busy', 'audio_empty', 'transcription_failed'])(
  'surfaces %s without exposing the upstream message', async code => {
    const test = setup();
    await test.session.start();
    test.reply('error', test.messages()[0].event_id, { code, message: 'opaque upstream details' });
    expect(test.session.state).toMatchObject({ phase: 'error' });
    expect(JSON.stringify(test.session.state)).not.toContain('opaque');
  },
);
