class LiveVoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new ArrayBuffer(480 * 2);
    this.pcm = new DataView(this.frame);
    this.offset = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (const sample of channel) {
      const value = Math.max(-1, Math.min(1, sample));
      this.pcm.setInt16(this.offset, value * (value < 0 ? 32768 : 32767), true);
      this.offset += 2;
      if (this.offset === this.frame.byteLength) {
        this.port.postMessage(this.frame, [this.frame]);
        this.frame = new ArrayBuffer(480 * 2);
        this.pcm = new DataView(this.frame);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor('live-voice-capture', LiveVoiceCapture);
