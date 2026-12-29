/** The person's transcription settings (local record), and the engine settings they produce. */
import { getSetting, setSetting } from "../store/db";
import { DEFAULT_SETTINGS, type EngineSettings } from "../engine/protocol";
import { isInstalled, runtimeBase, vadModelUrl } from "../engine/models";

export interface UserSettings {
  model: string;
  partials: boolean;
  agc: boolean;
  micByDefault: boolean;
  /** AppPort Search: off unless the person turns it on and gives an address. */
  searchEnabled: boolean;
  searchBase: string;
  /** The research agent's model: a provider and one of the models it lists (its key is in the key store). */
  modelProvider: string;
  modelId: string;
  /** Days to keep meetings; 0 keeps them until deleted. */
  retentionDays: number;
  consentAcknowledged: boolean;
}

export const DEFAULT_USER_SETTINGS: UserSettings = { model: DEFAULT_SETTINGS.model, partials: true, agc: true, micByDefault: true, searchEnabled: false, searchBase: "", modelProvider: "anthropic", modelId: "", retentionDays: 0, consentAcknowledged: false };

export async function loadSettings(): Promise<UserSettings> {
  const stored = await getSetting<Partial<UserSettings> & { searchKey?: string }>("user", {});
  // Earlier versions kept the Search key in plain settings: move it into the key store, once.
  if (stored.searchKey) {
    const { saveSecret } = await import("../ai/keystore");
    await saveSecret("search", stored.searchKey);
    delete stored.searchKey;
    await setSetting("user", stored);
  }
  return { ...DEFAULT_USER_SETTINGS, ...stored };
}
export async function saveSettings(s: UserSettings) { await setSetting("user", s); }

export async function engineSettings(s: UserSettings): Promise<EngineSettings> {
  return { model: s.model, runtimeBase: runtimeBase(), vadModelUrl: vadModelUrl(), offline: await isInstalled(s.model), partialIntervalMs: s.partials ? DEFAULT_SETTINGS.partialIntervalMs : 0, maxUtteranceS: DEFAULT_SETTINGS.maxUtteranceS, agc: s.agc };
}
