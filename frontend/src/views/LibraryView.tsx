import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BarChart3,
  Check,
  Copy,
  Download,
  Layers,
  Plus,
  Search,
  Settings,
  StickyNote,
  Trash2,
} from "lucide-react";
import { api, type SetRecord } from "../api";

type LibrarySubTab = "search" | "analytics" | "sets" | "notes" | "settings" | "export";

export function LibraryView() {
  const qc = useQueryClient();
  const [sub, setSub] = useState<LibrarySubTab>("search");
  const [bitQuery, setBitQuery] = useState("");
  const [noteQuery, setNoteQuery] = useState("");

  // Set Builder state
  const [newSetName, setNewSetName] = useState("");
  const [activeSetId, setActiveSetId] = useState<string | null>(null);
  const [newGroupTitle, setNewGroupTitle] = useState("");
  const [addTsByGroup, setAddTsByGroup] = useState<Record<string, string>>({});
  const [copiedSetId, setCopiedSetId] = useState<string | null>(null);

  // Settings & Corrections state
  const [corrFrom, setCorrFrom] = useState("");
  const [corrTo, setCorrTo] = useState("");
  const [settingsSaved, setSettingsSaved] = useState(false);

  const searchQuery = useQuery({
    queryKey: ["fts-search", bitQuery],
    queryFn: () => api.searchBits(bitQuery.trim()),
    enabled: sub === "search" && bitQuery.trim().length >= 2,
  });

  const analyticsQuery = useQuery({
    queryKey: ["analytics"],
    queryFn: () => api.getAnalytics(),
    enabled: sub === "analytics",
  });

  const notesQuery = useQuery({
    queryKey: ["notes", noteQuery],
    queryFn: () => api.listNotes(noteQuery.trim() || undefined),
    enabled: sub === "notes",
  });

  const setsQuery = useQuery({
    queryKey: ["sets"],
    queryFn: () => api.listSets(),
    enabled: sub === "sets",
  });

  const confirmedTsQuery = useQuery({
    queryKey: ["touchstones", "confirmed"],
    queryFn: () => api.listTouchstones("confirmed"),
    enabled: sub === "sets",
  });

  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: () => api.getSettings(),
    enabled: sub === "settings",
  });

  const healthQuery = useQuery({
    queryKey: ["health"],
    queryFn: () => api.health(),
    enabled: sub === "settings",
  });

  const saveSetMut = useMutation({
    mutationFn: (payload: { id?: string; name: string; items: SetRecord["items"] }) =>
      api.saveSet(payload),
    onSuccess: (res) => {
      setActiveSetId(res.id);
      setNewSetName("");
      qc.invalidateQueries({ queryKey: ["sets"] });
      qc.invalidateQueries({ queryKey: ["health"] });
    },
  });

  const deleteSetMut = useMutation({
    mutationFn: (id: string) => api.deleteSet(id),
    onSuccess: () => {
      setActiveSetId(null);
      qc.invalidateQueries({ queryKey: ["sets"] });
      qc.invalidateQueries({ queryKey: ["health"] });
    },
  });

  const patchSettingsMut = useMutation({
    mutationFn: (patch: Parameters<typeof api.patchSettings>[0]) => api.patchSettings(patch),
    onSuccess: () => {
      setSettingsSaved(true);
      setTimeout(() => setSettingsSaved(false), 2000);
      qc.invalidateQueries({ queryKey: ["settings"] });
      qc.invalidateQueries({ queryKey: ["health"] });
    },
  });

  const addCorrMut = useMutation({
    mutationFn: () => api.addCorrection(corrFrom, corrTo),
    onSuccess: () => {
      setCorrFrom("");
      setCorrTo("");
      qc.invalidateQueries({ queryKey: ["settings"] });
    },
  });

  const delCorrMut = useMutation({
    mutationFn: (id: number) => api.deleteCorrection(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["settings"] }),
  });

  const sets = setsQuery.data?.sets || [];
  const activeSet = sets.find((s) => s.id === activeSetId) || sets[0] || null;
  const confirmedList = confirmedTsQuery.data?.touchstones || [];

  const addGroupToSet = () => {
    if (!activeSet || !newGroupTitle.trim()) return;
    const nextItems = [
      ...activeSet.items,
      {
        id: `grp-${Date.now()}`,
        type: "group",
        title: newGroupTitle.trim(),
        children: [],
      },
    ];
    setNewGroupTitle("");
    saveSetMut.mutate({ id: activeSet.id, name: activeSet.name, items: nextItems });
  };

  const addTouchstoneToGroup = (groupId: string) => {
    if (!activeSet) return;
    const tsId = addTsByGroup[groupId];
    if (!tsId) return;
    const ts = confirmedList.find((t) => t.id === tsId);
    const label = ts ? `${ts.keyword ? `${ts.keyword} · ` : ""}${ts.name}` : tsId;
    const nextItems = activeSet.items.map((item) =>
      item.id !== groupId
        ? item
        : {
            ...item,
            children: [
              ...(item.children || []),
              { id: `si-${Date.now()}`, type: "touchstone", touchstoneId: tsId, text: label },
            ],
          }
    );
    setAddTsByGroup((prev) => ({ ...prev, [groupId]: "" }));
    saveSetMut.mutate({ id: activeSet.id, name: activeSet.name, items: nextItems });
  };

  const removeChildFromGroup = (groupId: string, childId: string) => {
    if (!activeSet) return;
    const nextItems = activeSet.items.map((item) =>
      item.id !== groupId
        ? item
        : { ...item, children: (item.children || []).filter((c) => c.id !== childId) }
    );
    saveSetMut.mutate({ id: activeSet.id, name: activeSet.name, items: nextItems });
  };

  const copySetMarkdown = (s: SetRecord) => {
    const lines = [`# ${s.name}`, ""];
    for (const item of s.items) {
      lines.push(`## ${item.title || item.text || "Section"}`);
      for (const ch of item.children || []) {
        lines.push(`- ${ch.text || ch.touchstoneId || "(touchstone)"}`);
      }
      lines.push("");
    }
    navigator.clipboard.writeText(lines.join("\n")).then(() => {
      setCopiedSetId(s.id);
      setTimeout(() => setCopiedSetId(null), 1800);
    });
  };

  const maxTsCount = Math.max(
    1,
    ...(analyticsQuery.data?.top_touchstones.map((t) => t.member_count) || [1])
  );

  return (
    <div className="workspace" style={{ flexDirection: "column" }}>
      <div
        className="row-between wrap"
        style={{
          padding: "12px 24px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg-elevated)",
        }}
      >
        <div className="row wrap">
          <button
            className={`btn ${sub === "search" ? "btn-primary" : ""}`}
            onClick={() => setSub("search")}
          >
            <Search size={14} /> FTS5 Search
          </button>
          <button
            className={`btn ${sub === "analytics" ? "btn-primary" : ""}`}
            onClick={() => setSub("analytics")}
          >
            <BarChart3 size={14} /> Analytics
          </button>
          <button
            className={`btn ${sub === "sets" ? "btn-primary" : ""}`}
            onClick={() => setSub("sets")}
          >
            <Layers size={14} /> Set Builder
          </button>
          <button
            className={`btn ${sub === "notes" ? "btn-primary" : ""}`}
            onClick={() => setSub("notes")}
          >
            <StickyNote size={14} /> Notes
          </button>
          <button
            className={`btn ${sub === "settings" ? "btn-primary" : ""}`}
            onClick={() => setSub("settings")}
          >
            <Settings size={14} /> Settings & ASR Fixes
          </button>
          <button
            className={`btn ${sub === "export" ? "btn-primary" : ""}`}
            onClick={() => setSub("export")}
          >
            <Download size={14} /> Export
          </button>
        </div>
      </div>

      <main className="split-right">
        {sub === "search" && (
          <div className="stack" style={{ maxWidth: 960 }}>
            <input
              className="input"
              placeholder="Instant SQLite FTS5 BM25 search across all bits (e.g. bathroom bouncer, mushroom, red robin)..."
              value={bitQuery}
              onChange={(e) => setBitQuery(e.target.value)}
            />
            {searchQuery.data && (
              <div className="muted" style={{ fontSize: 12.5 }}>
                {searchQuery.data.count} matches for &ldquo;{searchQuery.data.query}&rdquo;
              </div>
            )}
            <div className="stack">
              {(searchQuery.data?.results || []).map((r) => (
                <div key={r.id} className="card stack">
                  <div className="row-between">
                    <strong>{r.title}</strong>
                    <span className="tag tag-cyan mono">bm25 {r.score.toFixed(2)}</span>
                  </div>
                  <div className="dim" style={{ fontSize: 12 }}>
                    {r.source_file}
                  </div>
                  <div className="bit-text">{r.full_text}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {sub === "analytics" && analyticsQuery.data && (
          <div className="stack" style={{ maxWidth: 1080 }}>
            <div className="grid-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
              <div className="card">
                <div className="muted" style={{ fontSize: 12 }}>Touchstone Coverage</div>
                <div style={{ fontSize: 28, fontWeight: 700, color: "var(--accent)" }}>
                  {analyticsQuery.data.assigned_pct}%
                </div>
                <div className="dim" style={{ fontSize: 12 }}>
                  {analyticsQuery.data.assigned_bits} / {analyticsQuery.data.total_bits} bits assigned
                </div>
              </div>
              <div className="card">
                <div className="muted" style={{ fontSize: 12 }}>Unassigned Bits</div>
                <div style={{ fontSize: 28, fontWeight: 700, color: "var(--cyan)" }}>
                  {analyticsQuery.data.unassigned_bits}
                </div>
                <div className="dim" style={{ fontSize: 12 }}>Ready for Hybrid Hunt</div>
              </div>
              <div className="card">
                <div className="muted" style={{ fontSize: 12 }}>Parsed Transcripts</div>
                <div style={{ fontSize: 28, fontWeight: 700, color: "var(--green)" }}>
                  {analyticsQuery.data.parsed_transcripts} / {analyticsQuery.data.total_transcripts}
                </div>
                <div className="dim" style={{ fontSize: 12 }}>Shows with extracted bits</div>
              </div>
              <div className="card">
                <div className="muted" style={{ fontSize: 12 }}>Match Edges</div>
                <div className="stack" style={{ gap: 4, marginTop: 6 }}>
                  {analyticsQuery.data.match_breakdown.map((m) => (
                    <div key={m.relationship} className="row-between" style={{ fontSize: 12.5 }}>
                      <span className="mono">{m.relationship}</span>
                      <span>
                        <strong>{m.count}</strong>{" "}
                        <span className="dim">(avg {m.avg_pct}%)</span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid-2">
              <div className="card stack">
                <h3 className="section-title">Top 20 Recurring Touchstones</h3>
                <div className="stack" style={{ gap: 8 }}>
                  {analyticsQuery.data.top_touchstones.map((t) => (
                    <div key={t.id} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                      <div className="row-between" style={{ fontSize: 12.5 }}>
                        <span>{t.name}</span>
                        <span className="mono muted">
                          {t.member_count} ({t.show_count} shows)
                        </span>
                      </div>
                      <div
                        style={{
                          height: 6,
                          borderRadius: 999,
                          background: "rgba(255,255,255,0.06)",
                          overflow: "hidden",
                        }}
                      >
                        <div
                          style={{
                            width: `${(t.member_count / maxTsCount) * 100}%`,
                            height: "100%",
                            background: "var(--accent)",
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="card stack">
                <h3 className="section-title">Top Comedy Themes (Confirmed Touchstones)</h3>
                <div className="row wrap" style={{ gap: 8 }}>
                  {analyticsQuery.data.top_themes.map((th) => (
                    <span key={th.tag} className="tag tag-cyan" style={{ fontSize: 12.5, padding: "4px 10px" }}>
                      {th.tag} <strong style={{ marginLeft: 5 }}>{th.count}</strong>
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {sub === "sets" && (
          <div className="stack" style={{ maxWidth: 1080 }}>
            <div className="card row-between wrap">
              <div className="row wrap">
                {sets.map((s) => (
                  <button
                    key={s.id}
                    className={`btn ${activeSet?.id === s.id ? "btn-primary" : ""}`}
                    onClick={() => setActiveSetId(s.id)}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
              <div className="row">
                <input
                  className="input"
                  style={{ width: 200 }}
                  placeholder="New set name..."
                  value={newSetName}
                  onChange={(e) => setNewSetName(e.target.value)}
                />
                <button
                  className="btn btn-cyan"
                  disabled={!newSetName.trim() || saveSetMut.isPending}
                  onClick={() =>
                    saveSetMut.mutate({ name: newSetName.trim(), items: [] })
                  }
                >
                  <Plus size={14} /> Create Set
                </button>
              </div>
            </div>

            {activeSet && (
              <div className="stack">
                <div className="card row-between wrap">
                  <h2 style={{ margin: 0, fontSize: 18 }}>{activeSet.name}</h2>
                  <div className="row wrap">
                    <input
                      className="input"
                      style={{ width: 200 }}
                      placeholder="Add section/theme group..."
                      value={newGroupTitle}
                      onChange={(e) => setNewGroupTitle(e.target.value)}
                    />
                    <button className="btn btn-green" disabled={!newGroupTitle.trim()} onClick={addGroupToSet}>
                      <Plus size={14} /> Add Section
                    </button>
                    <button className="btn" onClick={() => copySetMarkdown(activeSet)}>
                      {copiedSetId === activeSet.id ? <Check size={14} /> : <Copy size={14} />}
                      {copiedSetId === activeSet.id ? "Copied!" : "Copy Stage List"}
                    </button>
                    <button
                      className="btn btn-danger"
                      onClick={() => deleteSetMut.mutate(activeSet.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                <div className="grid-2">
                  {activeSet.items.map((item) => (
                    <div key={item.id} className="card stack">
                      <div style={{ fontWeight: 700, color: "var(--accent)", fontSize: 14 }}>
                        {item.title || item.text || item.type}
                      </div>
                      <div className="stack" style={{ gap: 6 }}>
                        {(item.children || []).map((ch) => (
                          <div
                            key={ch.id}
                            className="row-between"
                            style={{
                              padding: "6px 8px",
                              borderRadius: 6,
                              background: "rgba(0,0,0,0.22)",
                              fontSize: 12.5,
                            }}
                          >
                            <span>{ch.text || ch.touchstoneId || "(touchstone)"}</span>
                            <button
                              className="btn btn-danger"
                              style={{ padding: "3px 6px" }}
                              onClick={() => removeChildFromGroup(item.id, ch.id)}
                            >
                              <Trash2 size={11} />
                            </button>
                          </div>
                        ))}
                      </div>
                      <div className="row">
                        <select
                          className="input"
                          value={addTsByGroup[item.id] || ""}
                          onChange={(e) =>
                            setAddTsByGroup((prev) => ({ ...prev, [item.id]: e.target.value }))
                          }
                        >
                          <option value="">Add confirmed touchstone...</option>
                          {confirmedList.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.keyword ? `${t.keyword} · ` : ""}
                              {t.name}
                            </option>
                          ))}
                        </select>
                        <button
                          className="btn btn-cyan"
                          disabled={!addTsByGroup[item.id]}
                          onClick={() => addTouchstoneToGroup(item.id)}
                        >
                          <Plus size={13} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {sub === "notes" && (
          <div className="stack" style={{ maxWidth: 960 }}>
            <div className="row-between">
              <input
                className="input"
                placeholder="Search notes..."
                value={noteQuery}
                onChange={(e) => setNoteQuery(e.target.value)}
              />
              <span className="muted" style={{ whiteSpace: "nowrap" }}>
                {notesQuery.data?.total ?? "…"} notes
              </span>
            </div>
            <div className="stack">
              {(notesQuery.data?.notes || []).map((n) => (
                <div key={n.id} className="card stack">
                  <div className="row-between wrap">
                    <strong>{n.title}</strong>
                    <div className="row">
                      {n.source && <span className="tag">{n.source}</span>}
                      {n.date && <span className="tag mono">{n.date}</span>}
                    </div>
                  </div>
                  <div className="bit-text">{n.text}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {sub === "settings" && settingsQuery.data && (
          <div className="grid-2" style={{ maxWidth: 960 }}>
            <div className="card stack">
              <div className="row-between">
                <h3 style={{ margin: 0 }}>Models & Matching Parameters</h3>
                {settingsSaved && <span className="tag tag-green">Saved</span>}
              </div>

              <label className="stack" style={{ gap: 4 }}>
                <span className="muted" style={{ fontSize: 12 }}>LLM Model (Parse & Match Judge)</span>
                <select
                  className="input"
                  value={settingsQuery.data.settings.llm_model}
                  onChange={(e) => patchSettingsMut.mutate({ llm_model: e.target.value })}
                >
                  {Array.from(
                    new Set([
                      settingsQuery.data.settings.llm_model,
                      ...(healthQuery.data?.ollama.models || []).filter(
                        (m) => !m.includes("embed") && !m.includes("/trigger/") && !m.includes("/cfg:")
                      ),
                    ])
                  ).map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>

              <label className="stack" style={{ gap: 4 }}>
                <span className="muted" style={{ fontSize: 12 }}>Embedding Model</span>
                <input
                  className="input mono"
                  defaultValue={settingsQuery.data.settings.embed_model}
                  onBlur={(e) =>
                    e.target.value.trim() &&
                    patchSettingsMut.mutate({ embed_model: e.target.value.trim() })
                  }
                />
              </label>

              <div className="grid-2">
                <label className="stack" style={{ gap: 4 }}>
                  <span className="muted" style={{ fontSize: 12 }}>Leiden Resolution (default 6.0)</span>
                  <input
                    className="input mono"
                    type="number"
                    step="0.5"
                    defaultValue={settingsQuery.data.settings.leiden_resolution}
                    onBlur={(e) =>
                      patchSettingsMut.mutate({ leiden_resolution: Number(e.target.value) || 6.0 })
                    }
                  />
                </label>
                <label className="stack" style={{ gap: 4 }}>
                  <span className="muted" style={{ fontSize: 12 }}>Dense / BM25 Weight</span>
                  <input
                    className="input mono"
                    type="number"
                    step="0.05"
                    min="0"
                    max="1"
                    defaultValue={settingsQuery.data.settings.hybrid_dense_weight}
                    onBlur={(e) => {
                      const d = Math.max(0, Math.min(1, Number(e.target.value) || 0.55));
                      patchSettingsMut.mutate({
                        hybrid_dense_weight: d,
                        hybrid_bm25_weight: Number((1 - d).toFixed(2)),
                      });
                    }}
                  />
                </label>
              </div>
            </div>

            <div className="card stack">
              <h3 style={{ margin: 0 }}>Universal ASR Corrections</h3>
              <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
                Applied automatically when transcribing new recordings with faster-whisper.
              </p>
              <div className="row">
                <input
                  className="input"
                  placeholder="Wrong word (e.g. quicks)"
                  value={corrFrom}
                  onChange={(e) => setCorrFrom(e.target.value)}
                />
                <input
                  className="input"
                  placeholder="Replacement (e.g. quix)"
                  value={corrTo}
                  onChange={(e) => setCorrTo(e.target.value)}
                />
                <button
                  className="btn btn-cyan"
                  disabled={!corrFrom.trim() || addCorrMut.isPending}
                  onClick={() => addCorrMut.mutate()}
                >
                  <Plus size={14} />
                </button>
              </div>
              <div className="stack" style={{ gap: 6, maxHeight: 260, overflowY: "auto" }}>
                {settingsQuery.data.universal_corrections.map((c) => (
                  <div
                    key={c.id}
                    className="row-between"
                    style={{
                      padding: "6px 10px",
                      borderRadius: 6,
                      background: "rgba(0,0,0,0.22)",
                      fontSize: 12.5,
                    }}
                  >
                    <span className="mono">
                      {c.from_text} → <strong style={{ color: "var(--green)" }}>{c.to_text}</strong>
                    </span>
                    <button
                      className="btn btn-danger"
                      style={{ padding: "3px 6px" }}
                      onClick={() => delCorrMut.mutate(c.id)}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {sub === "export" && (
          <div className="grid-2" style={{ maxWidth: 820 }}>
            <div className="card stack">
              <h3 style={{ margin: 0 }}>Full SQLite JSON Backup</h3>
              <p className="muted" style={{ margin: 0 }}>
                Download a complete portable JSON export of transcripts, bits, matches, touchstones,
                exclusions, notes, sets, and corrections.
              </p>
              <a className="btn btn-primary" href="/api/export/json" download="topix-v2-backup.json">
                <Download size={14} /> Download JSON Backup
              </a>
            </div>
            <div className="card stack">
              <h3 style={{ margin: 0 }}>Obsidian Vault (.zip)</h3>
              <p className="muted" style={{ margin: 0 }}>
                Export all confirmed touchstones as clean YAML-frontmatter Markdown notes with ideal
                texts and all performance transcripts.
              </p>
              <a className="btn btn-cyan" href="/api/export/obsidian.zip" download>
                <Download size={14} /> Download Obsidian Vault
              </a>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
