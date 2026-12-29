/** The person's transcription settings (local record), and the engine settings they produce. */
import { getPreferences, setPreferences } from "../store/db";
import { legacySettings } from "../store/legacy";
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

/** The person's settings: application data (preferences), so they follow the application to whichever host runs it. */
export async function loadSettings(): Promise<UserSettings> {
  const stored = (await getPreferences()) as Partial<UserSettings> & { searchKey?: string };
  // Settings from before they were application data, kept in this browser; a key never becomes a preference.
  const legacy = Object.keys(stored).length ? null : ((await legacySettings()) as (Partial<UserSettings> & { searchKey?: string }) | null);
  const merged = { ...(legacy ?? {}), ...stored };
  // A key kept in plain settings by an early version moves to the key store, bound to the address it was used with;
  // with no address it cannot be bound and is dropped (the person enters it again).
  if (merged.searchKey && merged.searchBase) {
    const { saveSecret } = await import("../ai/keystore");
    await saveSecret("search", merged.searchKey, merged.searchBase).catch(() => undefined);
  }
  delete merged.searchKey;
  const settings = { ...DEFAULT_USER_SETTINGS, ...merged };
  if (legacy || stored.searchKey) await saveSettings(settings);
  return settings;
}
export async function saveSettings(s: UserSettings) { await setPreferences({ ...s }); }

export async function engineSettings(s: UserSettings): Promise<EngineSettings> {
  return { model: s.model, runtimeBase: runtimeBase(), vadModelUrl: vadModelUrl(), offline: await isInstalled(s.model), partialIntervalMs: s.partials ? DEFAULT_SETTINGS.partialIntervalMs : 0, maxUtteranceS: DEFAULT_SETTINGS.maxUtteranceS, agc: s.agc };
}
