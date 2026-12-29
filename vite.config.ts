import { defineConfig, defaultClientConditions } from "vite";
import react from "@vitejs/plugin-react";

// onnxruntime-web: use its "extern wasm" build. The default bundle imports its runtime from a blob: URL, which a
// browser extension's content security policy (script-src 'self') refuses; this build loads ort/*.mjs and *.wasm,
// which the app serves itself (scripts/copy-runtime.mjs).
export default defineConfig({
  plugins: [react()],
  resolve: { conditions: ["onnxruntime-web-use-extern-wasm", ...defaultClientConditions] },
  worker: { format: "es" },
});
