import { useExportTab } from "./useExportTab";
import "./ExportTab.css";


export function ExportTab({
  topics,
  exportVault,
  exportMarkdownZip,
  exportSingleMd,
  previewVaultSync,
  syncToVault,
  undoVaultSync,
}) {
  const {
    handlePreview,
    handleSync,
    handleUndo,
    preview,
    previewing,
    syncResult,
    syncing,
    undoing,
  } = useExportTab({ topics, exportVault, exportMarkdownZip, exportSingleMd, previewVaultSync, syncToVault, undoVaultSync });

  return (
    <div className="export-tab-eb1967">
      <h2 className="section-heading">Export to Obsidian</h2>

      <div className="card card-static export-tab-c260ea">
        <div className="export-tab-18b68d">Sync to Vault</div>
        <p className="settings-description export-tab-c09af2">
          Two-way sync with <code className="export-tab-032fe1">~/ownCloud/Comedy/</code> — writes <code className="export-tab-032fe1">Jokes/</code> (one per touchstone) and <code className="export-tab-032fe1">Sets/</code> (one per set), and pulls any title/text/tag edits you made in Obsidian back into topix first. Conflicts resolve in Obsidian's favor.
        </p>
        <div className="export-tab-eba923">
          <button className="btn btn-secondary" onClick={handlePreview} disabled={topics.length === 0 || previewing || syncing || undoing} title="See which files would be created or changed, without writing anything">
            {previewing ? "Checking..." : "Preview"}
          </button>
          <button className="btn btn-primary" onClick={handleSync} disabled={topics.length === 0 || syncing || undoing}>
            {syncing ? "Syncing..." : "Sync to Vault"}
          </button>
          {syncResult?.ok && !syncResult.undone && (
            <button
              className="btn btn-secondary"
              onClick={handleUndo}
              disabled={undoing}
              title="Restore vault files to their state before the last sync"
            >
              {undoing ? "Undoing..." : "Undo"}
            </button>
          )}
        </div>
        {preview && (
          <div className="export-tab-90d05f">
            {!preview.ok ? (
              <div className="export-tab-d52511">Preview failed: {preview.error}</div>
            ) : (preview.pulled === 0 && (preview.created + preview.modified) === 0) ? (
              <div className="export-tab-314576">Vault is up to date — no changes ({preview.unchanged} files unchanged).</div>
            ) : (
              <div className="export-tab-355eed">
                {/* Pulling edits in from Obsidian */}
                {preview.pulled > 0 && (
                  <div className="export-tab-583910">
                    <div className="export-tab-e745ca">
                      ↓ Pulling {preview.pulled} edit{preview.pulled !== 1 ? "s" : ""} from Obsidian
                      {preview.conflicts > 0 && (
                        <span className="export-tab-a2353e"> · {preview.conflicts} conflict{preview.conflicts !== 1 ? "s" : ""} → Obsidian</span>
                      )}
                    </div>
                    {(preview.pulledItems || []).slice(0, 6).map((it) => (
                      <div className="export-tab-34d32e" key={it.id}>
                        <span className="export-tab-3e9ef3">{it.title}</span>
                        <span className="export-tab-c2bafe" style={{ color: it.conflict ? "#ffa94d" : "#777" }}>
                          {it.fields.join(", ")}{it.conflict ? " ⚠" : ""}
                        </span>
                      </div>
                    ))}
                    {(preview.pulledItems || []).length > 6 && (
                      <div className="export-tab-295f51">+{preview.pulledItems.length - 6} more</div>
                    )}
                  </div>
                )}

                {/* Writing files out to the vault */}
                {(preview.created + preview.modified) > 0 ? (
                  <div className="export-tab-8fb763">
                    <div className="export-tab-21fad2">↑ Writing to vault</div>
                    <div className="export-tab-839c9e" style={{ marginBottom: Object.keys(preview.folders || {}).length ? 8 : 0 }}>
                      <span className="export-tab-f4fbe2">+{preview.created} new</span>
                      <span className="export-tab-e2e290">~{preview.modified} changed</span>
                      <span className="export-tab-e5e678">{preview.unchanged} unchanged</span>
                    </div>
                    {Object.entries(preview.folders || {}).map(([folder, c]) => (
                      <div className="export-tab-88d61e" key={folder}>
                        <span className="export-tab-677f62">{folder}</span>
                        <span>
                          {c.created > 0 && <span className="export-tab-9a92f8">+{c.created} </span>}
                          {c.modified > 0 && <span className="export-tab-931ea3">~{c.modified}</span>}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : preview.pulled > 0 ? (
                  <div className="export-tab-ae877d">No new file changes to write back ({preview.unchanged} unchanged).</div>
                ) : null}
              </div>
            )}
          </div>
        )}
        {syncResult && (
          <div className="export-tab-114af3" style={{ color: syncResult.ok ? "#51cf66" : "#ff6b6b" }}>
            {syncResult.ok
              ? syncResult.undone
                ? `Undo complete: ${syncResult.restored} restored, ${syncResult.removed} new files removed.`
                : `Wrote ${syncResult.written} files.${syncResult.pulled > 0 ? ` Pulled ${syncResult.pulled} edit${syncResult.pulled !== 1 ? "s" : ""} from Obsidian${syncResult.conflicts > 0 ? ` (${syncResult.conflicts} conflict${syncResult.conflicts !== 1 ? "s" : ""} resolved in Obsidian's favor)` : ""}.` : ""}${syncResult.errors.length > 0 ? ` ${syncResult.errors.length} errors.` : ""}`
              : `Error: ${syncResult.error}`}
          </div>
        )}
      </div>

      <div className="card card-static">
        <div className="export-tab-18b68d">Combined Markdown</div>
        <p className="settings-description export-tab-c09af2">
          Single .md file with all topics, tags, and links. Good for quick review or import.
        </p>
        <button className="btn btn-secondary" onClick={exportSingleMd} disabled={topics.length === 0}>
          Download Combined .md
        </button>
      </div>

      <div className="export-tab-375c4b">
        <div className="export-tab-f4f31a">
          Obsidian Setup Tips
        </div>
        <div className="export-tab-c13b32">
          Each touchstone becomes a joke note in <code className="export-tab-032fe1">Jokes/</code> with <code className="export-tab-032fe1">[[wikilinks]]</code> to related jokes and the sets it appears in. Each set becomes an ordered list in <code className="export-tab-032fe1">Sets/</code> linking its jokes. For the best graph experience, enable the core <strong className="export-tab-6a3b31">Graph View</strong> plugin and install <strong className="export-tab-6a3b31">Dataview</strong> for querying by tag/property.
        </div>
      </div>
    </div>
  );
}
