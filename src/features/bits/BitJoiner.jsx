import { useBitJoiner } from "./useBitJoiner";
import "./BitJoiner.css";


/**
 * BitJoiner - UI for merging multiple bits into one
 * Select bits from same transcript and merge them
 */
export function BitJoiner({ transcript, bits, onJoinComplete, onCancel }) {
  const {
    availableBits,
    isValidSelection,
    mergedBit,
    mergedSummary,
    mergedTitle,
    selectedBitIds,
    selectedBits,
    setMergedSummary,
    setMergedTitle,
    setSelectedBitIds,
  } = useBitJoiner({ transcript, bits, onJoinComplete, onCancel });

  return (
    <div className="bit-joiner-16e80f"
    >
      <div className="bit-joiner-045aac">
        <div className="bit-joiner-323e41">
          Join Bits
        </div>
        <div className="bit-joiner-a02ee9">
          Select 2 or more bits to join them into a single bit. Bits must be from the same transcript and reasonably close.
        </div>
      </div>

      {/* Bit selector */}
      <div className="bit-joiner-045aac">
        <div className="bit-joiner-3dc0a9">
          Available bits ({availableBits.length})
        </div>
        <div className="bit-joiner-a3a6a0">
          {availableBits.map((bit) => (
            <label className="bit-joiner-af5cfb"
              key={bit.id}
              style={{ borderRadius: "6px", border: selectedBitIds.includes(bit.id) ? "1px solid #51cf66" : "1px solid #1a1a2a" }}
            >
              <input className="bit-joiner-c7eba3"
                type="checkbox"
                checked={selectedBitIds.includes(bit.id)}
                onChange={(e) => {
                  if (e.target.checked) {
                    setSelectedBitIds([...selectedBitIds, bit.id]);
                  } else {
                    setSelectedBitIds(selectedBitIds.filter((id) => id !== bit.id));
                  }
                }}
              />
              <div className="bit-joiner-ee3d55">
                <div className="bit-joiner-f8e36f">
                  {bit.title}
                </div>
                <div className="bit-joiner-95942b">
                  {(bit.textPosition?.endChar || 0) - (bit.textPosition?.startChar || 0)} chars
                </div>
              </div>
            </label>
          ))}
        </div>
      </div>

      {/* Validation messages */}
      {selectedBits.length > 0 && !isValidSelection() && (
        <div className="bit-joiner-080598"
        >
          ⚠ Selected bits are too far apart or can't be joined. Choose bits that are close together.
        </div>
      )}

      {/* Merged bit preview */}
      {mergedBit && (
        <>
          <div className="bit-joiner-045aac">
            <label className="bit-joiner-2dbda0">
              Merged Bit Title (optional)
            </label>
            <input className="bit-joiner-7e2627"
              type="text"
              value={mergedTitle}
              onChange={(e) => setMergedTitle(e.target.value)}
              placeholder={mergedBit.title}
            />
          </div>

          <div className="bit-joiner-045aac">
            <label className="bit-joiner-2dbda0">
              Merged Bit Summary (optional)
            </label>
            <textarea className="bit-joiner-7138b8"
              value={mergedSummary}
              onChange={(e) => setMergedSummary(e.target.value)}
              placeholder={mergedBit.summary}
            />
          </div>

          <div className="bit-joiner-4d6522"
          >
            <div className="bit-joiner-80d925">Preview</div>
            <div className="bit-joiner-75a8ff">
              <div>Merging {selectedBits.length} bits</div>
              <div className="bit-joiner-fa0ffc">
                Combined: {(mergedBit.textPosition.endChar - mergedBit.textPosition.startChar).toLocaleString()} chars
              </div>
            </div>
          </div>
        </>
      )}

      {/* Action buttons */}
      <div className="bit-joiner-693434">
        <button className="bit-joiner-f573ac"
          onClick={() => {
            if (mergedBit) {
              onJoinComplete(selectedBits, mergedBit);
            }
          }}
          disabled={!mergedBit}
          style={{ background: mergedBit ? "#51cf66" : "#333", color: mergedBit ? "#000" : "#666", cursor: mergedBit ? "pointer" : "not-allowed" }}
        >
          ✓ Join {selectedBits.length} Bits
        </button>
        <button className="bit-joiner-82c0ba"
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

// Helper function to generate unique IDs (can be imported from ollama.js)
