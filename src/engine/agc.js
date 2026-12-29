// @ts-check
// Deterministic automatic gain: tracks the level of voiced 100 ms frames and applies a slowly varying gain toward a
// target, capped, with a soft limiter. Stateful across chunks; no lookahead (works on a live stream).
export function createAgc({ sampleRate = 16000, targetDbfs = -20, maxGainDb = 30, floorDbfs = -60 } = {}) {
  const target = 10 ** (targetDbfs / 20), maxGain = 10 ** (maxGainDb / 20), floor = 10 ** (floorDbfs / 20);
  const frame = Math.round(sampleRate / 10);
  let level = 0, gain = 1, pending = new Float32Array(0);
  return function process(input) {
    const out = new Float32Array(input.length);
    for (let start = 0; start < input.length; start += frame) {
      const end = Math.min(input.length, start + frame);
      let sum = 0; for (let i = start; i < end; i++) sum += input[i] * input[i];
      const rms = Math.sqrt(sum / (end - start));
      if (rms > floor) level = level === 0 ? rms : level * 0.97 + rms * 0.03; // speech level, ~3 s time constant
      const want = level > 0 ? Math.min(maxGain, Math.max(1, target / level)) : 1;
      const next = gain + (want - gain) * 0.1;
      for (let i = start; i < end; i++) { const g = gain + ((next - gain) * (i - start)) / (end - start); const x = input[i] * g; out[i] = Math.abs(x) < 0.8 ? x : Math.sign(x) * (0.8 + 0.2 * Math.tanh((Math.abs(x) - 0.8) / 0.2)); }
      gain = next;
    }
    return out;
  };
}
