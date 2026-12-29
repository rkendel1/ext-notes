// Copies the runtime files the app serves itself into public/ (git-ignored), so nothing is fetched from a CDN and
// no code is loaded from a blob: URL (a browser extension's content security policy refuses both):
//   ort/   ONNX Runtime Web's WebAssembly build that its WebGPU entry loads (asyncify), for transformers.js;
//   models/silero_vad_legacy.onnx   vad-web's Silero VAD model.
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
const require = createRequire(import.meta.url);
const ortDist = join(require.resolve("onnxruntime-web").replace(/[\\/]dist[\\/].*$/, ""), "dist");
const vadDist = join(dirname(require.resolve("@ricky0123/vad-web/package.json")), "dist");
mkdirSync("public/ort", { recursive: true });
mkdirSync("public/models", { recursive: true });
for (const f of ["ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm"]) copyFileSync(join(ortDist, f), join("public/ort", f));
copyFileSync(join(vadDist, "silero_vad_legacy.onnx"), "public/models/silero_vad_legacy.onnx");
console.log("runtime files -> public/ort, public/models");
