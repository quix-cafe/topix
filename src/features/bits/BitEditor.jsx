import { useBitEditor } from "./useBitEditor";
import "./BitEditor.css";


/**
 * BitEditor - UI for splitting bits into multiple segments
 * Click on text to mark split points, then generate new bits
 */
export function BitEditor({ transcript, bit, onSplitComplete, onCancel }) {
  const {
    bitText,
    handleTextClick,
    mode,
    newBits,
    segments,
    setMode,
    setSplitPoints,
    splitPoints,
    start,
    textRef,
  } = useBitEditor({ transcript, bit, onSplitComplete, onCancel });

  return (
    <div className="bit-editor-16e80f"
    >
      <div className="bit-editor-045aac">
        <div className="bit-editor-1a9858">
          Split Bit
        </div>
        <div className="bit-editor-a02ee9">
          {mode === "split"
            ? "Click on the text to mark split points. Splits snap to word boundaries."
            : `${splitPoints.length} split point(s). ${newBits.length} segment(s) will be created.`}
        </div>
      </div>

      {/* Text preview with split points shown inline */}
      <div className="bit-editor-ae032b"
        ref={textRef}
        style={{ cursor: mode === "split" ? "text" : "default" }}
        onClick={handleTextClick}
      >
        {segments.map((seg, idx) => (
          <span key={idx}>
            {idx > 0 && (
              <span className="bit-editor-dc2bc6" />
            )}
            <span
              data-seg-idx={idx}
              style={idx > 0 || splitPoints.length > 0 ? {
                background: `hsla(${(idx * 60 + 160) % 360}, 40%, 20%, 0.3)`,
                borderRadius: 2,
              } : undefined}
            >{seg}</span>
          </span>
        ))}
      </div>

      {/* Split points list */}
      {splitPoints.length > 0 && (
        <div className="bit-editor-045aac">
          <div className="bit-editor-3dc0a9">
            Split points ({splitPoints.length})
          </div>
          <div className="bit-editor-d6ed84">
            {splitPoints.map((point, idx) => {
              const localOffset = point - start;
              // Show a snippet around the split point
              const before = bitText.substring(Math.max(0, localOffset - 12), localOffset);
              const after = bitText.substring(localOffset, Math.min(bitText.length, localOffset + 12));
              return (
                <div className="bit-editor-2c6a8e"
                  key={idx}
                >
                  <span className="bit-editor-370d23">
                    …{before}<span className="bit-editor-7ef311">|</span>{after}…
                  </span>
                  <button className="bit-editor-2ab7a0"
                    onClick={(e) => { e.stopPropagation(); setSplitPoints(splitPoints.filter((_, i) => i !== idx)); }}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Preview of new bits */}
      {mode === "preview" && newBits.length > 0 && (
        <div className="bit-editor-045aac">
          <div className="bit-editor-3dc0a9">
            Preview ({newBits.length} segments)
          </div>
          {newBits.map((newBit, idx) => (
            <div className="bit-editor-24406e"
              key={idx}
            >
              <div className="bit-editor-c89cec">
                {newBit.title}
              </div>
              <div className="bit-editor-1f24ff">
                {newBit.textPosition.endChar - newBit.textPosition.startChar} chars
              </div>
              <div className="bit-editor-4a7aa7">
                {newBit.fullText.substring(0, 120)}{newBit.fullText.length > 120 ? "…" : ""}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Action buttons */}
      <div className="bit-editor-693434">
        {mode === "split" ? (
          <>
            <button className="bit-editor-f573ac"
              onClick={() => setMode("preview")}
              disabled={splitPoints.length === 0}
              style={{ background: splitPoints.length > 0 ? "#4ecdc4" : "#333", color: splitPoints.length > 0 ? "#000" : "#666", cursor: splitPoints.length > 0 ? "pointer" : "not-allowed" }}
            >
              Preview Split
            </button>
            <button className="bit-editor-82c0ba"
              onClick={onCancel}
            >
              Cancel
            </button>
          </>
        ) : (
          <>
            <button className="bit-editor-b7ca8c"
              onClick={() => {
                const bitsToCreate = newBits.map((b) => ({ ...b, id: undefined }));
                onSplitComplete(bitsToCreate);
              }}
            >
              Create {newBits.length} Segments
            </button>
            <button className="bit-editor-82c0ba"
              onClick={() => setMode("split")}
            >
              Back
            </button>
          </>
        )}
      </div>
    </div>
  );
}
