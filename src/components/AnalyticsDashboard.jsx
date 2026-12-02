import { useMemo, useState, useEffect } from "react";
import { getSimilarityStats } from "../utils/similaritySearch";

const TOUCHSTONE_PALETTE = [
  "#ff6b6b", "#ffa94d", "#ffd43b", "#51cf66",
  "#4ecdc4", "#74c0fc", "#da77f2", "#f783ac",
  "#a9e34b", "#63e6be", "#ff8787", "#ffb347",
];

function hashStr(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) & 0xffffffff;
  return Math.abs(h);
}

function tsColor(tsId) {
  return TOUCHSTONE_PALETTE[hashStr(tsId) % TOUCHSTONE_PALETTE.length];
}

function formatDurationMinSec(seconds) {
  if (!seconds || seconds <= 0) return "0:00";
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.round(seconds % 60);
  if (hrs > 0) return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

const CARD_STYLE = {
  background: "var(--bg-surface)",
  border: "1px solid var(--border-subtle)",
  borderRadius: "var(--radius-lg)",
  padding: "18px 20px",
};

const FULL_CARD_STYLE = {
  ...CARD_STYLE,
  gridColumn: "1 / -1",
};

const SECTION_HEADER = {
  fontSize: 12,
  fontWeight: 700,
  color: "var(--text-secondary)",
  textTransform: "uppercase",
  marginBottom: 12,
  letterSpacing: "0.8px",
};

/**
 * AnalyticsDashboard - Comprehensive statistics and insights
 */
export function AnalyticsDashboard({ topics, matches, touchstones, transcripts, onMergeTags, processing, tagMergeResult, onDismissMergeResult, tagMergePreview, onConfirmMergePreview, onCancelMergePreview }) {
  const stats = useMemo(
    () => calculateStats(topics, matches, touchstones, transcripts),
    [topics, matches, touchstones, transcripts]
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Overview KPI Strip */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 14 }}>
        <StatCard label="Total Bits" value={stats.totalBits} color="var(--accent)" icon="🎯" />
        <StatCard label="Connections" value={stats.totalMatches} color="var(--teal)" icon="🔗" />
        <StatCard label="Touchstones" value={stats.totalTouchstones} color="var(--success)" icon="🌳" />
        {stats.totalMaterialDuration > 0 && (
          <StatCard label="Total Material" value={formatDurationMinSec(stats.totalMaterialDuration)} color="var(--info)" icon="⏱" />
        )}
      </div>

      {/* Main 2-column responsive analytics grid */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(460px, 1fr))", gap: 16, alignItems: "start" }}>
      {/* Bit Distribution — tags with 2+, scrollable */}
      {stats.filteredTags.length > 0 && (
        <div style={FULL_CARD_STYLE}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
            <h3 style={{ ...SECTION_HEADER, marginBottom: 0 }}>Bit Distribution <span style={{ fontWeight: 500, fontSize: 11, color: "var(--text-muted)", textTransform: "none", marginLeft: 6 }}>{stats.filteredTags.length} tags</span></h3>
            {onMergeTags && (
              <button
                onClick={onMergeTags}
                disabled={processing}
                className="btn-sm"
                style={{
                  padding: "5px 12px",
                  background: processing ? "var(--bg-elevated)" : "var(--teal-soft)",
                  border: `1px solid ${processing ? "var(--border-subtle)" : "var(--teal)"}`,
                  color: processing ? "var(--text-muted)" : "var(--teal)",
                  fontSize: 11, fontWeight: 600, cursor: processing ? "default" : "pointer",
                }}
              >
                {processing ? "Merging..." : "Merge Similar Tags"}
              </button>
            )}
          </div>
          <div style={{ maxHeight: 300, overflowY: "auto", paddingRight: 6 }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: "6px 20px" }}>
              {stats.filteredTags.map(([tag, count]) => {
                const maxCount = stats.filteredTags[0]?.[1] || 1;
                const pct = (count / maxCount) * 100;
                const color = TOUCHSTONE_PALETTE[hashStr(tag) % TOUCHSTONE_PALETTE.length];
                return (
                  <div key={tag} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                    <span style={{ color: "var(--text-secondary)", width: 110, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flexShrink: 0, textAlign: "right" }}>{tag}</span>
                    <div style={{ flex: 1, background: "var(--bg-input)", border: "1px solid var(--border-subtle)", borderRadius: 4, height: 14, overflow: "hidden" }}>
                      <div style={{ height: "100%", width: `${pct}%`, background: color, opacity: 0.85, borderRadius: 3, minWidth: 3 }} />
                    </div>
                    <span style={{ color: "var(--text-primary)", fontWeight: 600, fontSize: 11, minWidth: 28, textAlign: "right", flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>{count}</span>
                  </div>
                );
              })}
            </div>
          </div>
          {tagMergePreview && tagMergePreview.proposals?.length > 0 && (() => {
            const groups = new Map();
            for (const p of tagMergePreview.proposals) {
              if (!groups.has(p.to)) groups.set(p.to, []);
              groups.get(p.to).push(p);
            }
            const groupArr = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
            return (
              <div style={{ marginTop: 12, padding: "12px 14px", background: "var(--bg-input)", border: "1px solid var(--warning)", borderRadius: "var(--radius-md)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: "var(--warning)", textTransform: "uppercase", letterSpacing: 0.5 }}>
                    Dry-run preview · {tagMergePreview.proposals.length} merge{tagMergePreview.proposals.length !== 1 ? "s" : ""} → {groups.size} canonical · {tagMergePreview.unchanged} unchanged · {tagMergePreview.masterCount} master tags
                  </span>
                  <span style={{ display: "flex", gap: 6 }}>
                    <button
                      onClick={onConfirmMergePreview}
                      disabled={processing}
                      className="btn-sm btn-green"
                    >
                      Apply Merges
                    </button>
                    <button
                      onClick={onCancelMergePreview}
                      disabled={processing}
                      className="btn-sm"
                    >
                      Cancel
                    </button>
                  </span>
                </div>
                <div style={{ maxHeight: 280, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4 }}>
                  {groupArr.map(([into, props]) => (
                    <div key={into} style={{ fontSize: 12, color: "var(--text-primary)", lineHeight: 1.5 }}>
                      <span style={{ color: "var(--text-secondary)" }}>
                        {props.map((p, i) => (
                          <span key={p.from} title={`${p.source}${p.score != null ? ` · ${(p.score * 100).toFixed(0)}%` : ""}`}>
                            {i > 0 && ", "}
                            <span style={{ color: p.source === "lexical" ? "var(--info)" : p.source === "master-exact" ? "var(--success)" : "var(--text-primary)" }}>{p.from}</span>
                          </span>
                        ))}
                      </span>
                      <span style={{ color: "var(--text-muted)" }}> → </span>
                      <span style={{ color: "var(--warning)", fontWeight: 600 }}>{into}</span>
                    </div>
                  ))}
                </div>
                <div style={{ marginTop: 8, fontSize: 11, color: "var(--text-muted)", display: "flex", gap: 12 }}>
                  <span><span style={{ color: "var(--info)" }}>■</span> lexical</span>
                  <span><span style={{ color: "var(--success)" }}>■</span> master-exact</span>
                  <span><span style={{ color: "var(--text-primary)" }}>■</span> embedding-assigned</span>
                </div>
              </div>
            );
          })()}
          {tagMergeResult && tagMergeResult.length > 0 && (
            <div style={{ marginTop: 12, padding: "10px 12px", background: "var(--success-soft)", border: "1px solid var(--success)", borderRadius: "var(--radius-md)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: "var(--success)", textTransform: "uppercase", letterSpacing: 0.5 }}>
                  Merged {tagMergeResult.length} tag group{tagMergeResult.length !== 1 ? "s" : ""}
                </span>
                <button
                  onClick={onDismissMergeResult}
                  className="btn-sm"
                >
                  dismiss
                </button>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                {tagMergeResult.map((desc, i) => (
                  <div key={i} style={{ fontSize: 11, color: "var(--text-secondary)", fontFamily: "var(--font-mono)" }}>
                    {desc}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Connection Analysis */}
      <div style={CARD_STYLE}>
        <h3 style={SECTION_HEADER}>Connection Analysis</h3>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 12 }}>
          {Object.entries(stats.relationshipDistribution).map(([relationship, count]) => (
            <div key={relationship} style={{ textAlign: "center", padding: "10px 8px", background: "var(--bg-input)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)" }}>
              <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 4, textTransform: "capitalize" }}>
                {relationship.replace(/_/g, " ")}
              </div>
              <div style={{ fontSize: 22, fontWeight: 700, color: "var(--teal)", fontVariantNumeric: "tabular-nums" }}>{count}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Vault Health */}
      <div style={CARD_STYLE}>
        <h3 style={SECTION_HEADER}>Vault Health</h3>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
          <HealthMetric label="Connection Density" value={stats.connectionDensity} description="% of bits with matches" />
          <HealthMetric label="Merge Potential" value={stats.mergePotential} description="% of bits could be merged" />
          <HealthMetric label="Coverage" value={stats.coverage} description="% bits in positions/analysis" />
          <HealthMetric label="Touchstone Rate" value={stats.touchstoneRate} description="% of bits are recurring" />
        </div>
      </div>

      {/* Set Flow — weighted transitions */}
      {stats.commonTransitions.length > 0 && (
        <div style={FULL_CARD_STYLE}>
          <h3 style={SECTION_HEADER}>Set Flow</h3>
          <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 10 }}>
            Directed touchstone transitions across sets — bar fill = frequency
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {stats.commonTransitions.map((t, idx) => (
              <div key={idx} style={{ position: "relative", borderRadius: 6, overflow: "hidden", background: "var(--bg-input)", border: "1px solid var(--border-subtle)" }}>
                <div style={{
                  position: "absolute", inset: 0,
                  width: `${t.percentage}%`,
                  background: "var(--warning-soft)",
                  borderRadius: 6,
                }} />
                <div style={{ position: "relative", display: "flex", alignItems: "center", gap: 8, fontSize: 12, padding: "7px 12px" }}>
                  <span style={{ color: "var(--text-primary)", fontWeight: 600, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.fromName}</span>
                  <span style={{ color: "var(--warning)", flexShrink: 0, fontWeight: 700 }}>→</span>
                  <span style={{ color: "var(--text-primary)", fontWeight: 600, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.toName}</span>
                  <span style={{ color: "var(--info)", fontWeight: 700, flexShrink: 0, fontSize: 11, fontVariantNumeric: "tabular-nums" }}>{t.count}x</span>
                  <span style={{ color: "var(--warning)", fontWeight: 700, fontSize: 11, flexShrink: 0, minWidth: 36, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{t.percentage}%</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      </div>
    </div>
  );
}

/**
 * StatCard - Single statistic card
 */
function StatCard({ label, value, color, icon }) {
  return (
    <div style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-lg)", padding: "16px 18px", textAlign: "center" }}>
      <div style={{ fontSize: 24, marginBottom: 6 }}>{icon}</div>
      <div style={{ fontSize: 28, fontWeight: 800, color, marginBottom: 4, fontVariantNumeric: "tabular-nums" }}>{value}</div>
      <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.6px" }}>{label}</div>
    </div>
  );
}

/**
 * HealthMetric - Health indicator with gauge
 */
function HealthMetric({ label, value, description }) {
  const getColor = (v) => v >= 75 ? "var(--success)" : v >= 50 ? "var(--warning)" : "var(--danger)";
  return (
    <div>
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-primary)", marginBottom: 6 }}>{label}</div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
        <div style={{ flex: 1, background: "var(--bg-input)", border: "1px solid var(--border-subtle)", borderRadius: 4, height: 8, overflow: "hidden" }}>
          <div style={{ height: "100%", width: `${Math.min(100, value)}%`, background: getColor(value), transition: "all 0.3s" }} />
        </div>
        <div style={{ fontSize: 12, fontWeight: 700, color: getColor(value), minWidth: 34, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{Math.round(value)}%</div>
      </div>
      <div style={{ fontSize: 11, color: "var(--text-muted)" }}>{description}</div>
    </div>
  );
}

/**
 * Calculate all statistics
 */
function calculateStats(topics, matches, touchstonesRaw, transcripts) {
  const touchstones = Array.isArray(touchstonesRaw)
    ? touchstonesRaw
    : [...(touchstonesRaw?.confirmed || []), ...(touchstonesRaw?.possible || [])];
  const similarityData = topics.length > 1 ? getSimilarityStats(topics) : null;

  // Tag distribution — all tags, sorted by count
  const tagDistribution = {};
  topics.forEach((t) => {
    t.tags?.forEach((tag) => {
      tagDistribution[tag] = (tagDistribution[tag] || 0) + 1;
    });
  });
  const filteredTags = Object.entries(tagDistribution).filter(([, c]) => c >= 2).sort(([, a], [, b]) => b - a);

  // Relationship distribution
  const relationshipDistribution = {};
  matches.forEach((m) => {
    relationshipDistribution[m.relationship] = (relationshipDistribution[m.relationship] || 0) + 1;
  });

  // Metrics
  const bitsWithMatches = new Set(matches.flatMap((m) => [m.sourceId, m.targetId])).size;
  const isolatedBits = topics.length - bitsWithMatches;
  const connectionDensity = topics.length > 0 ? (bitsWithMatches / topics.length) * 100 : 0;

  const mergePotential = (similarityData?.similarityDistribution?.veryHigh || 0) > 0
    ? (similarityData.similarityDistribution.veryHigh / topics.length) * 100 : 0;

  const positionCoverageCount = topics.filter((t) => t.textPosition).length;
  const coverage = topics.length > 0 ? (positionCoverageCount / topics.length) * 100 : 0;

  const touchstoneInstances = touchstones.reduce((sum, ts) => sum + ts.frequency, 0);
  const touchstoneRate = topics.length > 0 ? (touchstoneInstances / topics.length) * 100 : 0;

  // Total material duration — sum of actual audio durations from transcripts
  let totalMaterialDuration = 0;
  (transcripts || []).forEach((tr) => {
    if (tr.duration_seconds) {
      totalMaterialDuration += tr.duration_seconds;
    }
  });

  // Build bit → touchstone map
  const bitToTouchstone = new Map();
  const tsById = new Map();
  touchstones.forEach((ts) => {
    tsById.set(ts.id, ts);
    (ts.instances || []).forEach((inst) => {
      bitToTouchstone.set(inst.bitId, ts.id);
    });
  });

  // Directed transitions between consecutive touchstones across all sources
  const transitions = new Map();
  let transcriptsWithTouchstones = 0;

  const sourceFiles = [...new Set(topics.map((t) => t.sourceFile))];
  sourceFiles.forEach((source) => {
    const trBits = topics
      .filter((t) => t.sourceFile === source)
      .sort((a, b) => (a.textPosition?.startChar ?? 0) - (b.textPosition?.startChar ?? 0));

    if (trBits.length === 0) return;

    const tsSequence = [];
    trBits.forEach((bit) => {
      const tsId = bitToTouchstone.get(bit.id);
      if (tsId) tsSequence.push(tsId);
    });

    if (tsSequence.length === 0) return;
    transcriptsWithTouchstones++;

    for (let i = 0; i < tsSequence.length - 1; i++) {
      const fromId = tsSequence[i];
      const toId = tsSequence[i + 1];
      if (fromId === toId) continue;
      const transKey = `${fromId}→${toId}`;
      transitions.set(transKey, (transitions.get(transKey) || 0) + 1);
    }
  });

  // Common transitions (top 25)
  const commonTransitions = [...transitions.entries()]
    .map(([key, count]) => {
      const [fromId, toId] = key.split("→");
      return {
        fromName: tsById.get(fromId)?.name || fromId,
        toName: tsById.get(toId)?.name || toId,
        count,
        percentage: transcriptsWithTouchstones > 0 ? Math.round((count / transcriptsWithTouchstones) * 100) : 0,
      };
    })
    .sort((a, b) => b.count - a.count)
    .slice(0, 25);

  return {
    totalBits: topics.length,
    totalMatches: matches.length,
    totalTouchstones: touchstones.length,
    filteredTags,
    relationshipDistribution,
    avgSimilarity: similarityData?.avgSimilarityPerBit || 0,
    bitsWithMatches,
    isolatedBits,
    connectionDensity,
    mergePotential,
    coverage,
    touchstoneRate,
    totalMaterialDuration,
    commonTransitions,
  };
}
