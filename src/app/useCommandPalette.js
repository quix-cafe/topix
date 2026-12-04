import { hybridSearch } from "../api/search";
import { useEffect, useMemo, useRef, useState } from "react";
import { SKINS } from "../shared/themes";

export function useCommandPalette({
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
        setRemote(await hybridSearch(q, 8));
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

  return {
    activeIdx,
    inputRef,
    items,
    query,
    setActiveIdx,
    setQuery,
  };
}
