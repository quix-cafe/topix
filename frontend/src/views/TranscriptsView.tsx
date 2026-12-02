import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  FileText,
  Merge,
  Pencil,
  Play,
  Plus,
  Radar,
  Scissors,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api, type BitRecord } from "../api";

interface TranscriptsViewProps {
  onJobStarted: (jobId: string) => void;
}

function splitPreviewLines(text: string): { text: string; endOffset: number }[] {
  const lines = text.split(/(?<=[.!?])\s+|\n+/).filter((s) => s.trim().length > 0);
  const out: { text: string; endOffset: number }[] = [];
  let cursor = 0;
  for (const line of lines) {
    const idx = text.indexOf(line, cursor);
    const endOffset = idx >= 0 ? idx + line.length : cursor + line.length;
    out.push({ text: line, endOffset });
    cursor = endOffset;
  }
  return out;
}

export function TranscriptsView({ onJobStarted }: TranscriptsViewProps) {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [granularity, setGranularity] = useState<"fine" | "standard" | "broad">("standard");
  const [editingBitId, setEditingBitId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editSummary, setEditSummary] = useState("");
  const [splittingBitId, setSplittingBitId] = useState<string | null>(null);
  const [showUpload, setShowUpload] = useState(false);
  const [newTrName, setNewTrName] = useState("");
  const [newTrText, setNewTrText] = useState("");

  const listQuery = useQuery({
    queryKey: ["transcripts"],
    queryFn: () => api.listTranscripts(),
  });

  const filtered = useMemo(() => {
    const items = listQuery.data?.transcripts || [];
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter((t) => t.name.toLowerCase().includes(q));
  }, [listQuery.data, search]);

  const activeId = selectedId || filtered[0]?.id || null;

  const detailQuery = useQuery({
    queryKey: ["transcript", activeId],
    queryFn: () => api.getTranscript(activeId!),
    enabled: Boolean(activeId),
  });

  const refreshTranscript = () => {
    qc.invalidateQueries({ queryKey: ["transcript", activeId] });
    qc.invalidateQueries({ queryKey: ["transcripts"] });
    qc.invalidateQueries({ queryKey: ["bits"] });
    qc.invalidateQueries({ queryKey: ["health"] });
  };

  const parseMut = useMutation({
    mutationFn: (id: string) => api.parseTranscript(id, granularity),
    onSuccess: (job) => onJobStarted(job.id),
  });

  const huntTrMut = useMutation({
    mutationFn: (id: string) => api.startHunt({ transcript_id: id, unassigned_only: false }),
    onSuccess: (job) => onJobStarted(job.id),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, title, summary }: { id: string; title: string; summary: string }) =>
      api.updateBit(id, { title, summary }),
    onSuccess: () => {
      setEditingBitId(null);
      refreshTranscript();
    },
  });

  const joinMut = useMutation({
    mutationFn: ({ firstId, secondId }: { firstId: string; secondId: string }) =>
      api.joinBits(firstId, secondId),
    onSuccess: refreshTranscript,
  });

  const splitMut = useMutation({
    mutationFn: ({ bitId, offset }: { bitId: string; offset: number }) =>
      api.splitBit(bitId, offset),
    onSuccess: () => {
      setSplittingBitId(null);
      refreshTranscript();
    },
  });

  const deleteMut = useMutation({
    mutationFn: (bitId: string) => api.deleteBit(bitId),
    onSuccess: refreshTranscript,
  });

  const createTrMut = useMutation({
    mutationFn: async ({ name, text, autoParse }: { name: string; text: string; autoParse: boolean }) => {
      const created = await api.createTranscript(name, text);
      if (autoParse) {
        const job = await api.parseTranscript(created.id, granularity);
        onJobStarted(job.id);
      }
      return created;
    },
    onSuccess: (created) => {
      setShowUpload(false);
      setNewTrName("");
      setNewTrText("");
      setSelectedId(created.id);
      qc.invalidateQueries({ queryKey: ["transcripts"] });
      qc.invalidateQueries({ queryKey: ["health"] });
    },
  });

  const handleFileUpload = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    setNewTrName(file.name);
    setNewTrText(text);
  };

  const startEdit = (b: BitRecord) => {
    setSplittingBitId(null);
    setEditingBitId(b.id);
    setEditTitle(b.title);
    setEditSummary(b.summary);
  };

  const bits = detailQuery.data?.bits || [];

  return (
    <div className="workspace">
      <aside className="split-left">
        <div className="pane-header">
          <div className="row-between">
            <strong style={{ fontSize: 14 }}>
              Transcripts ({listQuery.data?.total ?? "…"})
            </strong>
            <button
              className={`btn ${showUpload ? "btn-primary" : "btn-cyan"}`}
              onClick={() => setShowUpload((v) => !v)}
            >
              <Plus size={13} /> New
            </button>
          </div>
          <input
            className="input"
            placeholder="Filter transcripts..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <div className="pane-list">
          {filtered.map((tr) => (
            <button
              key={tr.id}
              className={`list-item ${activeId === tr.id ? "selected" : ""}`}
              onClick={() => {
                setSelectedId(tr.id);
                setEditingBitId(null);
                setSplittingBitId(null);
              }}
            >
              <div className="row-between">
                <span style={{ fontWeight: 600, fontSize: 12.5 }}>{tr.name}</span>
                <span className="tag tag-cyan">{tr.bit_count} bits</span>
              </div>
              <div className="dim mono" style={{ fontSize: 11 }}>
                {(tr.char_count / 1000).toFixed(1)}k chars
              </div>
            </button>
          ))}
        </div>
      </aside>

      <main className="split-right">
        {showUpload ? (
          <div className="card stack" style={{ maxWidth: 860 }}>
            <div className="row-between">
              <h2 style={{ margin: 0, fontSize: 18 }}>Upload or Paste New Transcript</h2>
              <button className="btn" onClick={() => setShowUpload(false)}>
                <X size={14} /> Close
              </button>
            </div>
            <label className="btn btn-cyan" style={{ width: "fit-content" }}>
              <Upload size={14} /> Choose .txt / .md File
              <input
                type="file"
                accept=".txt,.md"
                style={{ display: "none" }}
                onChange={(e) => handleFileUpload(e.target.files?.[0])}
              />
            </label>
            <input
              className="input"
              placeholder="Transcript filename (e.g. 2026-12-02 Open Mic.md)"
              value={newTrName}
              onChange={(e) => setNewTrName(e.target.value)}
            />
            <textarea
              className="input"
              rows={12}
              placeholder="Paste full transcript text here..."
              value={newTrText}
              onChange={(e) => setNewTrText(e.target.value)}
              style={{ resize: "vertical", fontFamily: "inherit" }}
            />
            <div className="row">
              <button
                className="btn btn-primary"
                disabled={!newTrName.trim() || !newTrText.trim() || createTrMut.isPending}
                onClick={() =>
                  createTrMut.mutate({ name: newTrName.trim(), text: newTrText, autoParse: true })
                }
              >
                <Play size={14} /> Save & Single-Pass Parse
              </button>
              <button
                className="btn"
                disabled={!newTrName.trim() || !newTrText.trim() || createTrMut.isPending}
                onClick={() =>
                  createTrMut.mutate({ name: newTrName.trim(), text: newTrText, autoParse: false })
                }
              >
                Save Only
              </button>
            </div>
          </div>
        ) : detailQuery.data ? (
          <div className="stack">
            <div className="card row-between wrap">
              <div>
                <h2 style={{ margin: "0 0 4px", fontSize: 18 }}>
                  {detailQuery.data.transcript.name}
                </h2>
                <span className="muted">
                  {detailQuery.data.transcript.text.length.toLocaleString()} chars ·{" "}
                  <strong>{bits.length}</strong> extracted bits
                </span>
              </div>
              <div className="row wrap">
                <select
                  className="input"
                  style={{ width: "auto" }}
                  value={granularity}
                  onChange={(e) => setGranularity(e.target.value as "fine" | "standard" | "broad")}
                  title="Bit segmentation granularity"
                >
                  <option value="fine">Fine (10-18 bits/set)</option>
                  <option value="standard">Standard (6-14 bits/set)</option>
                  <option value="broad">Broad (3-7 chunks/set)</option>
                </select>
                <button
                  className="btn btn-primary"
                  onClick={() => parseMut.mutate(detailQuery.data.transcript.id)}
                  disabled={parseMut.isPending}
                >
                  <Play size={14} /> Single-Pass Parse (v2)
                </button>
                <button
                  className="btn btn-cyan"
                  onClick={() => huntTrMut.mutate(detailQuery.data.transcript.id)}
                  disabled={huntTrMut.isPending || bits.length === 0}
                >
                  <Radar size={14} /> Hunt Transcript
                </button>
              </div>
            </div>

            <div className="stack">
              {bits.map((b, idx) => {
                const nextBit = bits[idx + 1];
                const isEditing = editingBitId === b.id;
                const isSplitting = splittingBitId === b.id;
                const splitLines = isSplitting ? splitPreviewLines(b.full_text) : [];

                return (
                  <div key={b.id} className="card stack">
                    <div className="row-between wrap">
                      <div className="row" style={{ flex: 1, minWidth: 200 }}>
                        <span className="dim mono">#{idx + 1}</span>
                        {isEditing ? (
                          <input
                            className="input"
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                          />
                        ) : (
                          <strong>{b.title}</strong>
                        )}
                      </div>

                      <div className="row wrap">
                        <span className="tag mono">
                          {b.start_char}..{b.end_char}
                        </span>
                        {isEditing ? (
                          <>
                            <button
                              className="btn btn-green"
                              onClick={() =>
                                updateMut.mutate({ id: b.id, title: editTitle, summary: editSummary })
                              }
                            >
                              <Check size={13} /> Save
                            </button>
                            <button className="btn" onClick={() => setEditingBitId(null)}>
                              <X size={13} />
                            </button>
                          </>
                        ) : (
                          <>
                            <button className="btn" title="Edit title & summary" onClick={() => startEdit(b)}>
                              <Pencil size={13} />
                            </button>
                            <button
                              className={`btn ${isSplitting ? "btn-cyan" : ""}`}
                              title="Split bit at sentence boundary"
                              onClick={() => setSplittingBitId(isSplitting ? null : b.id)}
                            >
                              <Scissors size={13} /> Split
                            </button>
                            {nextBit && (
                              <button
                                className="btn"
                                title={`Join with #${idx + 2}: ${nextBit.title}`}
                                onClick={() =>
                                  joinMut.mutate({ firstId: b.id, secondId: nextBit.id })
                                }
                                disabled={joinMut.isPending}
                              >
                                <Merge size={13} /> Join Next
                              </button>
                            )}
                            <button
                              className="btn btn-danger"
                              title="Delete bit"
                              onClick={() => deleteMut.mutate(b.id)}
                              disabled={deleteMut.isPending}
                            >
                              <Trash2 size={13} />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {isEditing ? (
                      <input
                        className="input"
                        placeholder="Summary..."
                        value={editSummary}
                        onChange={(e) => setEditSummary(e.target.value)}
                      />
                    ) : (
                      b.summary && (
                        <div className="muted" style={{ fontSize: 12.5 }}>
                          {b.summary}
                        </div>
                      )
                    )}

                    {isSplitting ? (
                      <div className="stack" style={{ gap: 6 }}>
                        <div className="tag tag-cyan" style={{ width: "fit-content" }}>
                          Click a sentence below to split this bit right AFTER it
                        </div>
                        {splitLines.map((ln, li) => {
                          const canSplit =
                            ln.endOffset > 10 && ln.endOffset < b.full_text.length - 10;
                          return (
                            <button
                              key={li}
                              className="list-item"
                              style={{
                                border: "1px solid var(--border)",
                                background: "rgba(0,0,0,0.22)",
                                opacity: canSplit ? 1 : 0.45,
                              }}
                              disabled={!canSplit || splitMut.isPending}
                              onClick={() =>
                                splitMut.mutate({ bitId: b.id, offset: ln.endOffset })
                              }
                            >
                              <span style={{ fontSize: 13 }}>{ln.text}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="bit-text">{b.full_text}</div>
                    )}

                    {b.tags.length > 0 && (
                      <div className="row wrap">
                        {b.tags.map((t) => (
                          <span key={t} className="tag">
                            {t}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="empty-state">
            <FileText size={34} className="dim" />
            <span>Select a transcript to view, mix, or single-pass parse its bits.</span>
          </div>
        )}
      </main>
    </div>
  );
}
