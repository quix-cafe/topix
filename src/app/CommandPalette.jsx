import { useCommandPalette } from "./useCommandPalette";


/**
 * Global Cmd+K / Ctrl+K Hybrid Search & Command Palette.
 * Queries /api/v2/search/hybrid (SQLite FTS5 + v2 index) with instant local fallback.
 */
export function CommandPalette({
  open,
  onClose,
  topics = [],
  touchstones = { confirmed: [], possible: [], rejected: [] },
  transcripts = [],
  notes = [],
  sets = [],
  onSelectBit,
  onSelectTouchstone,
  onSelectTranscript,
  onNavigateTab,
  onSelectSkin,
  onOpenTriage,
  onRetrainCalibrator,
}) {
  const {
    activeIdx,
    inputRef,
    items,
    query,
    setActiveIdx,
    setQuery,
  } = useCommandPalette({ open, onClose, onSelectBit, onSelectTouchstone, onSelectTranscript, onNavigateTab, onSelectSkin, onOpenTriage, onRetrainCalibrator, topics, touchstones, transcripts, notes, sets });

  if (!open) return null;

  const handleKeyDown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => (items.length ? (i + 1) % items.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
    } else if (e.key === "Enter" && items[activeIdx]) {
      e.preventDefault();
      items[activeIdx].run();
    }
  };

  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.62)",
        backdropFilter: "blur(6px)",
        zIndex: 9999,
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "center",
        paddingTop: "11vh",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        style={{
          width: "min(680px, 92vw)",
          background: "var(--bg-surface)",
          border: "1px solid var(--border-strong)",
          borderRadius: "var(--radius-lg)",
          boxShadow: "0 24px 64px rgba(0,0,0,0.45)",
          overflow: "hidden",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 16px", borderBottom: "1px solid var(--border-subtle)" }}>
          <span style={{ fontSize: 14, color: "var(--teal)", fontWeight: 700 }}>⌘K</span>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Hybrid search bits, touchstones, notes, transcripts… or type > for actions"
            style={{
              flex: 1,
              background: "transparent",
              border: "none",
              outline: "none",
              color: "var(--text-primary)",
              fontSize: 14,
              fontFamily: "inherit",
            }}
          />
          <kbd style={{ fontSize: 10, padding: "2px 6px", borderRadius: 4, background: "var(--bg-elevated)", color: "var(--text-muted)", border: "1px solid var(--border-subtle)" }}>
            ESC
          </kbd>
        </div>

        <div style={{ maxHeight: "56vh", overflowY: "auto", padding: "6px 8px" }}>
          {items.length === 0 ? (
            <div style={{ padding: "28px 16px", textAlign: "center", color: "var(--text-muted)", fontSize: 13 }}>
              No matches for “{query}”
            </div>
          ) : (
            items.map((item, idx) => {
              const selected = idx === activeIdx;
              const prevGroup = idx > 0 ? items[idx - 1].group : null;
              return (
                <div key={item.id}>
                  {item.group !== prevGroup && (
                    <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.7px", color: "var(--text-muted)", padding: "8px 10px 4px" }}>
                      {item.group}
                    </div>
                  )}
                  <div
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={item.run}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                      padding: "8px 10px",
                      borderRadius: 8,
                      cursor: "pointer",
                      background: selected ? "var(--bg-elevated)" : "transparent",
                      border: `1px solid ${selected ? "var(--border-strong)" : "transparent"}`,
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {item.label}
                      </div>
                      {item.sub && (
                        <div style={{ fontSize: 11, color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", marginTop: 2 }}>
                          {item.sub}
                        </div>
                      )}
                    </div>
                    <span style={{ fontSize: 10, color: "var(--teal)", background: "var(--teal-soft)", padding: "2px 7px", borderRadius: 4, flexShrink: 0, fontWeight: 600 }}>
                      {item.hint}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 14px", borderTop: "1px solid var(--border-subtle)", fontSize: 11, color: "var(--text-muted)" }}>
          <span>↑↓ navigate · Enter open</span>
          <span>Powered by SQLite FTS5 + v2 Engine</span>
        </div>
      </div>
    </div>
  );
}
