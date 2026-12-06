import { GenreTable } from "./GenreTable";
import { GenreHistory } from "./GenreHistory";
import { useMemo } from "react";
import { getSimilarityStats } from "../../engine/similaritySearch";
import "./AnalyticsDashboard.css";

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
export function AnalyticsDashboard({ onGoToTouchstone, topics, matches, touchstones, transcripts, onMergeTags, processing, tagMergeResult, onDismissMergeResult, tagMergePreview, onConfirmMergePreview, onCancelMergePreview }) {
  const stats = useMemo(
    () => calculateStats(topics, matches, touchstones, transcripts),
    [topics, matches, touchstones, transcripts]
  );

  return (
    <div className="analytics-dashboard-8ef476">
      {/* Overview KPI Strip */}
      <div className="analytics-dashboard-2e5566">
        <StatCard label="Total Bits" value={stats.totalBits} color="var(--accent)" icon="🎯" />
        <StatCard label="Connections" value={stats.totalMatches} color="var(--teal)" icon="🔗" />
        <StatCard label="Touchstones" value={stats.totalTouchstones} color="var(--success)" icon="🌳" />
        {stats.totalMaterialDuration > 0 && (
          <StatCard label="Total Material" value={formatDurationMinSec(stats.totalMaterialDuration)} color="var(--info)" icon="⏱" />
        )}
      </div>

      {/* Main 2-column responsive analytics grid */}
      <div className="analytics-dashboard-0b558f">
      {/* Bit Distribution — tags with 2+, scrollable */}
      {stats.filteredTags.length > 0 && (
        <div style={FULL_CARD_STYLE}>
          <div className="analytics-dashboard-725c2a">
            <h3 style={{ ...SECTION_HEADER, marginBottom: 0 }}>Bit Distribution <span className="analytics-dashboard-0041ef">{stats.filteredTags.length} tags</span></h3>
            {onMergeTags && (
              <button
                onClick={onMergeTags}
                disabled={processing}
                className="btn-sm analytics-dashboard-a690ad"
                style={{ background: processing ? "var(--bg-elevated)" : "var(--teal-soft)", border: `1px solid ${processing ? "var(--border-subtle)" : "var(--teal)"}`, color: processing ? "var(--text-muted)" : "var(--teal)", cursor: processing ? "default" : "pointer" }}
              >
                {processing ? "Merging..." : "Merge Similar Tags"}
              </button>
            )}
          </div>
          <div className="analytics-dashboard-e8ddc6">
            <div className="analytics-dashboard-61c289">
              {stats.filteredTags.map(([tag, count]) => {
                const maxCount = stats.filteredTags[0]?.[1] || 1;
                const pct = (count / maxCount) * 100;
                const color = TOUCHSTONE_PALETTE[hashStr(tag) % TOUCHSTONE_PALETTE.length];
                return (
                  <div className="analytics-dashboard-c78e82" key={tag}>
                    <span className="analytics-dashboard-620b5b">{tag}</span>
                    <div className="analytics-dashboard-4893a9">
                      <div className="analytics-dashboard-e902df" style={{ width: `${pct}%`, background: color }} />
                    </div>
                    <span className="analytics-dashboard-cd7948">{count}</span>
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
              <div className="analytics-dashboard-741823">
                <div className="analytics-dashboard-241252">
                  <span className="analytics-dashboard-533242">
                    Dry-run preview · {tagMergePreview.proposals.length} merge{tagMergePreview.proposals.length !== 1 ? "s" : ""} → {groups.size} canonical · {tagMergePreview.unchanged} unchanged · {tagMergePreview.masterCount} master tags
                  </span>
                  <span className="analytics-dashboard-a60257">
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
                <div className="analytics-dashboard-9b1340">
                  {groupArr.map(([into, props]) => (
                    <div className="analytics-dashboard-e971b7" key={into}>
                      <span className="analytics-dashboard-0f6b1e">
                        {props.map((p, i) => (
                          <span key={p.from} title={`${p.source}${p.score != null ? ` · ${(p.score * 100).toFixed(0)}%` : ""}`}>
                            {i > 0 && ", "}
                            <span style={{ color: p.source === "lexical" ? "var(--info)" : p.source === "master-exact" ? "var(--success)" : "var(--text-primary)" }}>{p.from}</span>
                          </span>
                        ))}
                      </span>
                      <span className="analytics-dashboard-bf4b67"> → </span>
                      <span className="analytics-dashboard-da1c1b">{into}</span>
                    </div>
                  ))}
                </div>
                <div className="analytics-dashboard-e2e540">
                  <span><span className="analytics-dashboard-62e782">■</span> lexical</span>
                  <span><span className="analytics-dashboard-2ab631">■</span> master-exact</span>
                  <span><span className="analytics-dashboard-29dc4c">■</span> embedding-assigned</span>
                </div>
              </div>
            );
          })()}
          {tagMergeResult && tagMergeResult.length > 0 && (
            <div className="analytics-dashboard-b7f60a">
              <div className="analytics-dashboard-8d7976">
                <span className="analytics-dashboard-e115b1">
                  Merged {tagMergeResult.length} tag group{tagMergeResult.length !== 1 ? "s" : ""}
                </span>
                <button
                  onClick={onDismissMergeResult}
                  className="btn-sm"
                >
                  dismiss
                </button>
              </div>
              <div className="analytics-dashboard-5c5eae">
                {tagMergeResult.map((desc, i) => (
                  <div className="analytics-dashboard-81947f" key={i}>
                    {desc}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Premises & Punchlines — joke genres, classified on demand */}
      <div style={{ gridColumn: "1 / -1" }}><GenreTable touchstones={touchstones} onGoToTouchstone={onGoToTouchstone} /></div>

      {/* Every genre verdict any model made (notes + touchstones): disagreements and drift */}
      <GenreHistory onGoToTouchstone={onGoToTouchstone} />

      {/* Connection Analysis */}
      <div style={CARD_STYLE}>
        <h3 style={SECTION_HEADER}>Connection Analysis</h3>
        <div className="analytics-dashboard-6301ff">
          {Object.entries(stats.relationshipDistribution).map(([relationship, count]) => (
            <div className="analytics-dashboard-e37f60" key={relationship}>
              <div className="analytics-dashboard-3bcf56">
                {relationship.replace(/_/g, " ")}
              </div>
              <div className="analytics-dashboard-95e50a">{count}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Vault Health */}
      <div style={CARD_STYLE}>
        <h3 style={SECTION_HEADER}>Vault Health</h3>
        <div className="analytics-dashboard-f78060">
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
          <div className="analytics-dashboard-be1075">
            Directed touchstone transitions across sets — bar fill = frequency
          </div>
          <div className="analytics-dashboard-ef1f3a">
            {stats.commonTransitions.map((t, idx) => (
              <div className="analytics-dashboard-03c102" key={idx}>
                <div className="analytics-dashboard-f26160" style={{ width: `${t.percentage}%` }} />
                <div className="analytics-dashboard-58fe67">
                  <span className="analytics-dashboard-af9755">{t.fromName}</span>
                  <span className="analytics-dashboard-8d0d0c">→</span>
                  <span className="analytics-dashboard-af9755">{t.toName}</span>
                  <span className="analytics-dashboard-bdf324">{t.count}x</span>
                  <span className="analytics-dashboard-61aa44">{t.percentage}%</span>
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
    <div className="analytics-dashboard-aab608">
      <div className="analytics-dashboard-70e6ec">{icon}</div>
      <div className="analytics-dashboard-fa3d71" style={{ color }}>{value}</div>
      <div className="analytics-dashboard-18bc28">{label}</div>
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
      <div className="analytics-dashboard-9a722b">{label}</div>
      <div className="analytics-dashboard-7cd7e0">
        <div className="analytics-dashboard-e324a2">
          <div className="analytics-dashboard-89e4b9" style={{ width: `${Math.min(100, value)}%`, background: getColor(value) }} />
        </div>
        <div className="analytics-dashboard-2bec2b" style={{ color: getColor(value) }}>{Math.round(value)}%</div>
      </div>
      <div className="analytics-dashboard-5b26bf">{description}</div>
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
