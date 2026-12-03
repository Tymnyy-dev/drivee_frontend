class OpusCaptureProcessor extends AudioWorkletProcessor {
  buffer = new Float32Array(512);
  length = 0;
  stopped = false;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (data !== 'flush' || this.stopped) return;
      this.stopped = true;
      this.flush();
      this.port.postMessage('flushed');
    };
  }

  flush() {
    if (!this.length) return;
    const samples = this.length === this.buffer.length ? this.buffer : this.buffer.slice(0, this.length);
    this.port.postMessage(samples, [samples.buffer]);
    this.buffer = new Float32Array(512);
    this.length = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (this.stopped || !channel) return true;
    for (const sample of channel) {
      this.buffer[this.length++] = sample;
      if (this.length === this.buffer.length) this.flush();
    }
    return true;
  }
}

registerProcessor('opus-capture', OpusCaptureProcessor);
