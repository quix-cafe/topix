/**
 * Gemini web-UI model × thinking-effort combinations offered by every "Send to…" menu.
 * Sent to the passthru as {gemini_model, thinking_level}; backend/passthru/gemini.py maps
 * the model id onto the picker entry (hydrogen → "Everyday help", neon → "Deeper analysis").
 */
export const GEMINI_MODELS = [
  { id: "hydrogen", label: "Hydrogen" },
  { id: "neon", label: "Neon" },
];

export const GEMINI_EFFORTS = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Med" },
  { id: "high", label: "Hi" },
];

/** [{ id: "hydrogen-low", model, effort, label: "Hydrogen @ Low", menuLabel: "Gemini: Hydrogen @ Low" }, …] */
export const GEMINI_VARIANTS = GEMINI_MODELS.flatMap((m) =>
  GEMINI_EFFORTS.map((e) => ({
    id: `${m.id}-${e.id}`,
    model: m.id,
    effort: e.id,
    label: `${m.label} @ ${e.label}`,
    menuLabel: `Gemini: ${m.label} @ ${e.label}`,
  })),
);

export const DEFAULT_GEMINI_VARIANT = "neon-high";

/** "neon-high" → { geminiModel: "neon", thinkingLevel: "high" } (unknown ids pass through as a bare model). */
export function parseGeminiVariant(variantId) {
  const v = GEMINI_VARIANTS.find((x) => x.id === variantId);
  return v ? { geminiModel: v.model, thinkingLevel: v.effort } : { geminiModel: variantId, thinkingLevel: undefined };
}

export const geminiVariantLabel = (variantId) =>
  GEMINI_VARIANTS.find((x) => x.id === variantId)?.menuLabel || `Gemini ${variantId}`;
