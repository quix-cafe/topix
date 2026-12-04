/** Graph colours resolved from the active skin's CSS custom properties. */

export function readGraphTheme() {
  const styles = getComputedStyle(document.documentElement);
  const bgSurface = styles.getPropertyValue("--bg-surface").trim() || "#0d0d1a";
  const bgElevated = styles.getPropertyValue("--bg-elevated").trim() || "#1a1a2e";
  const borderStrong = styles.getPropertyValue("--border-strong").trim() || "#2e324a";
  const textPrimary = styles.getPropertyValue("--text-primary").trim() || "#e2e8f0";
  const isLightSkin = document.documentElement.dataset.skin === "paper";
  const labelMidGray = isLightSkin ? "#475569" : "#9ca3af";
  const dimNodeColor = isLightSkin ? "#cbd5e1" : "#242736";
  const dimEdgeColor = isLightSkin ? "#e2e8f0" : "#1b1e2c";
  const weakEdgeColor = isLightSkin ? "#94a3b8" : "#5a6278";
  const mutedEdge = borderStrong;
  const unassignedColor = styles.getPropertyValue("--text-muted").trim() || "#64748b";
  const accentColor = styles.getPropertyValue("--accent").trim() || "#ff6b6b";
  const tealColor = styles.getPropertyValue("--info").trim() || "#38bdf8";
  const backdropShadow = isLightSkin ? "#00000028" : "#000000aa";
  return {
    bgSurface,
    bgElevated,
    borderStrong,
    textPrimary,
    isLightSkin,
    labelMidGray,
    dimNodeColor,
    dimEdgeColor,
    weakEdgeColor,
    mutedEdge,
    unassignedColor,
    accentColor,
    tealColor,
    backdropShadow,
  };
}
