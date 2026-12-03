import { opusPacketDurationMs } from './opusFrames';

const unsupported = 'Браузер не поддерживает совместимое кодирование Opus.';
const encodingFailed = 'Не удалось закодировать аудио.';

export interface OpusEncoderSession {
  sampleRate: number;
  encode(samples: Float32Array): void;
  flush(): Promise<void>;
  close(): void;
}

export function browserOpusConfig(sampleRate: 48_000 | 16_000): AudioEncoderConfig & {
  opus: { format: 'opus'; frameDuration: number };
} {
  return {
    codec: 'opus', sampleRate, numberOfChannels: 1, bitrate: 20_000, bitrateMode: 'variable',
    opus: { format: 'opus', frameDuration: 20_000 },
  };
}

function createEncoder(config: AudioEncoderConfig, onPacket: (data: Uint8Array) => void,
  onError: () => void): OpusEncoderSession {
  let samplesWritten = 0;
  let failed = false;
  function fail() {
    if (failed) return;
    failed = true;
    onError();
  }
  const encoder = new AudioEncoder({
    output(chunk) {
      if (failed) return;
      try {
        const packet = new Uint8Array(chunk.byteLength);
        chunk.copyTo(packet);
        opusPacketDurationMs(packet);
        onPacket(packet);
      } catch {
        fail();
      }
    },
    error: fail,
  });
  const close = () => { if (encoder.state !== 'closed') encoder.close(); };
  try {
    encoder.configure(config);
  } catch {
    close();
    throw new Error(unsupported);
  }
  const samplesPerPacket = config.sampleRate / 50;
  const encode = (samples: Float32Array) => {
    if (!samples.length) return;
    if (failed || encoder.encodeQueueSize >= 64) throw new Error(encodingFailed);
    const data = samples.buffer instanceof ArrayBuffer
      ? new Float32Array(samples.buffer, samples.byteOffset, samples.length) : Float32Array.from(samples);
    const audio = new AudioData({
      data, format: 'f32', numberOfChannels: 1, numberOfFrames: samples.length,
      sampleRate: config.sampleRate, timestamp: Math.round(samplesWritten * 1_000_000 / config.sampleRate),
    });
    try {
      encoder.encode(audio);
      samplesWritten += samples.length;
    } finally {
      audio.close();
    }
  };
  return {
    sampleRate: config.sampleRate,
    encode,
    async flush() {
      const remainder = samplesWritten % samplesPerPacket;
      if (remainder) encode(new Float32Array(samplesPerPacket - remainder));
      await encoder.flush();
      if (failed) throw new Error(encodingFailed);
    },
    close,
  };
}

export async function createBrowserOpusEncoder(onPacket: (data: Uint8Array) => void,
  onError: () => void, sampleRates: readonly (48_000 | 16_000)[] = [48_000, 16_000]): Promise<OpusEncoderSession> {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') throw new Error(unsupported);
  for (const sampleRate of sampleRates) {
    const config = browserOpusConfig(sampleRate);
    let probe: OpusEncoderSession | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!(await AudioEncoder.isConfigSupported(config)).supported) continue;
      let producedPacket = false;
      let failed = false;
      probe = createEncoder(config, () => { producedPacket = true; }, () => { failed = true; });
      const samples = Float32Array.from({ length: sampleRate / 25 },
        (_, index) => 0.1 * Math.sin(2 * Math.PI * 440 * index / sampleRate));
      probe.encode(samples);
      await Promise.race([
        probe.flush(),
        new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error(unsupported)), 2000); }),
      ]);
      if (producedPacket && !failed) return createEncoder(config, onPacket, onError);
    } catch {
      // A supported configuration may still fail at runtime. Try the next PCM rate.
    } finally {
      clearTimeout(timeout);
      probe?.close();
    }
  }
  throw new Error(unsupported);
}
