import LLMConfigPanel from "./LLMConfigPanel";
import { ExportTab } from "./ExportTab";
import { SKINS } from "../../shared/themes";
import "./SettingsTab.css";

export function SettingsTab({
  availableModels,
  selectedModel,
  onSelectModel,
  embeddingModel,
  onSelectEmbeddingModel,
  processing,
  matches,
  topics,
  onMassCommunion,
  transcriptOps,
  skin,
  onSelectSkin,
}) {
  return (
    <div className="settings-container">
      {/* Appearance & Skins */}
      <h2 className="section-heading">Interface Skins</h2>
      <div className="card card-static">
        <p className="settings-description">
          Switch skins anytime here or from the top bar. Saved locally in your browser.
        </p>
        <div className="skin-gallery">
          {SKINS.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`skin-card ${skin === s.id ? "active" : ""}`}
              onClick={() => onSelectSkin?.(s.id)}
            >
              <div className="skin-swatches">
                {s.swatches.map((hex, i) => (
                  <span
                    key={i}
                    className="skin-swatch"
                    style={{ background: hex }}
                  />
                ))}
              </div>
              <div className="skin-name">
                {s.name} {skin === s.id ? "✓" : ""}
              </div>
              <div className="skin-tagline">{s.tagline}</div>
            </button>
          ))}
        </div>
      </div>

      {/* Full-Width Responsive Settings Grid */}
      <div className="settings-grid settings-tab-ef7a9d">
        <div>
          {/* Model Selection */}
          <h2 className="section-heading">Models</h2>
          <div className="card card-static card-flex">
            {availableModels.length > 0 && (
              <div>
                <div className="field-label">LLM Model</div>
                <select
                  value={selectedModel}
                  onChange={(e) => onSelectModel(e.target.value)}
                  className="dark-select"
                >
                  {availableModels.map((model) => (
                    <option key={model} value={model}>{model}</option>
                  ))}
                </select>
              </div>
            )}
            {availableModels.filter((m) => m.toLowerCase().includes("embed")).length > 0 && (
              <div>
                <div className="field-label">Embedding Model</div>
                <select
                  value={embeddingModel}
                  onChange={(e) => onSelectEmbeddingModel(e.target.value)}
                  title="Embedding model for semantic search"
                  className="dark-select embed"
                >
                  {availableModels
                    .filter((m) => m.toLowerCase().includes("embed"))
                    .map((model) => (
                      <option key={model} value={model}>{model}</option>
                    ))}
                </select>
              </div>
            )}
          </div>

          {/* Match Maintenance */}
          <h2 className="section-heading mt">Match Maintenance</h2>
          <div className="card card-static">
            <p className="settings-description">
              Mass Communion re-evaluates every stored match via the LLM, removing false positives. Processes the most-matched bits first.
            </p>
            <div className="action-row">
              <button
                onClick={onMassCommunion}
                disabled={processing || matches.length === 0}
                className={`mass-communion-btn ${processing || matches.length === 0 ? "disabled" : "enabled"}`}
              >
                {processing ? "Running..." : `Mass Communion (${matches.length} matches)`}
              </button>
              <span className="connection-count">
                {topics.filter((t) => matches.some((m) => m.sourceId === t.id || m.targetId === t.id)).length} bits with connections
              </span>
            </div>
          </div>

          {/* Data Management */}
          <h2 className="section-heading mt">Data Management</h2>
          <div className="card card-static">
            <div className="data-btn-row">
              {[
                { label: "Backup", icon: "📥", onClick: transcriptOps.handleBackup, title: "Download a full database backup as JSON", cls: "btn-sm" },
                { label: "Restore", icon: "📤", onClick: transcriptOps.handleRestore, title: "Restore database from a backup JSON file", cls: "btn-sm" },
                { label: "Reset Touchstones", icon: "🔄", onClick: transcriptOps.handleResetTouchstones, title: "Clear all touchstones and matches for re-detection", cls: "btn-sm btn-red" },
                { label: "Reset Transcripts", icon: "🔄", onClick: transcriptOps.clearProcessedData, title: "Clear bits, matches, touchstones — keep transcripts", cls: "btn-sm" },
                { label: "Fresh DB", icon: "⚠️", onClick: transcriptOps.clearAllData, title: "Delete all data and start over", cls: "btn-sm btn-red" },
              ].map(({ label, icon, onClick, title, cls }) => (
                <button
                  key={label}
                  onClick={onClick}
                  title={title}
                  className={`data-btn ${cls}`}
                >
                  {icon} {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div>
          {/* API Keys */}
          <h2 className="section-heading">External LLMs</h2>
          <div className="card card-static">
            <p className="settings-description">
              Configure API keys for high-end models. Used by &ldquo;Send to...&rdquo; on touchstone details. Keys are stored server-side only.
            </p>
            <LLMConfigPanel />
          </div>

          {/* Export */}
          <div className="export-spacer" />
          <ExportTab
            topics={topics}
            exportVault={transcriptOps.exportVault}
            exportMarkdownZip={transcriptOps.exportMarkdownZip}
            exportSingleMd={transcriptOps.exportSingleMd}
            previewVaultSync={transcriptOps.previewVaultSync}
            syncToVault={transcriptOps.syncToVault}
            undoVaultSync={transcriptOps.undoVaultSync}
          />
        </div>
      </div>
    </div>
  );
}
