/**
 * Model providers for the research agent, each with its models listed by the provider itself (so the dropdown is
 * never a stale hard-coded list). The key comes from the key store and goes only to that provider.
 */
import Anthropic from "@anthropic-ai/sdk";
import { readSecret } from "./keystore";

export interface ModelChoice { id: string; label: string; createdAt?: string }

export interface Provider {
  id: string;
  label: string;
  /** Where its API answers (the only host its key is sent to). */
  origin: string;
  keyHint: string;
  /** The model to preselect when the provider lists it. */
  preferred: string;
  listModels(key: string): Promise<ModelChoice[]>;
}

export const anthropicClient = (apiKey: string) =>
  // The key is the person's own, entered in this extension and sent only to the Anthropic API from it.
  new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

export const PROVIDERS: Provider[] = [
  {
    id: "anthropic",
    label: "Anthropic (Claude)",
    origin: "https://api.anthropic.com",
    keyHint: "sk-ant-…",
    preferred: "claude-opus-5-6",
    async listModels(key) {
      const out: ModelChoice[] = [];
      for await (const m of anthropicClient(key).models.list()) out.push({ id: m.id, label: m.display_name, createdAt: m.created_at });
      return out.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
    },
  },
];

export const providerById = (id: string) => PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0]!;
export const keyService = (providerId: string) => `model.${providerId}`;

/** The models the person's key can use, from the provider. */
export async function modelsFor(providerId: string): Promise<ModelChoice[]> {
  const key = await readSecret(keyService(providerId));
  if (!key) throw new Error("Save a key for this provider first.");
  return providerById(providerId).listModels(key);
}
