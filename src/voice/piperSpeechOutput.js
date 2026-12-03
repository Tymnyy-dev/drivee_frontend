import {inspectPCM, splitSpeech} from "./pcm.js";

const typical = new Set(["Принято.", "Фильтры сброшены.", "Фильтры сброшены", "Не удалось выполнить команду."]);
export const piperSpeechRates = Object.freeze([1, 1.15, 1.25, 1.35, 1.5]);

export function piperThreads(requested, isolated) {
  const count = Number(requested || 4);
  return isolated && [1, 2, 4].includes(count) ? count : 1;
}

export class PiperSpeechOutput extends EventTarget {
  #worker;
  #requests = new Map();
  #next = 0;
  #generation = 0;
  #prepared;
  #audio;
  #meterReady;
  #playing = new Set();
  #cache = new Map();
  #foregroundSynthesis;

  constructor({threads = piperThreads(import.meta.env.VITE_PIPER_THREADS, globalThis.crossOriginIsolated),
    latencyHint = "interactive", warmup = true, trim = true,
    engineUrl, meterUrl} = {}) {
    super();
    this.options = Object.freeze({threads, latencyHint, warmup, trim,
      engineUrl: engineUrl ?? new URL(import.meta.env.BASE_URL + "piper/engine.js", document.baseURI),
      meterUrl: meterUrl ?? new URL(import.meta.env.BASE_URL + "piper/output-meter.js", document.baseURI)});
  }

  #request(type, text, trace, rate) {
    if (!this.#worker) {
      const url = new URL(this.options.engineUrl);
      url.searchParams.set("threads", this.options.threads);
      this.#worker = new Worker(url);
      this.#worker.onmessage = ({data: {id, value, error, stage}}) => {
        const pending = this.#requests.get(id);
        if (stage) {
          this.#emit("synthesis-stage", {id, stage});
          return;
        }
        this.#requests.delete(id);
        if (!pending) return;
        if (error) pending.reject(new Error(error));
        else pending.resolve(value);
      };
      this.#worker.onerror = ({message}) => {
        this.#worker.terminate();
        this.#worker = undefined;
        this.#prepared = undefined;
        this.#cache.clear();
        for (const {reject} of this.#requests.values()) reject(new Error(message));
        this.#requests.clear();
      };
    }
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      this.#requests.set(id, {resolve, reject});
      this.#worker.postMessage({id, type, text, trace, rate});
    });
  }

  prepare() {
    if (!this.#prepared) {
      const start = performance.now();
      const pending = this.#request("prepare")
        .then(async value => {
          if (this.#prepared !== pending) throw new Error("Движок выгружен");
          const modelReadyMs = performance.now() - start;
          const warmup = this.options.warmup ? await this.#request("speak", "Голос готов.") : null;
          return {...value, modelReadyMs, warmup: warmup && {
            phonemeMs: warmup.phonemeMs, inferenceMs: warmup.inferenceMs,
          }, readyMs: performance.now() - start};
        })
        .catch(error => {
          if (this.#prepared === pending) this.dispose();
          throw error;
        });
      this.#prepared = pending;
    }
    return this.#prepared;
  }

  async unlock() {
    const start = performance.now();
    this.#audio ??= new AudioContext({latencyHint: this.options.latencyHint});
    const audio = this.#audio;
    const constructedMs = performance.now() - start;
    // Call from a click handler before awaiting model initialization.
    const resume = audio.resume().then(() => performance.now() - start - constructedMs);
    this.#meterReady ??= audio.audioWorklet.addModule(this.options.meterUrl).catch(error => {
      if (this.#audio === audio) this.#meterReady = undefined;
      throw new Error(`Не загружен output-meter: ${error instanceof Error ? error.message : String(error)}`);
    });
    let timer;
    try {
      const [resumeMs] = await Promise.race([
        Promise.all([resume, this.#meterReady]),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Не удалось разблокировать аудиовыход (AudioContext: ${audio.state})`)), 5000);
        }),
      ]);
      if (audio.state !== "running") throw new Error(`AudioContext: ${audio.state}`);
      return {constructedMs,resumeMs,totalMs:performance.now()-start,sampleRate:audio.sampleRate};
    } finally {
      clearTimeout(timer);
    }
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, {detail}));
  }

  async speak(text, {parts, split = true, quiet = false, play = true, cache = true, replyId, commandId,
    trim = this.options.trim, trace = false, observeSegments = false,
    isCurrent = () => true, onOutputStart, onOutputComplete, onPlaybackChange, waitForEnd = false, rate = 1} = {}) {
    this.cancel();
    if (quiet) return {cancelled: true};
    const generation = this.#generation;
    const started = performance.now();
    const speechRate = piperSpeechRates.includes(rate) ? rate : 1;
    const ids = {replyId, commandId, speechRate};
    const mark = (stage, detail = {}, startTime = performance.now()) =>
      performance.mark("buddee.voice." + stage, { startTime, detail: {...ids, ...detail} });
    const result = {phonemeMs: 0, inferenceMs: 0, pcmDurationMs: 0, durationMs: 0, underrunMs: 0, cacheHits: 0, segments: []};
    let scheduledEnd = 0;
    let startPromise;
    let outputStarted = false;
    const endings = [];
    let audibleSegments = 0;
    const markAudible = (entry) => {
      if (!onPlaybackChange || entry.outputEnd || !this.#playing.has(entry)) return;
      entry.outputEnd = () => {
        if (--audibleSegments === 0) onPlaybackChange(false);
      };
      if (++audibleSegments === 1) onPlaybackChange(true);
    };
    const valid = () => {
      if (generation !== this.#generation) return false;
      if (isCurrent()) return true;
      this.cancel();
      return false;
    };
    try {
      await this.prepare();
      const audio = this.#audio;
      if (play && audio?.state !== "running") throw new Error("Сначала разрешите вывод звука");
      for (const [index, part] of (parts ?? (split ? splitSpeech(text) : [text])).entries()) {
        if (!valid()) return {cancelled: true};
        const cacheKey = `${speechRate}:${part}`;
        const cached = cache && this.#cache.get(cacheKey);
        if (!cached && waitForEnd && this.#foregroundSynthesis) {
          await this.#foregroundSynthesis.catch(() => {});
          if (!valid()) return {cancelled: true};
        }
        if (index === 0) mark("piper-start", { cached: Boolean(cached) });
        const request = cached ? undefined : this.#request("speak", part, trace, speechRate);
        if (request && waitForEnd) this.#foregroundSynthesis = request;
        let pcm;
        try {
          pcm = cached || await request;
        } finally {
          if (request && this.#foregroundSynthesis === request) this.#foregroundSynthesis = undefined;
        }
        if (!valid()) return {cancelled: true};
        if (cache && !cached && typical.has(part)) this.#cache.set(cacheKey, pcm);
        const {samples, sampleRate} = pcm;
        result.pcmDurationMs += samples.length / sampleRate * 1000;
        if (index === 0) {
          result.pcmMs = performance.now() - started;
          mark("pcm-ready", { cached: Boolean(cached) });
        }
        const raw = inspectPCM(samples, sampleRate);
        if (raw.onset < 0) {
          throw new Error("Модель вернула пустой звуковой сигнал");
        }
        const soft = inspectPCM(samples, sampleRate, {threshold:0.0005});
        const protectedCut = Math.max(0, soft.firstHit - Math.round(sampleRate * 0.035));
        const cut = trim && index === 0 ? Math.min(raw.cut, protectedCut) : 0;
        const chosen = samples.subarray(cut);
        if (index === 0) Object.assign(result, {
          rawSilenceMs: raw.firstHit / sampleRate * 1000, cutMs: cut / sampleRate * 1000,
          removedPeak: samples.subarray(0,cut).reduce((peak,sample) => Math.max(peak,Math.abs(sample)),0),
          trimProfiles: [0.0005, 0.001, 0.002].map(threshold => ({
            threshold, cuts: [20,35,50].map(guardMs => ({
              guardMs, cut: inspectPCM(samples, sampleRate, {threshold,guardMs}).cut,
            })),
          })),
        });
        result.cacheHits += Number(Boolean(cached));
        result.phonemeMs += cached ? 0 : pcm.phonemeMs;
        result.inferenceMs += cached ? 0 : pcm.inferenceMs;
        if (!play) {
          result.durationMs += chosen.length / sampleRate * 1000;
          continue;
        }
        const allocateAt = performance.now();
        const buffer = audio.createBuffer(1, chosen.length, sampleRate);
        buffer.copyToChannel(chosen, 0);
        if (index === 0) result.createBufferMs = performance.now() - allocateAt;
        result.durationMs += buffer.duration * 1000;
        const node = audio.createBufferSource();
        node.buffer = buffer;
        const meter = index === 0 || observeSegments || onPlaybackChange ? new AudioWorkletNode(audio, "output-meter", {
          outputChannelCount: [1],
        }) : null;
        const entry = {node, meter, finish: null, end: null, outputEnd: null};
        if (waitForEnd) endings.push(new Promise(resolve => { entry.end = resolve; }));
        this.#playing.add(entry);
        node.onended = () => this.#finish(entry);
        if (index === 0) {
          result.bufferMs = performance.now() - started;
          startPromise = new Promise(resolve => { entry.finish = resolve; });
          meter.port.onmessage = ({data}) => {
            if (!valid()) return;
            if (data.ping) {
              result.portRoundTripMs = performance.now() - result.pingAt;
              return;
            }
            if (outputStarted) return;
            outputStarted = true;
            result.renderMs = performance.now() - started;
            result.contextTime = data.contextTime;
            result.graphLeadingMs = (data.contextTime - data.firstFrame) * 1000;
            result.graphFromScheduledMs = (data.contextTime - result.scheduledContextTime) * 1000;
            result.portContextLagMs = (audio.currentTime - data.contextTime) * 1000;
            const timestamp = audio.getOutputTimestamp?.();
            if (timestamp?.performanceTime > 0) {
              result.estimatedDeviceMs = timestamp.performanceTime +
                (data.contextTime - timestamp.contextTime) * 1000 - started;
              const estimatedAt = started + result.estimatedDeviceMs;
              if (estimatedAt >= 0) mark("device-estimated", {}, estimatedAt);
            }
            mark("graph-signal", { contextTime: data.contextTime });
            this.#emit("output-start", {...result, ...ids});
            markAudible(entry);
            onOutputStart?.(Math.max(0, performance.now() - Math.max(0, result.portContextLagMs)));
            if (observeSegments) this.#emit("segment-start", {index,contextTime:data.contextTime});
            entry.finish?.();
            entry.finish = null;
          };
          node.connect(meter).connect(audio.destination);
        } else if (meter) {
          meter.port.onmessage = ({data}) => {
            if (generation === this.#generation && !data.ping) {
              if (onPlaybackChange && valid()) markAudible(entry);
              if (observeSegments) this.#emit("segment-start", {index,contextTime:data.contextTime});
            }
          };
          node.connect(meter).connect(audio.destination);
        } else {
          node.connect(audio.destination);
        }
        const earliest = audio.currentTime;
        const target = scheduledEnd + 0.15;
        const next = index === 0 ? earliest : Math.max(earliest, target);
        const scheduleAt = performance.now();
        if (index === 0) Object.assign(result, {
          scheduledContextTime: next, scheduleLeadMs: (next - earliest) * 1000,
          baseLatencyMs: audio.baseLatency * 1000, outputLatencyMs: audio.outputLatency * 1000,
          bufferToScheduleMs: scheduleAt - started - result.bufferMs,
        });
        else result.underrunMs += Math.max(0, earliest - target) * 1000;
        if (index > 0) result.durationMs += (next - scheduledEnd) * 1000;
        scheduledEnd = next + buffer.duration;
        result.playbackEndEstimateMs = scheduleAt - started + (scheduledEnd - earliest) * 1000;
        if (!valid()) return {cancelled: true};
        node.start(next);
        result.segments.push({start: next, duration: buffer.duration});
        if (index === 0) {
          result.startCallMs = performance.now() - scheduleAt;
          result.pingAt = performance.now();
          meter.port.postMessage("ping");
        }
        if (index === 0) {
          mark("buffer-ready", { cached: Boolean(cached) }, started + result.bufferMs);
          this.#emit("audio-ready", {bufferMs: result.bufferMs, ...ids});
        }
      }
      await startPromise;
      if (waitForEnd || onOutputComplete) await Promise.all(endings);
      if (generation === this.#generation) onOutputComplete?.();
      return generation === this.#generation ? result : {cancelled: true};
    } catch (error) {
      if (generation !== this.#generation) return {cancelled: true};
      this.cancel();
      this.#emit("error", {error, ...ids});
      throw error;
    } finally {
      if (outputStarted && generation !== this.#generation) mark("output-interrupted");
    }
  }

  #finish(entry) {
    if (!this.#playing.delete(entry)) return;
    entry.finish?.();
    entry.finish = null;
    entry.end?.();
    entry.outputEnd?.();
    entry.node.disconnect();
    entry.meter?.disconnect();
    entry.meter?.port.close();
  }

  cancel() {
    this.#generation++;
    for (const entry of this.#playing) {
      try {
        entry.node.stop();
      } catch {
        // A source can fail before it starts. Disconnect it as well.
      } finally {
        this.#finish(entry);
      }
    }
  }

  diagnostics() {
    return this.#request("diagnostics");
  }

  dispose() {
    this.cancel();
    this.#worker?.terminate();
    this.#worker = undefined;
    for (const {reject} of this.#requests.values()) reject(new Error("Движок выгружен"));
    this.#requests.clear();
    this.#prepared = undefined;
    this.#cache.clear();
    this.#audio?.close();
    this.#audio = undefined;
    this.#meterReady = undefined;
  }
}
