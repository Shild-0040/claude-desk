// Claude Desk · microphone capture worklet.
// Batches mono Float32 render quanta into ~21 ms messages (~1024 frames at 48 kHz)
// so the main thread can resample to 16 kHz and run endpointing. No audio leaves
// the browser here; the page decides when to upload one finished utterance.
class CadVoicePcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 1024;
    this.batch = new Float32Array(this.size);
    this.filled = 0;
  }
  process(inputs) {
    const input = inputs[0];
    const channel = input && input[0];
    if (channel && channel.length) {
      let offset = 0;
      while (offset < channel.length) {
        const take = Math.min(channel.length - offset, this.size - this.filled);
        this.batch.set(channel.subarray(offset, offset + take), this.filled);
        this.filled += take; offset += take;
        if (this.filled === this.size) {
          const out = this.batch;
          this.batch = new Float32Array(this.size);
          this.filled = 0;
          this.port.postMessage(out, [out.buffer]);
        }
      }
    }
    return true; // stay alive while the call / dictation is open
  }
}
registerProcessor('cad-voice-pcm', CadVoicePcmProcessor);
