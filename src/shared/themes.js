/**
 * Topix Skin / Theme Registry
 * Applies `data-skin="<id>"` to document.documentElement and persists in localStorage.
 */

export const SKIN_STORAGE_KEY = "topix-skin";

export const SKINS = [
  {
    id: "midnight",
    name: "Midnight Club",
    tagline: "Modernized classic dark with crisp contrast & coral-amber accents",
    isLight: false,
    swatches: ["#0b0d14", "#141826", "#f1f5f9", "#ff6b6b", "#ffb347"],
  },
  {
    id: "studio",
    name: "Warm Studio",
    tagline: "Late-night writers' room — espresso charcoal, cream ink & spotlight gold",
    isLight: false,
    swatches: ["#111010", "#1c1917", "#fafaf9", "#f59e0b", "#34d399"],
  },
  {
    id: "paper",
    name: "Editorial Light",
    tagline: "High-contrast daylight paper for coffee shops & bright rooms",
    isLight: true,
    swatches: ["#f5f4f0", "#ffffff", "#111827", "#e11d48", "#0284c7"],
  },
  {
    id: "cyber",
    name: "Neon Terminal",
    tagline: "Pitch-black data density with electric cyan & magenta highlights",
    isLight: false,
    swatches: ["#05070d", "#0e1424", "#f0f9ff", "#22d3ee", "#f472b6"],
  },
  {
    id: "high-contrast",
    name: "Stage High-Contrast",
    tagline: "Maximum legibility for dim green rooms & on-stage glances",
    isLight: false,
    swatches: ["#000000", "#121212", "#ffffff", "#ffd43b", "#4dabf7"],
  },
];

export const DEFAULT_SKIN = "midnight";

export function getStoredSkin() {
  try {
    const saved = localStorage.getItem(SKIN_STORAGE_KEY);
    if (saved && SKINS.some((s) => s.id === saved)) return saved;
  } catch {}
  return DEFAULT_SKIN;
}

export function applySkin(skinId) {
  const valid = SKINS.some((s) => s.id === skinId) ? skinId : DEFAULT_SKIN;
  document.documentElement.setAttribute("data-skin", valid);
  const skin = SKINS.find((s) => s.id === valid);
  document.documentElement.style.colorScheme = skin?.isLight ? "light" : "dark";
  try {
    localStorage.setItem(SKIN_STORAGE_KEY, valid);
  } catch {}
  return valid;
}
