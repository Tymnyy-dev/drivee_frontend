export const maxOpusFrameBytes = 16 * 1024;
const maxSequence = 0xffff;
const maxPacketBytes = 0xff;
const headerBytes = 3;

function checkPacket(packet: Uint8Array): void {
  if (packet.length === 0 || packet.length > maxPacketBytes) throw new Error('Недопустимый размер Opus-пакета.');
}

export function packOpusFrame(sequence: number, packets: readonly Uint8Array[]): ArrayBuffer {
  if (!Number.isInteger(sequence) || sequence < 0 || sequence > maxSequence) {
    throw new Error('Недопустимый номер аудиокадра.');
  }
  if (!packets.length || packets.length > 255) throw new Error('Недопустимое число Opus-пакетов.');
  let size = headerBytes;
  for (const packet of packets) {
    checkPacket(packet);
    size += 1 + packet.length;
  }
  if (size > maxOpusFrameBytes) throw new Error('Аудиокадр слишком большой.');
  const frame = new Uint8Array(size);
  new DataView(frame.buffer).setUint16(0, sequence, false);
  frame[2] = packets.length;
  let offset = headerBytes;
  for (const packet of packets) {
    frame[offset++] = packet.length;
    frame.set(packet, offset);
    offset += packet.length;
  }
  return frame.buffer;
}

// Mirrors the backend's TOC duration calculation, using encoded bytes rather than browser timestamps.
export function opusPacketDurationMs(packet: Uint8Array): number {
  checkPacket(packet);
  const toc = packet[0];
  const configuration = toc >> 3;
  const frameMs = configuration < 12 ? [10, 20, 40, 60][configuration & 3]
    : configuration < 16 ? [10, 20][configuration & 1] : [2.5, 5, 10, 20][configuration & 3];
  const code = toc & 3;
  const count = code === 0 ? 1 : code === 3 ? (packet[1] ?? 0) & 63 : 2;
  const duration = frameMs * count;
  if (!duration || duration > 120) throw new Error('Некорректная длительность Opus-пакета.');
  return duration;
}

export class OpusFrameBatcher {
  private sequence = 0;
  private totalBytes = 0;
  private totalMs = 0;
  private pending: Uint8Array[] = [];
  private pendingBytes = headerBytes;
  private pendingMs = 0;

  constructor(
    private readonly maxBytes: number,
    private readonly maxMs: number,
    private readonly send: (frame: ArrayBuffer) => void,
  ) {}

  get lastSequence(): number {
    return this.sequence - 1;
  }

  push(packet: Uint8Array): void {
    const duration = opusPacketDurationMs(packet);
    if (this.totalBytes + packet.length > this.maxBytes || this.totalMs + duration > this.maxMs) {
      throw new Error('Запись превышает ограничение сервера.');
    }
    if (this.pendingBytes + 1 + packet.length > maxOpusFrameBytes || this.pending.length === 255) this.flush();
    this.pending.push(packet);
    this.pendingBytes += 1 + packet.length;
    this.pendingMs += duration;
    this.totalBytes += packet.length;
    this.totalMs += duration;
    if (this.pendingMs >= 300) this.flush();
  }

  flush(): void {
    if (!this.pending.length) return;
    this.send(packOpusFrame(this.sequence, this.pending));
    this.sequence++;
    this.pending = [];
    this.pendingBytes = headerBytes;
    this.pendingMs = 0;
  }
}
