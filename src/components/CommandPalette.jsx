import { useEffect, useMemo, useRef, useState } from "react";
import { SKINS } from "../utils/themes";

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
  const [query, setQuery] = useState("");
  const [remote, setRemote] = useState(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setRemote(null);
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  // Debounced hybrid backend search
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (!q || q.startsWith(">")) {
      setRemote(null);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/v2/search/hybrid?q=${encodeURIComponent(q)}&limit=8`);
        if (res.ok) setRemote(await res.json());
      } catch {
        setRemote(null);
      }
    }, 110);
    return () => clearTimeout(timer);
  }, [query, open]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out = [];

    // Quick actions when empty or prefixed with ">"
    if (!q || q.startsWith(">")) {
      const aq = q.replace(/^>\s*/, "");
      const actions = [
        { id: "act-triage", group: "Actions", label: "Open Touchstone Triage Queue (A/R/S)", hint: `${touchstones.possible?.length || 0} pending`, run: () => { onClose(); onOpenTriage?.(); } },
        { id: "act-cal", group: "Actions", label: "Retrain Active-Learning Match Calibrator", hint: "CPU · <2s", run: () => { onClose(); onRetrainCalibrator?.(); } },
        ...SKINS.map((t) => ({
          id: `skin-${t.id}`,
          group: "Skins",
          label: `Switch skin → ${t.name}`,
          hint: t.badge || "skin",
          run: () => { onSelectSkin?.(t.id); onClose(); },
        })),
        ...["play", "transcripts", "bits", "touchstones", "notes", "sets", "analytics", "graph", "errors", "settings"].map((tab) => ({
          id: `tab-${tab}`,
          group: "Navigate",
          label: `Go to ${tab.charAt(0).toUpperCase() + tab.slice(1)}`,
          hint: "tab",
          run: () => { onNavigateTab?.(tab); onClose(); },
        })),
      ];
      return actions.filter((a) => !aq || a.label.toLowerCase().includes(aq)).slice(0, 14);
    }

    // Touchstones
    const tsAll = [...(touchstones.confirmed || []), ...(touchstones.possible || [])];
    const tsHits = remote?.touchstones?.length
      ? remote.touchstones.map((r) => tsAll.find((t) => t.id === r.id) || r)
      : tsAll.filter((t) => (t.name || "").toLowerCase().includes(q) || (t.keyword || "").toLowerCase().includes(q)).slice(0, 6);
    for (const ts of tsHits.slice(0, 6)) {
      out.push({
        id: `ts-${ts.id}`,
        group: "Touchstones",
        label: ts.name || "Untitled Touchstone",
        sub: ts.keyword ? `[${ts.keyword}] ${ts.summary || ""}` : ts.summary || "",
        hint: ts.category || "touchstone",
        run: () => {
          const full = tsAll.find((t) => t.id === ts.id);
          if (full && onSelectTouchstone) onSelectTouchstone(full);
          else onNavigateTab?.("touchstones");
          onClose();
        },
      });
    }

    // Bits
    const bitHits = remote?.bits?.length
      ? remote.bits
      : topics
          .filter((b) => (b.title || "").toLowerCase().includes(q) || (b.fullText || "").toLowerCase().includes(q))
          .slice(0, 8)
          .map((b) => ({ id: b.id, title: b.title, sourceFile: b.sourceFile, snippet: (b.fullText || "").slice(0, 120) }));
    for (const b of bitHits.slice(0, 8)) {
      out.push({
        id: `bit-${b.id}`,
        group: "Bits",
        label: b.title || "Untitled Bit",
        sub: b.snippet || b.sourceFile || "",
        hint: b.sourceFile ? b.sourceFile.slice(0, 26) : "bit",
        run: () => {
          const full = topics.find((t) => t.id === b.id);
          if (full && onSelectBit) onSelectBit(full);
          else onNavigateTab?.("database");
          onClose();
        },
      });
    }

    // Transcripts
    const trHits = transcripts.filter((tr) => (tr.name || "").toLowerCase().includes(q)).slice(0, 4);
    for (const tr of trHits) {
      out.push({
        id: `tr-${tr.id}`,
        group: "Transcripts",
        label: tr.name,
        sub: `${(tr.text || "").length.toLocaleString()} chars`,
        hint: "mix",
        run: () => {
          onSelectTranscript?.(tr);
          onClose();
        },
      });
    }

    // Notes
    const noteHits = notes
      .filter((n) => (n.title || "").toLowerCase().includes(q) || (n.text || "").toLowerCase().includes(q))
      .slice(0, 4);
    for (const n of noteHits) {
      out.push({
        id: `note-${n.id}`,
        group: "Notes",
        label: n.title || (n.text || "").slice(0, 60),
        sub: (n.text || "").slice(0, 110),
        hint: n.source || "note",
        run: () => {
          onNavigateTab?.("notes");
          onClose();
        },
      });
    }

    // Sets
    const setHits = sets.filter((s) => (s.name || "").toLowerCase().includes(q)).slice(0, 3);
    for (const s of setHits) {
      out.push({
        id: `set-${s.id}`,
        group: "Sets",
        label: s.name,
        sub: `${(s.items || []).length} items`,
        hint: "setlist",
        run: () => {
          onNavigateTab?.("sets");
          onClose();
        },
      });
    }

    return out;
  }, [query, remote, topics, touchstones, transcripts, notes, sets, onClose, onSelectBit, onSelectTouchstone, onSelectTranscript, onNavigateTab, onSelectSkin, onOpenTriage, onRetrainCalibrator]);

  useEffect(() => {
    setActiveIdx(0);
  }, [items.length, query]);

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
