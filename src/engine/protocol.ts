/** Messages between an audio source's pipeline and its recognition worker, and what the worker reports. */
export type SourceId = "tab" | "mic";

export interface EngineSettings {
  /** A transformers.js model id: an onnx-community Moonshine (default) or Whisper build. */
  model: string;
  /** Where this app serves its own runtime files (ONNX Runtime WebAssembly, the VAD model). */
  runtimeBase: string;
  vadModelUrl: string;
  /** Where models are downloaded from (default https://huggingface.co); an organization's own mirror works the same. */
  modelHost?: string;
  /** True once the model is installed in this browser: no network request is made for it, ever. */
  offline: boolean;
  /** Re-decode the open utterance this often while someone speaks (ms). 0: no partials. */
  partialIntervalMs: number;
  /** Longest utterance before it is finalized and a new one starts (s). */
  maxUtteranceS: number;
  /** Automatic gain toward a speech level (tab audio is often quiet). */
  agc: boolean;
}

export const DEFAULT_SETTINGS: Omit<EngineSettings, "runtimeBase" | "vadModelUrl"> = {
  model: "onnx-community/moonshine-tiny-ONNX",
  offline: false,
  partialIntervalMs: 1000,
  maxUtteranceS: 20,
  agc: true,
};

export type ToWorker =
  | { type: "init"; settings: EngineSettings }
  | { type: "audio"; source: SourceId; samples: Float32Array }
  | { type: "flush"; source: SourceId };

export type FromWorker =
  | { type: "progress"; file: string; loaded: number; total: number }
  | { type: "ready"; loadMs: number; device: string }
  | { type: "partial"; source: SourceId; start: number; text: string }
  | { type: "final"; source: SourceId; start: number; end: number; text: string; decodeMs: number }
  | { type: "speech"; source: SourceId; speaking: boolean }
  /** Seconds of received audio not yet through VAD and recognition: grows when the machine falls behind. */
  | { type: "lag"; source: SourceId; seconds: number }
  /** Measured cost, every few seconds: ms of VAD and of recognition per second of audio received. */
  | { type: "stats"; vadMsPerAudioS: number; decodeMsPerAudioS: number; finalsQueued: number; partialsSkipped: number; arrivedS: Partial<Record<SourceId, number>> }
  | { type: "flushed"; source: SourceId }
  | { type: "error"; source?: SourceId; message: string; fatal: boolean };
