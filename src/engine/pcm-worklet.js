// AudioWorklet: down-mixes to mono and resamples to 16 kHz on the audio thread, posting ~100 ms Float32 chunks.
// The decimator is sherpa-onnx's downsampleBuffer (wasm/asr/app-asr.js, Apache-2.0, k2-fsa/sherpa-onnx@0cb2a37),
// adapted to keep its fractional position across render quanta so a stream has no seams.
class Pcm16kProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.pos = 0; // fractional read position into `pending`
    this.pending = new Float32Array(0);
    this.out = new Float32Array(1600);
    this.fill = 0;
    this.paused = false;
    this.port.onmessage = (e) => { if (e.data?.type === "pause") this.paused = !!e.data.value; };
  }
  process(inputs) {
    const channels = inputs[0];
    if (!channels || channels.length === 0 || this.paused) return true;
    const n = channels[0].length;
    const mono = new Float32Array(this.pending.length + n);
    mono.set(this.pending, 0);
    for (let i = 0; i < n; i++) { let s = 0; for (let c = 0; c < channels.length; c++) s += channels[c][i] || 0; mono[this.pending.length + i] = s / channels.length; }
    if (this.ratio === 1) { this.emit(mono, mono.length); this.pending = new Float32Array(0); return true; }
    // Average the input samples that fall into each output sample (box filter), as downsampleBuffer does.
    let offset = this.pos;
    const produced = [];
    while (offset + this.ratio <= mono.length) {
      const next = offset + this.ratio;
      let acc = 0, count = 0;
      for (let i = Math.floor(offset); i < Math.floor(next) && i < mono.length; i++) { acc += mono[i]; count++; }
      produced.push(count ? acc / count : 0);
      offset = next;
    }
    const keepFrom = Math.floor(offset);
    this.pending = mono.slice(keepFrom);
    this.pos = offset - keepFrom;
    this.emit(produced, produced.length);
    return true;
  }
  emit(samples, length) {
    for (let i = 0; i < length; i++) {
      this.out[this.fill++] = samples[i];
      if (this.fill === this.out.length) { this.port.postMessage(this.out, [this.out.buffer]); this.out = new Float32Array(1600); this.fill = 0; }
    }
  }
}
registerProcessor("pcm-16k", Pcm16kProcessor);
