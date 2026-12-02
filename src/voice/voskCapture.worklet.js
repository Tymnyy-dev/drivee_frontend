class VoskCapture extends AudioWorkletProcessor {
  buffer = new Float32Array(512);
  offset = 0;
  lastSpeechFrame = null;
  firstLoudFrame = null;
  lastLoudFrame = null;
  stopped = false;

  constructor(options) {
    super();
    const pauseMs = options?.processorOptions?.pauseMs;
    this.pauseFrames = [150, 200, 250, 300, 400].includes(pauseMs) ? sampleRate * pauseMs / 1000 : 0;
    this.port.onmessage = ({ data }) => {
      if (data !== 'flush') return;
      this.finish('manual', currentFrame);
    };
  }

  finish(reason, frame) {
    if (this.stopped) return;
    this.stopped = true;
    this.flush(frame);
    this.port.postMessage({ type: 'flushed', reason, frame, speechFrame: this.lastLoudFrame });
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
    for (const sample of channel) energy += sample * sample;
    // Frame energy avoids interpreting isolated peaks as sustained speech.
    if (Math.sqrt(energy / channel.length) >= 0.012) {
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
      if (Math.abs(sample) >= 0.025) this.lastSpeechFrame = currentFrame + i;
      if (this.offset === this.buffer.length) this.flush(currentFrame + i + 1);
    }
    return true;
  }
}

registerProcessor('vosk-capture', VoskCapture);
