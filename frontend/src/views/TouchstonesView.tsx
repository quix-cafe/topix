import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  GitBranch,
  Merge,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { api, type LeidenDetectResponse } from "../api";

export function TouchstonesView() {
  const qc = useQueryClient();
  const [category, setCategory] = useState<"confirmed" | "possible" | "rejected">("confirmed");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showLeiden, setShowLeiden] = useState(false);
  const [resolution, setResolution] = useState(6.0);
  const [leidenData, setLeidenData] = useState<LeidenDetectResponse | null>(null);
  const [editingTs, setEditingTs] = useState(false);
  const [editName, setEditName] = useState("");
  const [editKeyword, setEditKeyword] = useState("");
  const [editTags, setEditTags] = useState("");
  const [editReasons, setEditReasons] = useState("");
  const [editIdeal, setEditIdeal] = useState("");
  const [mergeTargetId, setMergeTargetId] = useState("");

  const listQuery = useQuery({
    queryKey: ["touchstones", category],
    queryFn: () => api.listTouchstones(category),
  });

  const detailQuery = useQuery({
    queryKey: ["touchstone", selectedId],
    queryFn: () => api.getTouchstone(selectedId!),
    enabled: Boolean(selectedId) && !showLeiden,
  });

  const detectMutation = useMutation({
    mutationFn: (persist: boolean) =>
      api.detectLeiden({ resolution, min_edge_score: 60, persist_possible: persist }),
    onSuccess: (data, persist) => {
      setLeidenData(data);
      setShowLeiden(true);
      if (persist) {
        qc.invalidateQueries({ queryKey: ["touchstones"] });
        qc.invalidateQueries({ queryKey: ["health"] });
      }
    },
  });

  const confirmMut = useMutation({
    mutationFn: (id: string) => api.confirmTouchstone(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["touchstones"] });
      qc.invalidateQueries({ queryKey: ["touchstone", selectedId] });
      qc.invalidateQueries({ queryKey: ["health"] });
    },
  });

  const rejectMut = useMutation({
    mutationFn: (id: string) => api.rejectTouchstone(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["touchstones"] });
      qc.invalidateQueries({ queryKey: ["touchstone", selectedId] });
      qc.invalidateQueries({ queryKey: ["health"] });
    },
  });

  const addBitMut = useMutation({
    mutationFn: ({ tsId, bitId }: { tsId: string; bitId: string }) =>
      api.addBitToTouchstone(tsId, bitId),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ["touchstones"] });
      qc.invalidateQueries({ queryKey: ["touchstone", vars.tsId] });
      setLeidenData((prev) =>
        prev
          ? {
              ...prev,
              confirmed_additions: prev.confirmed_additions.filter(
                (a) => !(a.touchstone_id === vars.tsId && a.bit_id === vars.bitId)
              ),
            }
          : prev
      );
    },
  });

  const removeBitMut = useMutation({
    mutationFn: ({ tsId, bitId }: { tsId: string; bitId: string }) =>
      api.removeBitFromTouchstone(tsId, bitId),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ["touchstones"] });
      qc.invalidateQueries({ queryKey: ["touchstone", vars.tsId] });
      setLeidenData((prev) =>
        prev
          ? {
              ...prev,
              confirmed_additions: prev.confirmed_additions.filter(
                (a) => !(a.touchstone_id === vars.tsId && a.bit_id === vars.bitId)
              ),
            }
          : prev
      );
    },
  });

  const synthesizeMut = useMutation({
    mutationFn: (tsId: string) => api.synthesizeTouchstone(tsId),
    onSuccess: (_, tsId) => {
      qc.invalidateQueries({ queryKey: ["touchstone", tsId] });
      qc.invalidateQueries({ queryKey: ["touchstones"] });
    },
  });

  const updateTsMut = useMutation({
    mutationFn: (tsId: string) =>
      api.updateTouchstone(tsId, {
        name: editName,
        keyword: editKeyword,
        theme_tags: editTags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
        user_reasons: editReasons
          .split("\n")
          .map((r) => r.trim())
          .filter(Boolean),
        ideal_text: editIdeal,
      }),
    onSuccess: (_, tsId) => {
      setEditingTs(false);
      qc.invalidateQueries({ queryKey: ["touchstone", tsId] });
      qc.invalidateQueries({ queryKey: ["touchstones"] });
    },
  });

  const mergeTsMut = useMutation({
    mutationFn: ({ targetId, sourceId }: { targetId: string; sourceId: string }) =>
      api.mergeTouchstones(targetId, sourceId),
    onSuccess: (_, vars) => {
      setMergeTargetId("");
      setSelectedId(vars.targetId);
      qc.invalidateQueries({ queryKey: ["touchstones"] });
      qc.invalidateQueries({ queryKey: ["touchstone", vars.targetId] });
      qc.invalidateQueries({ queryKey: ["health"] });
    },
  });

  const confirmedAllQuery = useQuery({
    queryKey: ["touchstones", "confirmed"],
    queryFn: () => api.listTouchstones("confirmed"),
  });

  const openEditTs = () => {
    if (!detailQuery.data) return;
    const t = detailQuery.data.touchstone;
    setEditName(t.name);
    setEditKeyword(t.keyword || "");
    setEditTags(t.theme_tags.join(", "));
    setEditReasons(t.user_reasons.join("\n"));
    setEditIdeal(t.ideal_text || "");
    setEditingTs(true);
  };

  const filtered = useMemo(() => {
    const items = listQuery.data?.touchstones || [];
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        (t.keyword || "").toLowerCase().includes(q) ||
        t.theme_tags.some((tag) => tag.toLowerCase().includes(q))
    );
  }, [listQuery.data, search]);

  return (
    <div className="workspace">
      <aside className="split-left">
        <div className="pane-header">
          <div className="row-between">
            <strong style={{ fontSize: 14 }}>Touchstones</strong>
            <button
              className="btn btn-cyan"
              onClick={() => detectMutation.mutate(false)}
              disabled={detectMutation.isPending}
            >
              <GitBranch size={14} />
              {detectMutation.isPending ? "Clustering..." : "Run Leiden"}
            </button>
          </div>

          <div className="subtabs">
            {(["confirmed", "possible", "rejected"] as const).map((cat) => (
              <button
                key={cat}
                className={`subtab ${category === cat && !showLeiden ? "active" : ""}`}
                onClick={() => {
                  setCategory(cat);
                  setShowLeiden(false);
                }}
              >
                {cat[0].toUpperCase() + cat.slice(1)}
              </button>
            ))}
          </div>

          <input
            className="input"
            placeholder="Filter by name, keyword, theme..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <div className="pane-list">
          {filtered.map((ts) => (
            <button
              key={ts.id}
              className={`list-item ${!showLeiden && selectedId === ts.id ? "selected" : ""}`}
              onClick={() => {
                setShowLeiden(false);
                setSelectedId(ts.id);
              }}
            >
              <div className="row-between">
                <span style={{ fontWeight: 600, fontSize: 13 }}>{ts.name || "Untitled"}</span>
                <span className="tag tag-accent">{ts.member_count}</span>
              </div>
              <div className="row wrap">
                {ts.keyword && <span className="tag tag-cyan mono">{ts.keyword}</span>}
                {ts.theme_tags.slice(0, 3).map((t) => (
                  <span key={t} className="tag">
                    {t}
                  </span>
                ))}
                <span className="dim" style={{ fontSize: 11, marginLeft: "auto" }}>
                  {ts.source_count} shows
                </span>
              </div>
            </button>
          ))}
          {filtered.length === 0 && (
            <div className="empty-state" style={{ padding: 24 }}>
              <span className="muted">No {category} touchstones found.</span>
            </div>
          )}
        </div>
      </aside>

      <main className="split-right">
        {showLeiden && leidenData ? (
          <div className="stack">
            <div className="card row-between wrap">
              <div>
                <h2 style={{ margin: "0 0 4px", fontSize: 18 }}>
                  Leiden Community Detection Explorer
                </h2>
                <span className="muted">
                  Resolution <strong className="mono">{leidenData.resolution}</strong> ·{" "}
                  <strong>{leidenData.confirmed_additions.length}</strong> proposed additions to
                  confirmed touchstones · <strong>{leidenData.possible_clusters.length}</strong> new
                  clusters
                </span>
              </div>
              <div className="row">
                <label className="row muted" style={{ fontSize: 12 }}>
                  Res:
                  <input
                    type="number"
                    step="0.5"
                    min="1"
                    max="12"
                    value={resolution}
                    onChange={(e) => setResolution(Number(e.target.value) || 6.0)}
                    className="input"
                    style={{ width: 70 }}
                  />
                </label>
                <button
                  className="btn"
                  onClick={() => detectMutation.mutate(false)}
                  disabled={detectMutation.isPending}
                >
                  Re-run
                </button>
                <button
                  className="btn btn-primary"
                  onClick={() => detectMutation.mutate(true)}
                  disabled={detectMutation.isPending || leidenData.possible_clusters.length === 0}
                >
                  Save {leidenData.possible_clusters.length} as Possible
                </button>
              </div>
            </div>

            {leidenData.confirmed_additions.length > 0 && (
              <section className="stack">
                <h3 className="section-title">
                  Proposed Additions to Confirmed Touchstones ({leidenData.confirmed_additions.length})
                </h3>
                <div className="grid-2">
                  {leidenData.confirmed_additions.map((a) => (
                    <div key={`${a.touchstone_id}:${a.bit_id}`} className="card stack">
                      <div className="row-between">
                        <div>
                          <div style={{ fontWeight: 600 }}>{a.bit_title}</div>
                          <div className="dim" style={{ fontSize: 11.5 }}>
                            {a.source_file}
                          </div>
                        </div>
                        <span className="tag tag-green">
                          {a.supporting_edges} edge{a.supporting_edges > 1 ? "s" : ""} · {a.best_score}%
                        </span>
                      </div>
                      <div className="muted" style={{ fontSize: 12.5 }}>
                        → <strong style={{ color: "var(--accent)" }}>{a.touchstone_name}</strong>
                      </div>
                      <div className="row">
                        <button
                          className="btn btn-green"
                          onClick={() =>
                            addBitMut.mutate({ tsId: a.touchstone_id, bitId: a.bit_id })
                          }
                        >
                          <Plus size={14} /> Accept into Touchstone
                        </button>
                        <button
                          className="btn btn-danger"
                          onClick={() =>
                            removeBitMut.mutate({ tsId: a.touchstone_id, bitId: a.bit_id })
                          }
                        >
                          <X size={14} /> Reject & Exclude
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <section className="stack">
              <h3 className="section-title">
                New Unassigned Joke Clusters ({leidenData.possible_clusters.length})
              </h3>
              <div className="grid-2">
                {leidenData.possible_clusters.map((c, idx) => (
                  <div key={idx} className="card stack">
                    <div className="row-between">
                      <strong>{c.suggested_name}</strong>
                      <span className="tag tag-cyan">
                        {c.size} bits · {c.source_count} shows · {Math.round(c.avg_confidence * 100)}%
                      </span>
                    </div>
                    <div className="stack" style={{ gap: 6 }}>
                      {c.bits.map((b) => (
                        <div
                          key={b.id}
                          style={{
                            padding: "6px 8px",
                            borderRadius: 6,
                            background: "rgba(0,0,0,0.22)",
                            fontSize: 12.5,
                          }}
                        >
                          <div>{b.title}</div>
                          <div className="dim" style={{ fontSize: 11 }}>
                            {b.source_file}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        ) : detailQuery.data ? (
          <div className="stack">
            <div className="card stack">
              <div className="row-between wrap">
                <div>
                  <div className="row wrap">
                    <h2 style={{ margin: 0, fontSize: 20 }}>{detailQuery.data.touchstone.name}</h2>
                    {detailQuery.data.touchstone.keyword && (
                      <span className="tag tag-cyan mono">
                        {detailQuery.data.touchstone.keyword}
                      </span>
                    )}
                    <span
                      className={`tag ${
                        detailQuery.data.touchstone.category === "confirmed"
                          ? "tag-green"
                          : detailQuery.data.touchstone.category === "rejected"
                          ? "tag-red"
                          : "tag-accent"
                      }`}
                    >
                      {detailQuery.data.touchstone.category}
                    </span>
                  </div>
                  <div className="row wrap" style={{ marginTop: 8 }}>
                    {detailQuery.data.touchstone.theme_tags.map((t) => (
                      <span key={t} className="tag tag-accent">
                        {t}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="row wrap">
                  <button className="btn" onClick={openEditTs}>
                    <Pencil size={13} /> Edit
                  </button>
                  {detailQuery.data.touchstone.category !== "confirmed" && (
                    <button
                      className="btn btn-green"
                      onClick={() => confirmMut.mutate(detailQuery.data.touchstone.id)}
                    >
                      <Check size={14} /> Confirm
                    </button>
                  )}
                  {detailQuery.data.touchstone.category !== "rejected" && (
                    <button
                      className="btn btn-danger"
                      onClick={() => rejectMut.mutate(detailQuery.data.touchstone.id)}
                    >
                      <X size={14} /> Reject
                    </button>
                  )}
                  <button
                    className="btn btn-cyan"
                    onClick={() => synthesizeMut.mutate(detailQuery.data.touchstone.id)}
                    disabled={synthesizeMut.isPending}
                  >
                    <Sparkles size={14} />
                    {synthesizeMut.isPending ? "Synthesizing..." : "Synthesize Ideal Text"}
                  </button>
                </div>
              </div>

              {editingTs && (
                <div className="stack" style={{ paddingTop: 8, borderTop: "1px solid var(--border)" }}>
                  <div className="grid-2">
                    <input
                      className="input"
                      placeholder="Touchstone name"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                    />
                    <input
                      className="input"
                      placeholder="Short keyword slug (e.g. bathroom-bouncer)"
                      value={editKeyword}
                      onChange={(e) => setEditKeyword(e.target.value)}
                    />
                  </div>
                  <input
                    className="input"
                    placeholder="Theme tags (comma-separated)"
                    value={editTags}
                    onChange={(e) => setEditTags(e.target.value)}
                  />
                  <textarea
                    className="input"
                    rows={3}
                    placeholder="User criteria (one per line)"
                    value={editReasons}
                    onChange={(e) => setEditReasons(e.target.value)}
                  />
                  <textarea
                    className="input"
                    rows={5}
                    placeholder="Ideal version text..."
                    value={editIdeal}
                    onChange={(e) => setEditIdeal(e.target.value)}
                  />
                  <div className="row">
                    <button
                      className="btn btn-green"
                      disabled={updateTsMut.isPending}
                      onClick={() => updateTsMut.mutate(detailQuery.data.touchstone.id)}
                    >
                      <Check size={14} /> Save Changes
                    </button>
                    <button className="btn" onClick={() => setEditingTs(false)}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              <div className="row wrap" style={{ paddingTop: 8, borderTop: "1px solid var(--border)" }}>
                <span className="dim" style={{ fontSize: 12 }}>
                  Merge this touchstone into:
                </span>
                <select
                  className="input"
                  style={{ maxWidth: 320 }}
                  value={mergeTargetId}
                  onChange={(e) => setMergeTargetId(e.target.value)}
                >
                  <option value="">Select target confirmed touchstone...</option>
                  {(confirmedAllQuery.data?.touchstones || [])
                    .filter((t) => t.id !== detailQuery.data.touchstone.id)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.member_count})
                      </option>
                    ))}
                </select>
                <button
                  className="btn btn-cyan"
                  disabled={!mergeTargetId || mergeTsMut.isPending}
                  onClick={() =>
                    mergeTsMut.mutate({
                      targetId: mergeTargetId,
                      sourceId: detailQuery.data.touchstone.id,
                    })
                  }
                >
                  <Merge size={13} /> Merge
                </button>
              </div>

              {detailQuery.data.touchstone.user_reasons.length > 0 && (
                <div>
                  <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
                    User Criteria
                  </div>
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {detailQuery.data.touchstone.user_reasons.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </div>
              )}

              {detailQuery.data.touchstone.ideal_text && (
                <div>
                  <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
                    Ideal Version
                  </div>
                  <div className="bit-text">{detailQuery.data.touchstone.ideal_text}</div>
                </div>
              )}
            </div>

            <section className="stack">
              <h3 className="section-title">
                Performances ({detailQuery.data.members.length})
              </h3>
              {detailQuery.data.members.map((m) => (
                <div key={m.bit_id} className="card stack">
                  <div className="row-between wrap">
                    <div>
                      <strong>{m.title}</strong>
                      <span className="dim" style={{ marginLeft: 8, fontSize: 12 }}>
                        {m.source_file}
                      </span>
                    </div>
                    <div className="row">
                      {m.is_core === 1 && <span className="tag tag-accent">core</span>}
                      {m.communion_status && (
                        <span className="tag tag-cyan">{m.communion_status}</span>
                      )}
                      <span className="tag">
                        {m.match_percentage}% {m.relationship}
                      </span>
                      <button
                        className="btn btn-danger"
                        title="Remove from touchstone & record exclusion"
                        onClick={() =>
                          removeBitMut.mutate({
                            tsId: detailQuery.data.touchstone.id,
                            bitId: m.bit_id,
                          })
                        }
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                  <div className="bit-text">{m.full_text}</div>
                </div>
              ))}
            </section>

            {detailQuery.data.removed_bits.length > 0 && (
              <div className="card">
                <h3 className="section-title">
                  Excluded Bits ({detailQuery.data.removed_bits.length})
                </h3>
                <div className="row wrap">
                  {detailQuery.data.removed_bits.map((rb) => (
                    <span key={rb.bit_id} className="tag tag-red">
                      {rb.title}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="empty-state">
            <GitBranch size={36} className="dim" />
            <div style={{ fontSize: 16, fontWeight: 600, color: "var(--text)" }}>
              Select a Touchstone or Run Leiden Clustering
            </div>
            <p className="muted" style={{ maxWidth: 460, margin: 0 }}>
              Leiden community detection replaces v1&apos;s Union-Find (2.5× higher F1) and respects
              all 925 per-touchstone manual exclusions.
            </p>
            <button
              className="btn btn-primary"
              onClick={() => detectMutation.mutate(false)}
              disabled={detectMutation.isPending}
            >
              <GitBranch size={15} /> Inspect Leiden Discoveries Now
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
