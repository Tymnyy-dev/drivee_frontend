class VoskCapture extends AudioWorkletProcessor {
  buffer = new Float32Array(512);
  offset = 0;
  lastSpeechFrame = null;
  firstLoudFrame = null;
  lastLoudFrame = null;
  stopped = false;
  noise = 0.003;
  activeQuanta = 0;
  quietQuanta = 0;
  speechActive = false;
  lastActivity = null;
  speechDetected = false;
  completeCommand = false;
  nextMeterFrame = 0;
  speechSampleFrame = null;
  meterPeak = 0;

  constructor(options) {
    super();
    const pauseMs = options?.processorOptions?.pauseMs;
    this.pauseFrames = [150, 200, 250, 300, 400].includes(pauseMs) ? sampleRate * pauseMs / 1000 : 0;
    this.adaptive = options?.processorOptions?.adaptive === true;
    this.port.onmessage = ({ data }) => {
      if (data === 'flush') this.finish('manual', currentFrame);
      if (data?.type === 'endpoint-hint') this.completeCommand = data.complete === true;
    };
  }

  updateActivity(rms, frame, length) {
    const threshold = this.speechActive ? Math.max(0.004, this.noise * 1.6) : Math.max(0.012, this.noise * 2.6);
    if (rms >= threshold) {
      this.activeQuanta++;
      this.quietQuanta = 0;
      if (this.activeQuanta >= 3) {
        if (!this.speechActive && this.lastActivity !== null && frame - this.lastActivity >= sampleRate * 0.12) {
          this.completeCommand = false;
        }
        this.speechActive = true;
        this.speechDetected = true;
      }
      if (this.speechActive) this.lastActivity = frame + length;
    } else {
      this.activeQuanta = 0;
      this.quietQuanta++;
      if (this.quietQuanta >= 5) this.speechActive = false;
      if (!this.speechActive) {
        this.noise += (Math.min(rms, 0.04) - this.noise) * (rms < this.noise ? 0.08 : 0.025);
      }
    }
    return this.speechDetected && this.completeCommand && !this.speechActive &&
      frame - this.lastActivity >= sampleRate * 0.36;
  }

  finish(reason, frame) {
    if (this.stopped) return;
    this.stopped = true;
    this.flush(frame);
    this.port.postMessage({ type: 'flushed', reason, frame,
      speechFrame: this.adaptive ? this.lastActivity : this.lastLoudFrame });
  }

  flush(frame) {
    if (this.offset === 0) return;
    const samples = this.offset === this.buffer.length ? this.buffer : this.buffer.slice(0, this.offset);
    this.port.postMessage({ type: 'audio', samples, lastSpeechFrame: this.lastSpeechFrame, frame }, [samples.buffer]);
    this.buffer = new Float32Array(512);
    this.offset = 0;
    this.lastSpeechFrame = null;
  }

  process(inputs) {
    if (this.stopped) return false;
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    let energy = 0;
    for (const sample of channel) {
      energy += sample * sample;
      this.meterPeak = Math.max(this.meterPeak, Math.abs(sample));
    }
    const rms = Math.sqrt(energy / channel.length);
    if (this.adaptive) {
      if (this.updateActivity(rms, currentFrame, channel.length)) {
        this.finish('pause', currentFrame);
        return false;
      }
    } else if (rms >= 0.012) {
      this.firstLoudFrame ??= currentFrame;
      this.lastLoudFrame = currentFrame + channel.length;
    } else if (this.pauseFrames && this.lastLoudFrame !== null &&
      this.lastLoudFrame - this.firstLoudFrame >= sampleRate * 0.16 &&
      currentFrame - this.lastLoudFrame >= this.pauseFrames) {
      this.finish('pause', currentFrame);
      return false;
    }
    for (let i = 0; i < channel.length; i++) {
      const sample = channel[i];
      this.buffer[this.offset++] = sample;
      if (Math.abs(sample) >= 0.025) {
        this.lastSpeechFrame = currentFrame + i;
        this.speechSampleFrame = this.lastSpeechFrame;
      }
      if (this.offset === this.buffer.length) this.flush(currentFrame + i + 1);
    }
    if (currentFrame >= this.nextMeterFrame) {
      const activity = this.adaptive ? this.lastActivity : this.lastLoudFrame;
      this.port.postMessage({ type: 'meter', rms, peak: this.meterPeak,
        noise: this.adaptive ? this.noise : null,
        silenceMs: activity === null ? null : Math.max(0, (currentFrame - activity) * 1000 / sampleRate),
        lastSpeechMs: this.speechSampleFrame === null ? null :
          Math.max(0, (currentFrame - this.speechSampleFrame) * 1000 / sampleRate),
        hint: this.adaptive && this.completeCommand });
      this.meterPeak = 0;
      this.nextMeterFrame = currentFrame + sampleRate / 4;
    }
    return true;
  }
}

registerProcessor('vosk-capture', VoskCapture);
