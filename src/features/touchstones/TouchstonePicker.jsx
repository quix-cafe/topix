import { searchTouchstones } from "../../shared/touchstoneSearch";
import { KeywordBadge } from "./touchstoneShared";
import "./TouchstonePicker.css";

export function TouchstonePicker({ accentColor, header, targets, search, setSearch, onSelect, disabled, result, linkedIds }) {
  // Empty search: every target, A→Z (not just the first 30)
  const shown = search?.trim() ? searchTouchstones(targets, search) : [...targets].sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  const linked = new Set(linkedIds || []);
  return (
    <div className="touchstone-picker-949596" style={{ borderRadius: 8, border: `1px solid ${accentColor}33` }}>
      <div className="touchstone-picker-8d2064" style={{ color: accentColor }}>
        {header}
      </div>
      <input className="touchstone-picker-664c94"
        type="text"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search touchstones..."
        autoFocus
      />
      <div className="touchstone-picker-c271af">
        {shown.map((target) => (
          <div className="touchstone-picker-bae82f"
            key={target.id}
            onClick={() => { if (!disabled && !linked.has(target.id)) onSelect(target); }}
            style={{ cursor: disabled || linked.has(target.id) ? "default" : "pointer", opacity: linked.has(target.id) ? 0.5 : 1 }}
            title={linked.has(target.id) ? "Already linked as related" : undefined}
            onMouseEnter={(e) => { e.currentTarget.style.background = "#1a1a2a"; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
          >
            <div>
              <span className="touchstone-picker-bb1600">
                <KeywordBadge keyword={target.keyword} />
                {target.name}
              </span>
              <span className="touchstone-picker-4a5756" style={{ color: target.category === "confirmed" ? "#51cf66" : "#ffa94d" }}>
                {target.category}{linked.has(target.id) ? " · linked" : ""}
              </span>
            </div>
            <span className="touchstone-picker-a8d81f">{target.instances.length} instances</span>
          </div>
        ))}
      </div>
      {result && (
        <div className="touchstone-picker-0cf3dc" style={{ color: result.accepted > 0 ? "#51cf66" : "#ff8888" }}>
          {result.accepted} accepted, {result.rejected} rejected by LLM.
        </div>
      )}
    </div>
  );
}
