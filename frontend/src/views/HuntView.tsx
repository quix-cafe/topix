import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Radar, RefreshCw, Sparkles } from "lucide-react";
import { api } from "../api";

interface HuntViewProps {
  onJobStarted: (jobId: string) => void;
}

export function HuntView({ onJobStarted }: HuntViewProps) {
  const qc = useQueryClient();
  const [selectedBitId, setSelectedBitId] = useState<string | null>(null);
  const [llmVerdicts, setLlmVerdicts] = useState<
    {
      touchstone_id: string;
      touchstone_name: string;
      cosine_score: number;
      match_percentage: number;
      relationship: string;
      reason: string;
    }[]
  >([]);

  const unassignedQuery = useQuery({
    queryKey: ["bits", "unassigned"],
    queryFn: () => api.listBits({ unassigned_only: true, limit: 250 }),
  });

  const bits = unassignedQuery.data?.bits || [];
  const activeBit = bits.find((b) => b.id === selectedBitId) || bits[0] || null;

  const candidatesQuery = useQuery({
    queryKey: ["bit-candidates", activeBit?.id],
    queryFn: () => api.getBitCandidates(activeBit!.id),
    enabled: Boolean(activeBit?.id),
  });

  const verifyTouchstonesMut = useMutation({
    mutationFn: (bitId: string) => api.verifyBitTouchstones(bitId),
    onSuccess: (data) => setLlmVerdicts(data.suggestions),
  });

  const addBitMut = useMutation({
    mutationFn: ({ tsId, bitId }: { tsId: string; bitId: string }) =>
      api.addBitToTouchstone(tsId, bitId),
    onSuccess: () => {
      setLlmVerdicts([]);
      qc.invalidateQueries({ queryKey: ["bits"] });
      qc.invalidateQueries({ queryKey: ["touchstones"] });
      qc.invalidateQueries({ queryKey: ["health"] });
    },
  });

  const huntUnassignedMut = useMutation({
    mutationFn: () =>
      api.startHunt({
        unassigned_only: true,
        top_k_candidates: 12,
        verify_borderline: true,
      }),
    onSuccess: (job) => onJobStarted(job.id),
  });

  const huntSingleMut = useMutation({
    mutationFn: (bitId: string) =>
      api.startHunt({
        bit_ids: [bitId],
        top_k_candidates: 12,
        verify_borderline: true,
      }),
    onSuccess: (job) => onJobStarted(job.id),
  });

  const embedSyncMut = useMutation({
    mutationFn: () => api.syncEmbeddings(),
    onSuccess: (job) => onJobStarted(job.id),
  });

  return (
    <div className="workspace">
      <aside className="split-left">
        <div className="pane-header">
          <div className="row-between">
            <strong style={{ fontSize: 14 }}>
              Unassigned Bits ({unassignedQuery.data?.total ?? "…"})
            </strong>
            <button
              className="btn"
              title="Embed any new/edited bits & rebuild touchstone centroids"
              onClick={() => embedSyncMut.mutate()}
              disabled={embedSyncMut.isPending}
            >
              <RefreshCw size={13} /> Sync Vecs
            </button>
          </div>
          <button
            className="btn btn-primary"
            onClick={() => huntUnassignedMut.mutate()}
            disabled={huntUnassignedMut.isPending}
          >
            <Radar size={14} />
            {huntUnassignedMut.isPending
              ? "Starting Hunt..."
              : "Run Background Hybrid Hunt (All Unassigned)"}
          </button>
          <span className="dim" style={{ fontSize: 11.5 }}>
            Pipeline: qwen3-embedding:0.6b + FTS5 BM25 → qwen3.5:9b JSON Schema Judge
          </span>
        </div>

        <div className="pane-list">
          {bits.map((b) => (
            <button
              key={b.id}
              className={`list-item ${activeBit?.id === b.id ? "selected" : ""}`}
              onClick={() => {
                setSelectedBitId(b.id);
                setLlmVerdicts([]);
              }}
            >
              <div style={{ fontWeight: 600, fontSize: 13 }}>{b.title || "Untitled bit"}</div>
              <div className="dim" style={{ fontSize: 11.5 }}>
                {b.source_file}
              </div>
            </button>
          ))}
        </div>
      </aside>

      <main className="split-right">
        {activeBit ? (
          <div className="stack">
            <div className="card stack">
              <div className="row-between wrap">
                <div>
                  <h2 style={{ margin: "0 0 4px", fontSize: 19 }}>{activeBit.title}</h2>
                  <span className="dim" style={{ fontSize: 12 }}>
                    {activeBit.source_file} · <span className="mono">{activeBit.id}</span>
                  </span>
                </div>
                <div className="row">
                  <button
                    className="btn btn-cyan"
                    onClick={() => verifyTouchstonesMut.mutate(activeBit.id)}
                    disabled={verifyTouchstonesMut.isPending}
                  >
                    <Sparkles size={14} />
                    {verifyTouchstonesMut.isPending
                      ? "Judging Top-3 Touchstones..."
                      : "LLM Verify Top-3 Touchstones"}
                  </button>
                  <button
                    className="btn"
                    onClick={() => huntSingleMut.mutate(activeBit.id)}
                    disabled={huntSingleMut.isPending}
                  >
                    <Radar size={14} /> Hunt This Bit
                  </button>
                </div>
              </div>
              <div className="bit-text">{activeBit.full_text}</div>
            </div>

            {llmVerdicts.length > 0 && (
              <div className="card stack" style={{ borderColor: "var(--green)" }}>
                <h3 className="section-title" style={{ color: "var(--green)" }}>
                  LLM Verified Touchstone Matches
                </h3>
                {llmVerdicts.map((v) => (
                  <div key={v.touchstone_id} className="row-between wrap">
                    <div>
                      <strong>{v.touchstone_name}</strong>{" "}
                      <span className="tag tag-green">
                        {v.match_percentage}% {v.relationship}
                      </span>
                      <div className="muted" style={{ fontSize: 12.5, marginTop: 4 }}>
                        {v.reason}
                      </div>
                    </div>
                    <button
                      className="btn btn-green"
                      onClick={() =>
                        addBitMut.mutate({ tsId: v.touchstone_id, bitId: activeBit.id })
                      }
                    >
                      <Plus size={14} /> Add to Touchstone
                    </button>
                  </div>
                ))}
              </div>
            )}

            <section className="stack">
              <h3 className="section-title">
                Nearest Confirmed Touchstone Centroids (qwen3-embedding:0.6b)
              </h3>
              <div className="grid-2">
                {(candidatesQuery.data?.nearest_touchstones || []).map((tc) => (
                  <div key={tc.touchstone_id} className="card stack">
                    <div className="row-between">
                      <strong>{tc.name}</strong>
                      <span className="tag tag-accent mono">
                        cos {tc.cosine_score.toFixed(3)}
                      </span>
                    </div>
                    <div className="row-between">
                      <span className="dim" style={{ fontSize: 12 }}>
                        {tc.member_count} performances
                        {tc.keyword ? ` · ${tc.keyword}` : ""}
                      </span>
                      <button
                        className="btn btn-green"
                        onClick={() =>
                          addBitMut.mutate({ tsId: tc.touchstone_id, bitId: activeBit.id })
                        }
                      >
                        <Plus size={13} /> Add
                      </button>
                    </div>
                  </div>
                ))}
                {!candidatesQuery.isLoading &&
                  (candidatesQuery.data?.nearest_touchstones.length || 0) === 0 && (
                    <span className="muted">No confirmed touchstones above threshold (0.45).</span>
                  )}
              </div>
            </section>

            <section className="stack">
              <h3 className="section-title">
                Top Hybrid Bit Candidates (0.55 Dense + 0.45 FTS5 BM25)
              </h3>
              <div className="stack">
                {(candidatesQuery.data?.hybrid_bit_candidates || []).slice(0, 8).map((c) => (
                  <div key={c.bit_id} className="card stack">
                    <div className="row-between wrap">
                      <div>
                        <strong>{c.title}</strong>
                        <span className="dim" style={{ marginLeft: 8, fontSize: 12 }}>
                          {c.source_file}
                        </span>
                      </div>
                      <div className="row">
                        <span className="tag tag-cyan mono">
                          hybrid {c.hybrid_score.toFixed(3)}
                        </span>
                        <span className="tag mono">dense {c.dense_score.toFixed(2)}</span>
                        <span className="tag mono">bm25 {c.bm25_score.toFixed(2)}</span>
                      </div>
                    </div>
                    <div className="bit-text" style={{ maxHeight: 140, overflowY: "auto" }}>
                      {c.full_text}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        ) : (
          <div className="empty-state">
            <Radar size={34} className="dim" />
            <span>Select an unassigned bit to inspect its hybrid & touchstone matches.</span>
          </div>
        )}
      </main>
    </div>
  );
}
