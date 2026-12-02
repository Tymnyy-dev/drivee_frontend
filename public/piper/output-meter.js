class OutputMeter extends AudioWorkletProcessor {
  reported = false;
  firstFrame = null;

  constructor() {
    super();
    this.port.onmessage = ({data}) => {
      if (data === "ping") this.port.postMessage({ping: true});
    };
  }

  process(inputs, outputs) {
    const input = inputs[0][0];
    if (input) {
      this.firstFrame ??= currentFrame;
      outputs[0][0].set(input);
      if (!this.reported) {
        const first = input.findIndex(sample => Math.abs(sample) >= 0.001);
        if (first !== -1) {
          this.reported = true;
          this.port.postMessage({
            contextTime: (currentFrame + first) / sampleRate,
            firstFrame: this.firstFrame / sampleRate,
            postedAt: globalThis.performance?.now(),
          });
        }
      }
    }
    return true;
  }
}
registerProcessor("output-meter", OutputMeter);
