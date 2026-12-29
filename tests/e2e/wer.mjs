// Word error rate with a stated normalization: lowercase; punctuation removed (apostrophes kept); hyphens split;
// digits 0-99 spelled out; fillers (um, uh, hmm, mm, mm-hmm, uh-huh, ah, eh, er) removed from BOTH sides
// (as Whisper's English normalizer does). Nothing else is altered.
const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const num = (n) => (n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : ""));
const FILLERS = new Set(["um", "uh", "hmm", "mm", "mmhmm", "uhhuh", "ah", "eh", "er", "erm", "hm", "mhm", "uhuh", "huh"]);
export function normalize(text) {
  return text.toLowerCase().replace(/mm-hmm|uh-huh/g, (m) => m.replace("-", "")).replace(/-/g, " ").replace(/\b(\d{1,2})\b/g, (_, d) => num(Number(d))).replace(/[^a-z0-9' ]+/g, " ").replace(/(^|\s)'|'(\s|$)/g, " ").split(/\s+/).filter((w) => w && !FILLERS.has(w));
}
export function wer(ref, hyp) {
  const r = normalize(ref), h = normalize(hyp);
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    prev = cur;
  }
  return { wer: r.length ? prev[h.length] / r.length : 0, errors: prev[h.length], refWords: r.length, hypWords: h.length };
}
