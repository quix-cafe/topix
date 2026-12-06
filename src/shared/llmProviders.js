import { EXTERNAL_PROVIDERS } from "../features/touchstones/useTouchstoneLLM";
import { parseGeminiVariant } from "../llm/geminiModels";

/** Model choices for classification jobs: the local model or an external one (via the passthru). */
export const CLASSIFY_PROVIDERS = [{ id: "local", label: "Local model" }, ...EXTERNAL_PROVIDERS.filter((p) => p.id !== "manual")];

/** A provider id ("local", "gemini-pro-high", "claude", …) → the job request fields. */
export function providerBody(provider) {
  const gm = String(provider || "local").match(/^gemini-(.+)$/);
  const { geminiModel, thinkingLevel } = gm ? parseGeminiVariant(gm[1]) : {};
  return { provider: gm ? "gemini" : provider || "local", gemini_model: geminiModel, thinking_level: thinkingLevel };
}

export function loadProviderPref(key) {
  try { return localStorage.getItem(key) || "local"; } catch { return "local"; }
}
export function saveProviderPref(key, v) {
  try { localStorage.setItem(key, v); } catch { /* private mode */ }
}
