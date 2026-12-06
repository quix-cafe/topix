import { parseFilenameClient, ratingColor, RATING_FONT } from "../../shared/filenameUtils";
import "./touchstoneShared.css";

export const RELATIONSHIP_OPTIONS = ["same_bit", "evolved", "related", "callback", "tag-on"];

export const COMMUNION_STATUS_CONFIG = {
  sainted: { label: "Sainted", color: "#51cf66", bg: "#51cf6618", border: "#51cf6633", icon: "✦" },
  blessed: { label: "Blessed", color: "#f5c218", bg: "#f5c21818", border: "#f5c21833", icon: "✓" },
  purgatory: { label: "Purgatory", color: "#888", bg: "#88888818", border: "#88888833", icon: "◌" },
  damned: { label: "Damned", color: "#ff6b6b", bg: "#ff6b6b18", border: "#ff6b6b33", icon: "⚠" },
};

export function pctColor(pct) {
  if (pct >= 90) return "#51cf66";
  if (pct >= 80) return "#8bc98b";
  if (pct >= 70) return "#ffa94d";
  if (pct >= 60) return "#e8a44c";
  if (pct >= 50) return "#ff8c42";
  if (pct >= 40) return "#ff6b6b";
  return "#cc5555";
}

export function KeywordBadge({ keyword }) {
  if (!keyword) return null;
  return (
    <span className="touchstone-shared-747a84">
      {keyword}
    </span>
  );
}

export function StyledFilename({ sourceFile, style }) {
  const p = parseFilenameClient(sourceFile || "");
  const rc = ratingColor(p.rating);
  return (
    <span style={{ fontSize: 10, fontFamily: "'JetBrains Mono', monospace", ...style }}>
      {p.rating && <span style={{ padding: "1px 3px", borderRadius: 2, background: rc.bg, color: rc.fg, fontWeight: 700, ...RATING_FONT }}>{p.rating}</span>}
      <span className="touchstone-shared-e5e678" style={{ marginLeft: p.rating ? 3 : 0 }}>{p.title}</span>
      {p.duration && <span className="touchstone-shared-81e363">{p.duration}</span>}
    </span>
  );
}

/**
 * Stacked bar of fit grades (sainted / blessed / purgatory / damned). With `onPick`, each
 * segment's legend entry is a toggle (used to filter performances).
 */
export function FitBar({ fit, compact = false, active = null, onPick = null }) {
  const order = ["sainted", "blessed", "purgatory", "damned"];
  const total = order.reduce((s, k) => s + (fit[k] || 0), 0);
  if (!total) return null;
  return (
    <span className={`ts-fitbar ${compact ? "compact" : ""}`}>
      <span className="ts-fitbar-track" aria-hidden="true">
        {order.map((k) => fit[k] ? (
          <span key={k} style={{ flexGrow: fit[k], background: COMMUNION_STATUS_CONFIG[k].color, opacity: active && active !== k ? 0.25 : 1 }} />
        ) : null)}
      </span>
      {!compact && (
        <span className="ts-fitbar-legend">
          {order.map((k) => fit[k] ? (
            onPick ? (
              <button key={k} type="button" className={`ts-fit-chip ${active === k ? "on" : ""}`} style={{ color: COMMUNION_STATUS_CONFIG[k].color }}
                onClick={() => onPick(active === k ? null : k)} title={`Show only ${COMMUNION_STATUS_CONFIG[k].label.toLowerCase()} performances`}>
                {COMMUNION_STATUS_CONFIG[k].icon} {fit[k]} {COMMUNION_STATUS_CONFIG[k].label.toLowerCase()}
              </button>
            ) : (
              <span key={k} className="ts-fit-chip" style={{ color: COMMUNION_STATUS_CONFIG[k].color }}>
                {COMMUNION_STATUS_CONFIG[k].icon} {fit[k]}
              </span>
            )
          ) : null)}
        </span>
      )}
    </span>
  );
}
