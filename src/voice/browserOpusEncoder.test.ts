import { afterEach, expect, it, vi } from 'vitest';
import { createBrowserOpusEncoder } from './browserOpusEncoder';

class MockAudioData {
  close = vi.fn();
  constructor(readonly options: AudioDataInit) {}
}

class MockAudioEncoder {
  static check = vi.fn<(config: AudioEncoderConfig) => Promise<{ supported: boolean }>>();
  static isConfigSupported = (config: AudioEncoderConfig) => this.check(config);
  static emit = true;
  static instances: MockAudioEncoder[] = [];
  state = 'unconfigured';
  encodeQueueSize = 0;
  encode = vi.fn();
  configure = vi.fn();
  close = vi.fn(() => { this.state = 'closed'; });
  constructor(private readonly callbacks: AudioEncoderInit) { MockAudioEncoder.instances.push(this); }
  async flush() {
    if (MockAudioEncoder.emit) this.callbacks.output({
      byteLength: 2, copyTo: (buffer: Uint8Array) => buffer.set([0xf8, 1]),
    } as unknown as EncodedAudioChunk);
  }
}

function setup() {
  MockAudioEncoder.check.mockReset();
  MockAudioEncoder.emit = true;
  MockAudioEncoder.instances = [];
  vi.stubGlobal('AudioEncoder', MockAudioEncoder);
  vi.stubGlobal('AudioData', MockAudioData);
}

afterEach(() => vi.unstubAllGlobals());

it('rejects missing WebCodecs and supported configurations that produce no packets', async () => {
  vi.stubGlobal('AudioEncoder', undefined);
  await expect(createBrowserOpusEncoder(vi.fn(), vi.fn())).rejects.toThrow('Opus');
  setup();
  MockAudioEncoder.check.mockResolvedValue({ supported: true });
  MockAudioEncoder.emit = false;
  await expect(createBrowserOpusEncoder(vi.fn(), vi.fn())).rejects.toThrow('Opus');
  expect(MockAudioEncoder.instances.every(encoder => encoder.state === 'closed')).toBe(true);
});

it('checks both PCM rates, discards the probe and flushes real packets', async () => {
  setup();
  MockAudioEncoder.check.mockImplementation(async config => ({ supported: config.sampleRate === 16000 }));
  const packet = vi.fn();
  const encoder = await createBrowserOpusEncoder(packet, vi.fn());
  expect(MockAudioEncoder.check.mock.calls.map(([config]) => config.sampleRate)).toEqual([48000, 16000]);
  expect(MockAudioEncoder.instances[0].configure).toHaveBeenCalledWith(expect.objectContaining({
    codec: 'opus', sampleRate: 16000, numberOfChannels: 1, bitrate: 20000,
    opus: { format: 'opus', frameDuration: 20000 },
  }));
  expect(packet).not.toHaveBeenCalled();
  encoder.encode(new Float32Array(320));
  encoder.encode(new Float32Array(10));
  const input = MockAudioEncoder.instances[1].encode.mock.calls.map(([data]) => data.options);
  expect(input.map(options => options.timestamp)).toEqual([0, 20000]);
  await encoder.flush();
  expect(MockAudioEncoder.instances[1].encode.mock.lastCall?.[0].options.numberOfFrames).toBe(310);
  expect(packet).toHaveBeenCalledExactlyOnceWith(Uint8Array.of(0xf8, 1));
  encoder.close();
});
