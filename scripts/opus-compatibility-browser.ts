import { browserOpusConfig, createBrowserOpusEncoder } from '../src/voice/browserOpusEncoder';
import { OpusFrameBatcher } from '../src/voice/opusFrames';

const signalMs = 347;
const segmentMs = 173;
const toArray = (bytes: Uint8Array) => Array.from(bytes);

async function measureRate(rate: 48000 | 16000) {
  const config = browserOpusConfig(rate);
  const { supported } = await AudioEncoder.isConfigSupported(config);
  if (!supported) return { config, supported, status: 'unsupported' };
  try {
    const packedFrames: number[][] = [];
    const packets: number[][] = [];
    const batcher = new OpusFrameBatcher(90_000, 15_000, frame => packedFrames.push(toArray(new Uint8Array(frame))));
    let encodingError = false;
    const encoder = await createBrowserOpusEncoder(packet => {
      packets.push(toArray(packet));
      batcher.push(packet);
    }, () => { encodingError = true; }, [rate]);
    const input = Float32Array.from({ length: rate * signalMs / 1000 }, (_, index) => {
      const ms = index * 1000 / rate;
      const frequency = ms < segmentMs ? 440 : ms < 320 ? 880 : 1320;
      return 0.22 * Math.sin(2 * Math.PI * frequency * index / rate);
    });
    try {
      for (let from = 0; from < input.length; from += 512) encoder.encode(input.subarray(from, from + 512));
      const packetsBeforeFlush = packets.length;
      await encoder.flush();
      batcher.flush();
      if (encodingError) throw new Error('Production encoder reported an error');
      return {
        config, supported, status: 'encoded', inputSamples: input.length, signalMs,
        packetsBeforeFlush, packets, packedFrames, lastSequence: batcher.lastSequence,
      };
    } finally {
      encoder.close();
    }
  } catch (error) {
    return { config, supported, status: 'failed', error: String(error) };
  }
}

async function run() {
  const userAgent = navigator.userAgent;
  const agentData = (navigator as Navigator & {
    userAgentData?: { getHighEntropyValues(keys: string[]): Promise<unknown> };
  }).userAgentData;
  const versions = await agentData?.getHighEntropyValues(['fullVersionList']).catch(() => undefined);
  const available = typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined';
  const rates = available ? [await measureRate(48_000), await measureRate(16_000)] : [];
  const response = await fetch('./result', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userAgent, versions, available, rates }),
  });
  document.body.textContent = response.ok ? 'Browser phase complete.' : 'Failed to submit test results.';
}

void run().catch(error => { document.body.textContent = String(error); });
