/**
 * Speech models: which ones the app offers, whether one is installed in this browser, and installing one.
 *
 * Installed means: every file the recognizer loads is in the browser's Cache Storage ("transformers-cache", where
 * transformers.js keeps what it downloads). Once installed, recognition runs with remote models disabled, so it
 * works without a network and cannot contact one. The figures are this project's own measurements
 * (docs/BENCHMARKS.md), not the models' cards.
 */
export interface ModelInfo {
  id: string;
  label: string;
  downloadMB: number;
  /** Files transformers.js loads for it (relative to the model repository). */
  files: string[];
  note: string;
}

const FILES = ["config.json", "generation_config.json", "preprocessor_config.json", "tokenizer.json", "tokenizer_config.json", "onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx"];

export const MODELS: ModelInfo[] = [
  { id: "onnx-community/moonshine-tiny-ONNX", label: "Moonshine Tiny (English)", downloadMB: 32, files: FILES, note: "Default. Fast enough for live use on one CPU core." },
  { id: "onnx-community/moonshine-base-ONNX", label: "Moonshine Base (English)", downloadMB: 67, files: FILES, note: "More accurate; about twice the work per utterance." },
];

export const CACHE_NAME = "transformers-cache";
export const MODEL_HOST = "https://huggingface.co";
const fileUrl = (model: string, file: string) => `${MODEL_HOST}/${model}/resolve/main/${file}`;

/** Which of the model's files are in the browser's cache. */
export async function installedFiles(model: string): Promise<{ present: string[]; missing: string[] }> {
  const info = MODELS.find((m) => m.id === model);
  const files = info?.files ?? FILES;
  if (typeof caches === "undefined") return { present: [], missing: files };
  const cache = await caches.open(CACHE_NAME);
  const present: string[] = [], missing: string[] = [];
  // transformers.js may add a cache-version query to a key (tokenizer_config.json?__transformersjs_cache_version=1).
  for (const f of files) ((await cache.match(fileUrl(model, f), { ignoreSearch: true })) ? present : missing).push(f);
  return { present, missing };
}

export async function isInstalled(model: string): Promise<boolean> {
  return (await installedFiles(model)).missing.length === 0;
}

/** Removes a model's files from the browser. */
export async function uninstall(model: string): Promise<void> {
  const cache = await caches.open(CACHE_NAME);
  for (const f of MODELS.find((m) => m.id === model)?.files ?? FILES) await cache.delete(fileUrl(model, f), { ignoreSearch: true });
}

/** Where this app serves its own runtime files (ONNX Runtime, the VAD model): the root of the page's origin. */
export const runtimeBase = () => new URL("/", location.href).href;
export const vadModelUrl = () => new URL("models/silero_vad_legacy.onnx", runtimeBase()).href;

/**
 * Downloads and caches a model by loading it once in a recognition worker (the same code path recording uses, so
 * what is cached is exactly what recording will ask for). Resolves when every file is present.
 */
export function install(model: string, onProgress: (p: { file: string; loaded: number; total: number }) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./asr-worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = async ({ data }) => {
      if (data.type === "progress") onProgress(data);
      if (data.type === "ready") {
        worker.terminate();
        const { missing } = await installedFiles(model);
        missing.length ? reject(new Error(`Downloaded, but these files are not in the browser's cache: ${missing.join(", ")}`)) : resolve();
      }
      if (data.type === "error") { worker.terminate(); reject(new Error(data.message)); }
    };
    worker.onerror = (e) => { worker.terminate(); reject(new Error(e.message || "The model could not be loaded.")); };
    worker.postMessage({ type: "init", settings: { model, runtimeBase: runtimeBase(), vadModelUrl: vadModelUrl(), offline: false, partialIntervalMs: 0, maxUtteranceS: 20, agc: true } });
  });
}
