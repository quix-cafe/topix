import { useCommandPalette } from "./useCommandPalette";
import "./CommandPalette.css";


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
    <div className="command-palette-803d28"
      onClick={onClose}
    >
      <div className="command-palette-6e5bb4"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="command-palette-1d2541">
          <span className="command-palette-89f53c">⌘K</span>
          <input className="command-palette-334558"
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Hybrid search bits, touchstones, notes, transcripts… or type > for actions"
          />
          <kbd className="command-palette-b9bd05">
            ESC
          </kbd>
        </div>

        <div className="command-palette-6a7c03">
          {items.length === 0 ? (
            <div className="command-palette-b7b1b4">
              No matches for “{query}”
            </div>
          ) : (
            items.map((item, idx) => {
              const selected = idx === activeIdx;
              const prevGroup = idx > 0 ? items[idx - 1].group : null;
              return (
                <div key={item.id}>
                  {item.group !== prevGroup && (
                    <div className="command-palette-af046f">
                      {item.group}
                    </div>
                  )}
                  <div className="command-palette-d4769d"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={item.run}
                    style={{ borderRadius: 8, background: selected ? "var(--bg-elevated)" : "transparent", border: `1px solid ${selected ? "var(--border-strong)" : "transparent"}` }}
                  >
                    <div className="command-palette-62b2fc">
                      <div className="command-palette-5fb469">
                        {item.label}
                      </div>
                      {item.sub && (
                        <div className="command-palette-a13f5b">
                          {item.sub}
                        </div>
                      )}
                    </div>
                    <span className="command-palette-6f0d03">
                      {item.hint}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="command-palette-93bc61">
          <span>↑↓ navigate · Enter open</span>
          <span>Powered by SQLite FTS5 + v2 Engine</span>
        </div>
      </div>
    </div>
  );
}
