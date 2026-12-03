const assets = new URL("./assets/", self.location.href);
const url = (path) => new URL(path, assets).href;
let initialization;
let engine;
let queue = Promise.resolve();
let syntheses = 0;
let rotations = 0;
let sessions = 0;

async function load(path, type) {
  const isModel = path.endsWith(".onnx");
  const cache = isModel ? await self.caches?.open("piper-denis-0ca208a").catch(() => null) : null;
  const cached = await cache?.match(url(path)).catch(() => undefined);
  const response = cached ?? await fetch(url(path));
  if (!response.ok) throw new Error(path + ": HTTP " + response.status);
  const saving = cache && !cached ? cache.put(url(path), response.clone()).catch(() => {}) : undefined;
  const value = await response[type]();
  await saving;
  return {value, cached: Boolean(cached)};
}

async function prepare() {
  const start = performance.now();
  importScripts(url("ort/ort.wasm.min.js"), url("phonemize/piper_phonemize.js"));
  ort.env.wasm.wasmPaths = url("ort/");
  const threads = Number(new URL(self.location.href).searchParams.get("threads"));
  ort.env.wasm.numThreads = self.crossOriginIsolated && [1, 2, 4].includes(threads) ? threads : 1;
  const scriptsMs = performance.now() - start;
  const modelStart = performance.now();
  let stdout = [];
  let phonemizerCalls = 0;
  const phonemizerAssets = Promise.all([
    load("phonemize/piper_phonemize.wasm", "arrayBuffer"),
    load("phonemize/piper_phonemize.data", "arrayBuffer"),
  ]);
  async function createPhonemizer() {
    const [wasm, dictionary] = await phonemizerAssets;
    return createPiperPhonemize({
      noInitialRun: true,
      wasmBinary: new Uint8Array(wasm.value),
      getPreloadedPackage: () => dictionary.value,
      locateFile: file => url("phonemize/" + file),
      print: line => stdout.push(JSON.parse(line)),
      printErr: line => console.warn(line),
    });
  }
  const model = Promise.all([
    load("model/ru_RU-denis-medium.onnx", "arrayBuffer"),
    load("model/ru_RU-denis-medium.onnx.json", "json"),
  ]).then(([weights, metadata]) => ({
    bytes: weights.value, config: metadata.value, modelCached: weights.cached,
    modelMs: performance.now() - modelStart,
  }));
  let [phonemes, {bytes, config, modelMs, modelCached}] = await Promise.all([createPhonemizer(), model]);
  const sessionStart = performance.now();
  const session = await ort.InferenceSession.create(bytes, {executionProviders: ["wasm"]});
  sessions++;
  engine = {
    session, config,
    async phonemize(text) {
      // The packaged CLI WASM accumulates state across repeated callMain invocations
      // and can abort with OOM on the second call. Use a fresh WASM instance per call
      // without reloading the cached dictionaries or the ONNX session, and release it
      // immediately in finally so an aborted instance is never reused.
      if (!phonemes) {
        phonemes = await createPhonemizer();
        rotations++;
      }
      const instance = phonemes;
      phonemes = null;
      stdout = [];
      phonemizerCalls++;
      try {
        const status = instance.callMain([
          "--espeak_data", "/espeak-ng-data", "--language", config.espeak.voice,
          "--input", JSON.stringify([{text}]),
        ]);
        const ids = stdout.flatMap(item => item.phoneme_ids);
        if (status !== 0 || !ids.length) throw new Error("Фонемизация не вернула вход модели");
        return ids;
      } finally {
        stdout = [];
      }
    },
  };
  return {scriptsMs, modelMs, modelCached, threads: ort.env.wasm.numThreads,
    sessionMs: performance.now() - sessionStart,
    workerReadyMs: performance.now() - start, sampleRate: config.audio.sample_rate,
    resources: performance.getEntriesByType("resource").map(r => ({
      url: r.name, transfer: r.transferSize, bytes: r.decodedBodySize
    }))};
}

async function synthesize(text, onInference, rate = 1) {
  syntheses++;
  const {session, config, phonemize} = engine;
  const start = performance.now();
  let ids;
  try {
    ids = await phonemize(text);
  } catch (error) {
    throw new Error("Фонемизация: " + error.message);
  }
  const phonemeMs = performance.now() - start;
  const eos = config.phoneme_id_map.$[0];
  const sentences = [];
  let sentence = [];
  for (const id of ids) {
    sentence.push(BigInt(id));
    if (id === eos) {
      sentences.push(sentence);
      sentence = [];
    }
  }
  if (sentence.length) sentences.push(sentence);
  const {noise_scale, length_scale, noise_w} = config.inference;
  const speechRate = [1, 1.15, 1.25, 1.35, 1.5].includes(rate) ? rate : 1;
  const scales = new ort.Tensor("float32", Float32Array.of(noise_scale, length_scale / speechRate, noise_w), [3]);
  let inferenceMs = 0;
  const output = [];
  onInference?.();
  for (const tokens of sentences) {
    const begin = performance.now();
    let result;
    try {
      result = await session.run({
        input: new ort.Tensor("int64", BigInt64Array.from(tokens), [1, tokens.length]),
        input_lengths: new ort.Tensor("int64", BigInt64Array.of(BigInt(tokens.length)), [1]),
        scales,
      });
    } catch (error) {
      throw new Error("Инференс (" + tokens.length + " токенов): " + error.message);
    }
    inferenceMs += performance.now() - begin;
    output.push(result.output.data);
  }
  const sampleRate = config.audio.sample_rate;
  const gap = Math.round(sampleRate * 0.15);
  const samples = new Float32Array(output.reduce((sum, pcm) => sum + pcm.length, 0) + gap * (output.length - 1));
  let offset = 0;
  for (const pcm of output) {
    samples.set(pcm, offset);
    offset += pcm.length + gap;
  }
  return {samples, sampleRate, phonemeMs, inferenceMs};
}

self.onmessage = ({data: {id, type, text, trace, rate}}) => {
  queue = queue.then(async () => {
    try {
      if (!initialization) initialization = prepare();
      const ready = await initialization;
      const value = type === "prepare" ? ready : type === "diagnostics"
        ? {syntheses, rotations, sessions} : await synthesize(text, trace
          ? () => self.postMessage({id, stage:"inference"}) : undefined, rate);
      self.postMessage({id, value}, value.samples ? [value.samples.buffer] : []);
    } catch (error) {
      self.postMessage({id, error: error.message});
    }
  });
};
