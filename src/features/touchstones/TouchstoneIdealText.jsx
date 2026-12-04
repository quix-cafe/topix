import { useTouchstoneIdealText } from "./useTouchstoneIdealText";
import "./TouchstoneIdealText.css";


export function TouchstoneIdealText({ touchstone, onUpdateTouchstoneEdits }) {
  const {
    editingIdealText,
    idealTextDraft,
    notesDraft,
    setEditingIdealText,
    setIdealTextDraft,
    setNotesDraft,
    setVersionsOpen,
    versionsOpen,
  } = useTouchstoneIdealText({ touchstone, onUpdateTouchstoneEdits });

  return (
    <div className="card touchstone-ideal-text-4ecc56">
      <div className="touchstone-ideal-text-8d7976">
        <div className="touchstone-ideal-text-79b793">
          Ideal Text
          {touchstone.manualIdealText && <span className="touchstone-ideal-text-56cdfc">(manually edited)</span>}
          {touchstone.idealText && !touchstone.manualIdealText && <span className="touchstone-ideal-text-270d94">(synthesized)</span>}
        </div>
        <div className="touchstone-ideal-text-d2f87c">
          {!editingIdealText && (
            <button className="touchstone-ideal-text-ac5651"
              onClick={() => { setIdealTextDraft(touchstone.idealText || ""); setNotesDraft(touchstone.idealTextNotes || ""); setEditingIdealText(true); }}
            >
              Edit
            </button>
          )}
          {(touchstone.idealTextVersions || []).length > 0 && (
            <button className="touchstone-ideal-text-555b99"
              onClick={() => setVersionsOpen(!versionsOpen)}
              style={{ color: versionsOpen ? "#74c0fc" : "#666" }}
            >
              Versions ({(touchstone.idealTextVersions || []).length})
            </button>
          )}
        </div>
      </div>
      {editingIdealText ? (
        <div>
          <textarea className="touchstone-ideal-text-1965bd"
            value={idealTextDraft}
            onChange={(e) => setIdealTextDraft(e.target.value)}
            autoFocus
            placeholder="Write or paste the ideal version of this bit..."
          />
          <div className="touchstone-ideal-text-c9a6bf">Notes</div>
          <textarea className="touchstone-ideal-text-daf9bc"
            value={notesDraft}
            onChange={(e) => setNotesDraft(e.target.value)}
            placeholder="Notes about this version (what you changed, why, which elements chosen)..."
          />
          <div className="touchstone-ideal-text-21c220">
            <button className="touchstone-ideal-text-3cebb3"
              onClick={() => {
                const versions = [...(touchstone.idealTextVersions || [])];
                const manualIdx = versions.findIndex(v => v.source === "manual");
                const manualVersion = { idealText: idealTextDraft, notes: notesDraft, model: "manual", source: "manual", date: new Date().toISOString() };
                if (manualIdx >= 0) { versions[manualIdx] = manualVersion; } else { versions.push(manualVersion); }
                onUpdateTouchstoneEdits?.(touchstone.id, { idealText: idealTextDraft, idealTextNotes: notesDraft, manualIdealText: true, idealTextVersions: versions });
                setEditingIdealText(false);
              }}
            >
              Save
            </button>
            <button className="touchstone-ideal-text-b5e8c0"
              onClick={() => setEditingIdealText(false)}
            >
              Cancel
            </button>
            {touchstone.manualIdealText && (
              <button className="touchstone-ideal-text-d7ffe2"
                onClick={() => {
                  onUpdateTouchstoneEdits?.(touchstone.id, { manualIdealText: false });
                  setEditingIdealText(false);
                }}
                title="Allow synthesis to overwrite this text"
              >
                Unlock for synthesis
              </button>
            )}
          </div>
        </div>
      ) : touchstone.idealText ? (
        <>
          <div className="touchstone-ideal-text-7721a1">
            {touchstone.idealText}
          </div>
          {touchstone.idealTextNotes && (
            <div className="touchstone-ideal-text-26e97c"
              onClick={() => { setIdealTextDraft(touchstone.idealText || ""); setNotesDraft(touchstone.idealTextNotes); setEditingIdealText(true); }}
              title="Click to edit"
            >
              {touchstone.idealTextNotes}
            </div>
          )}
          {!touchstone.idealTextNotes && (
            <button className="touchstone-ideal-text-b8d9f0"
              onClick={() => { setIdealTextDraft(touchstone.idealText || ""); setNotesDraft(""); setEditingIdealText(true); }}
            >
              + add notes
            </button>
          )}
        </>
      ) : (
        <div className="touchstone-ideal-text-ebff4e">No ideal text yet. Click Edit to write one, or use Synthesize to generate one.</div>
      )}

      {/* Version History */}
      {versionsOpen && (touchstone.idealTextVersions || []).length > 0 && (
        <div className="touchstone-ideal-text-a133c3">
          <div className="touchstone-ideal-text-90e8fe">Version History</div>
          {[...(touchstone.idealTextVersions || [])].reverse().map((v, idx) => {
            const sourceColor = v.source === "manual" ? "#c4b5fd" : v.model === "gemini" ? "#4285f4" : v.model === "claude" ? "#c4946a" : "#51cf66";
            const sourceLabel = v.source === "manual" ? "Manual edit" : v.source === "send-to" ? `Send to ${v.model}` : `Synthesis (${v.model})`;
            const isActive = touchstone.idealText === v.idealText && touchstone.idealTextNotes === (v.notes || "");
            return (
              <div className="touchstone-ideal-text-249234" key={idx} style={{ borderRadius: 6, border: `1px solid ${isActive ? "#51cf6644" : "#1a1a2a"}` }}>
                <div className="touchstone-ideal-text-2898cf">
                  <span className="touchstone-ideal-text-803bba" style={{ color: sourceColor }}>
                    {sourceLabel}
                    {isActive && <span className="touchstone-ideal-text-67beae">active</span>}
                  </span>
                  <div className="touchstone-ideal-text-3a8ee4">
                    <span className="touchstone-ideal-text-521c36">{v.date ? new Date(v.date).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" }) : ""}</span>
                    {!isActive && (
                      <button className="touchstone-ideal-text-4e8897"
                        onClick={() => {
                          onUpdateTouchstoneEdits?.(touchstone.id, { idealText: v.idealText, idealTextNotes: v.notes || "", manualIdealText: v.source === "manual" });
                        }}
                      >
                        Use this
                      </button>
                    )}
                    <button className="touchstone-ideal-text-14355c"
                      onClick={() => {
                        const allVersions = [...(touchstone.idealTextVersions || [])];
                        const realIdx = allVersions.length - 1 - idx;
                        allVersions.splice(realIdx, 1);
                        const edits = { idealTextVersions: allVersions };
                        if (isActive && allVersions.length > 0) {
                          const last = allVersions[allVersions.length - 1];
                          edits.idealText = last.idealText;
                          edits.idealTextNotes = last.notes || "";
                          edits.manualIdealText = last.source === "manual";
                        } else if (isActive) {
                          edits.idealText = "";
                          edits.idealTextNotes = "";
                          edits.manualIdealText = false;
                        }
                        onUpdateTouchstoneEdits?.(touchstone.id, edits);
                      }}
                    >
                      ×
                    </button>
                  </div>
                </div>
                <div className="touchstone-ideal-text-8bd71f">
                  {v.idealText}
                </div>
                {v.notes && <div className="touchstone-ideal-text-ecdc17">{v.notes}</div>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
