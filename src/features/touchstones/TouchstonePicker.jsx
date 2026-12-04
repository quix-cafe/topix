import { searchTouchstones } from "../../shared/touchstoneSearch";
import { KeywordBadge } from "./touchstoneShared";
import "./TouchstonePicker.css";

export function TouchstonePicker({ accentColor, header, targets, search, setSearch, onSelect, disabled, result }) {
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
        {searchTouchstones(targets, search).map((target) => (
          <div className="touchstone-picker-bae82f"
            key={target.id}
            onClick={() => { if (!disabled) onSelect(target); }}
            style={{ cursor: disabled ? "default" : "pointer" }}
            onMouseEnter={(e) => { e.currentTarget.style.background = "#1a1a2a"; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
          >
            <div>
              <span className="touchstone-picker-bb1600">
                <KeywordBadge keyword={target.keyword} />
                {target.name}
              </span>
              <span className="touchstone-picker-4a5756" style={{ color: target.category === "confirmed" ? "#51cf66" : "#ffa94d" }}>
                {target.category}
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
