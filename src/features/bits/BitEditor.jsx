import { useBitEditor } from "./useBitEditor";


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
    <div
      style={{
        background: "#12121f",
        border: "1px solid #1e1e30",
        borderRadius: "10px",
        padding: "16px",
        marginTop: "12px",
      }}
    >
      <div style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: "#ffa94d", textTransform: "uppercase", letterSpacing: 1, marginBottom: 8 }}>
          Split Bit
        </div>
        <div style={{ fontSize: 11, color: "#888" }}>
          {mode === "split"
            ? "Click on the text to mark split points. Splits snap to word boundaries."
            : `${splitPoints.length} split point(s). ${newBits.length} segment(s) will be created.`}
        </div>
      </div>

      {/* Text preview with split points shown inline */}
      <div
        ref={textRef}
        style={{
          background: "#0a0a14",
          border: "1px solid #1a1a2a",
          borderRadius: "8px",
          padding: "12px",
          marginBottom: "16px",
          fontFamily: "'JetBrains Mono', monospace",
          fontSize: "12px",
          lineHeight: "1.6",
          color: "#bbb",
          cursor: mode === "split" ? "text" : "default",
          userSelect: "none",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
        }}
        onClick={handleTextClick}
      >
        {segments.map((seg, idx) => (
          <span key={idx}>
            {idx > 0 && (
              <span style={{
                display: "inline-block",
                width: 0,
                borderLeft: "2px solid #ff6b6b",
                height: "1.2em",
                verticalAlign: "text-bottom",
                margin: "0 1px",
                boxShadow: "0 0 4px #ff6b6b88",
              }} />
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
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: "#888", marginBottom: 8 }}>
            Split points ({splitPoints.length})
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {splitPoints.map((point, idx) => {
              const localOffset = point - start;
              // Show a snippet around the split point
              const before = bitText.substring(Math.max(0, localOffset - 12), localOffset);
              const after = bitText.substring(localOffset, Math.min(bitText.length, localOffset + 12));
              return (
                <div
                  key={idx}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "4px 8px",
                    background: "#1a1a2a",
                    borderRadius: "6px",
                    border: "1px solid #ff6b6b44",
                    fontSize: "11px",
                  }}
                >
                  <span style={{ color: "#888", fontFamily: "'JetBrains Mono', monospace", fontSize: 10 }}>
                    …{before}<span style={{ color: "#ff6b6b", fontWeight: 700 }}>|</span>{after}…
                  </span>
                  <button
                    onClick={(e) => { e.stopPropagation(); setSplitPoints(splitPoints.filter((_, i) => i !== idx)); }}
                    style={{
                      background: "none",
                      border: "none",
                      color: "#666",
                      cursor: "pointer",
                      fontSize: "14px",
                      padding: 0,
                    }}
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
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: "#888", marginBottom: 8 }}>
            Preview ({newBits.length} segments)
          </div>
          {newBits.map((newBit, idx) => (
            <div
              key={idx}
              style={{
                padding: "8px",
                background: "#1a1a2a",
                borderRadius: "6px",
                marginBottom: 6,
                borderLeft: "3px solid #4ecdc4",
                fontSize: "11px",
              }}
            >
              <div style={{ fontWeight: 600, color: "#4ecdc4", marginBottom: 2 }}>
                {newBit.title}
              </div>
              <div style={{ color: "#999", fontSize: "10px", marginBottom: 2 }}>
                {newBit.textPosition.endChar - newBit.textPosition.startChar} chars
              </div>
              <div style={{ color: "#666", fontFamily: "'JetBrains Mono', monospace", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                {newBit.fullText.substring(0, 120)}{newBit.fullText.length > 120 ? "…" : ""}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Action buttons */}
      <div style={{ display: "flex", gap: 8 }}>
        {mode === "split" ? (
          <>
            <button
              onClick={() => setMode("preview")}
              disabled={splitPoints.length === 0}
              style={{
                flex: 1,
                padding: "10px 16px",
                background: splitPoints.length > 0 ? "#4ecdc4" : "#333",
                color: splitPoints.length > 0 ? "#000" : "#666",
                border: "none",
                borderRadius: "8px",
                fontWeight: 600,
                fontSize: "12px",
                cursor: splitPoints.length > 0 ? "pointer" : "not-allowed",
                transition: "all 0.2s",
              }}
            >
              Preview Split
            </button>
            <button
              onClick={onCancel}
              style={{
                flex: 1,
                padding: "10px 16px",
                background: "#1e1e30",
                color: "#ccc",
                border: "1px solid #252538",
                borderRadius: "8px",
                fontWeight: 600,
                fontSize: "12px",
                cursor: "pointer",
                transition: "all 0.2s",
              }}
            >
              Cancel
            </button>
          </>
        ) : (
          <>
            <button
              onClick={() => {
                const bitsToCreate = newBits.map((b) => ({ ...b, id: undefined }));
                onSplitComplete(bitsToCreate);
              }}
              style={{
                flex: 1,
                padding: "10px 16px",
                background: "#51cf66",
                color: "#000",
                border: "none",
                borderRadius: "8px",
                fontWeight: 600,
                fontSize: "12px",
                cursor: "pointer",
                transition: "all 0.2s",
              }}
            >
              Create {newBits.length} Segments
            </button>
            <button
              onClick={() => setMode("split")}
              style={{
                flex: 1,
                padding: "10px 16px",
                background: "#1e1e30",
                color: "#ccc",
                border: "1px solid #252538",
                borderRadius: "8px",
                fontWeight: 600,
                fontSize: "12px",
                cursor: "pointer",
                transition: "all 0.2s",
              }}
            >
              Back
            </button>
          </>
        )}
      </div>
    </div>
  );
}
