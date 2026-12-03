import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const frontend = fileURLToPath(new URL('../', import.meta.url));
const backend = resolve(process.env.BUDDEE_OPUS_BACKEND ?? join(frontend, '../buddee_backend-main'));
const dependencies = resolve(process.env.BUDDEE_OPUS_TEST_DEPS ?? backend);
const packagedVersion = JSON.parse(await readFile(join(backend, 'package.json'), 'utf8')).dependencies['opus-decoder'];
const browserScript = (await build({
  entryPoints: [join(frontend, 'scripts/opus-compatibility-browser.ts')],
  bundle: true, write: false, platform: 'browser',
})).outputFiles[0].text;

async function loadBackendSource(file, decoder) {
  const bundle = await build({
    entryPoints: [join(backend, 'src/assistant/speech', file)], bundle: true, write: false,
    platform: 'node', format: 'cjs', external: ['opus-decoder'],
  });
  const module = { exports: {} };
  const require = name => {
    assert.equal(name, 'opus-decoder');
    assert.ok(decoder);
    return decoder;
  };
  new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(module, module.exports, require);
  return module.exports;
}

async function loadDecoder() {
  const manifest = JSON.parse(await readFile(join(dependencies, 'node_modules/opus-decoder/package.json'), 'utf8'));
  assert.equal(manifest.version, packagedVersion, 'Decoder version must match the backend dependency');
  const require = createRequire(join(dependencies, 'package.json'));
  const decoder = await import(pathToFileURL(require.resolve('opus-decoder')).href);
  return { decoder, version: manifest.version };
}

async function getBrowserResult() {
  const path = '/' + randomUUID() + '/';
  let acceptResult;
  let rejectResult;
  const result = new Promise((resolve, reject) => { acceptResult = resolve; rejectResult = reject; });
  const server = createServer(async (request, response) => {
    if (request.method === 'GET' && request.url === path) {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
        '<!doctype html><meta charset="utf-8"><title>Buddee Opus test</title>' +
        '<body>Testing synthetic audio…<script src="./test.js" defer></script></body>',
      );
    } else if (request.method === 'GET' && request.url === path + 'test.js') {
      response.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' }).end(browserScript);
    } else if (request.method === 'POST' && request.url === path + 'result') {
      try {
        const blocks = [];
        let bytes = 0;
        for await (const block of request) {
          bytes += block.length;
          if (bytes > 256 * 1024) throw new Error('Browser result exceeds the local size limit');
          blocks.push(block);
        }
        const payload = JSON.parse(Buffer.concat(blocks).toString('utf8'));
        response.writeHead(200).end();
        acceptResult(payload);
      } catch (error) {
        response.writeHead(400).end();
        rejectResult(error);
      }
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const url = 'http://127.0.0.1:' + server.address().port + path;
  console.log('Loopback test page:', url);
  let browser;
  const timeout = setTimeout(() => rejectResult(new Error('No result from the real browser before timeout')),
    process.env.BUDDEE_BROWSER_EXE ? 30_000 : 180_000);
  try {
    if (process.env.BUDDEE_BROWSER_EXE) {
      const profile = await mkdtemp(join(tmpdir(), 'buddee-opus-headless-'));
      browser = spawn(process.env.BUDDEE_BROWSER_EXE, [
        '--headless', '--disable-gpu', '--disable-background-networking', '--no-first-run', '--no-default-browser-check',
        '--user-data-dir=' + profile, url,
      ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      let diagnostics = '';
      browser.stderr.on('data', chunk => { diagnostics = (diagnostics + String(chunk)).slice(-1500); });
      browser.once('error', rejectResult);
      browser.once('exit', (code, signal) =>
        rejectResult(new Error('Browser exited before submitting a result (' + (code ?? signal) + ') ' + diagnostics)));
    }
    return await result;
  } finally {
    clearTimeout(timeout);
    browser?.kill();
    server.closeAllConnections();
    server.close();
  }
}

function toneStrength(samples, sampleRate, hz, startMs, endMs) {
  let real = 0;
  let imaginary = 0;
  for (let index = startMs * sampleRate / 1000; index < endMs * sampleRate / 1000; index++) {
    const phase = 2 * Math.PI * hz * index / sampleRate;
    real += samples[index] * Math.cos(phase);
    imaginary += samples[index] * Math.sin(phase);
  }
  return Math.hypot(real, imaginary);
}

async function verify(payload) {
  const { parseFrame, packetDurationMs } = await loadBackendSource('frames.ts');
  const { decoder, version } = await loadDecoder();
  const { sampleRate, decodeOpus } = await loadBackendSource('opus.ts', decoder);
  assert.equal(sampleRate, 16_000);
  assert.equal(payload.available, true, 'WebCodecs is not available in the browser');
  assert.ok(payload.rates.some(rate => rate.status === 'encoded'), 'No browser encoder configuration produced Opus packets');
  const results = [];
  for (const rate of payload.rates) {
    if (rate.status === 'unsupported') {
      results.push(rate);
      continue;
    }
    assert.equal(rate.status, 'encoded', rate.error);
    const frames = rate.packedFrames.map(bytes => parseFrame(Uint8Array.from(bytes)));
    assert.deepEqual(frames.map(frame => frame.seq), frames.map((_, index) => index));
    assert.equal(frames.at(-1)?.seq, rate.lastSequence);
    const packets = frames.flatMap(frame => frame.packets);
    assert.deepEqual(packets.map(packet => Array.from(packet)), rate.packets, 'Packet bytes or order changed in framing');
    assert.ok(packets.length > rate.packetsBeforeFlush && frames.length > 1, 'Missing encode or frame flush tail');
    const durations = packets.map(packetDurationMs);
    assert.ok(durations.every(duration => duration === 20), 'Unexpected Opus TOC duration');
    const ms = durations.reduce((sum, duration) => sum + duration, 0);
    const paddedMs = Math.ceil(rate.signalMs / 20) * 20;
    assert.ok(ms >= paddedMs && ms <= paddedMs + 20, 'Unexpected decoded duration including tail');

    const decoded = await decodeOpus(packets);
    assert.equal(decoded.length, ms * sampleRate / 1000, 'Backend PCM count does not match Opus TOC');
    assert.ok(decoded.every(Number.isFinite), 'Non-finite decoded PCM');
    assert.ok(toneStrength(decoded, sampleRate, 440, 60, 140) > 4 * toneStrength(decoded, sampleRate, 880, 60, 140));
    assert.ok(toneStrength(decoded, sampleRate, 880, 220, 290) > 4 * toneStrength(decoded, sampleRate, 440, 220, 290));
    assert.ok(toneStrength(decoded, sampleRate, 1320, 332, 346) > 4 * toneStrength(decoded, sampleRate, 880, 332, 346));

    const decoderSession = new decoder.OpusDecoder({ sampleRate, channels: 1 });
    try {
      await decoderSession.ready;
      const prefix = decoderSession.decodeFrames(packets.slice(0, -1));
      const last = decoderSession.decodeFrames(packets.slice(-1));
      assert.deepEqual([...prefix.errors, ...last.errors], []);
      assert.equal(prefix.channelData.length, 1);
      assert.equal(last.channelData.length, 1);
      assert.equal(last.samplesDecoded, durations.at(-1) * sampleRate / 1000);
      assert.deepEqual(prefix.channelData[0], decoded.subarray(0, prefix.samplesDecoded));
      assert.deepEqual(last.channelData[0], decoded.subarray(prefix.samplesDecoded));
      results.push({
        config: rate.config, inputSamples: rate.inputSamples, packets: packets.length,
        frames: frames.map(frame => ({ seq: frame.seq, packets: frame.packets.length })),
        maxPacketBytes: Math.max(...packets.map(packet => packet.length)),
        decodedMs: ms, decodedSamples: decoded.length, lastDecodedSamples: last.samplesDecoded,
      });
    } finally {
      decoderSession.free();
    }
  }
  console.log(JSON.stringify({ decoderVersion: version, sampleRate, channels: 1, results }, null, 2));
}

const payload = await getBrowserResult();
console.log(JSON.stringify({
  userAgent: payload.userAgent, versions: payload.versions, available: payload.available,
  rates: payload.rates.map(({ config, status, error, packets }) => ({ config, status, error, packets: packets?.length })),
}, null, 2));
await verify(payload);
