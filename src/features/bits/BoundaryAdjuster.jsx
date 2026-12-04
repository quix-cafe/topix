import { useBoundaryAdjuster } from "./useBoundaryAdjuster";
import "./BoundaryAdjuster.css";


/**
 * BoundaryAdjuster - Interactive UI for adjusting bit position boundaries
 * Shows before/current/after context with sliders for fine-tuning
 */
export function BoundaryAdjuster({ transcript, bit, onSave, onCancel }) {
  const {
    after,
    before,
    charCount,
    current,
    endOffset,
    hasChanges,
    newEnd,
    newStart,
    setEndOffset,
    setSnapToWords,
    setStartOffset,
    snapToWords,
    startOffset,
    textsMatch,
    wordCount,
  } = useBoundaryAdjuster({ transcript, bit, onSave, onCancel });

  return (
    <div className="boundary-adjuster-16e80f"
    >
      <div className="boundary-adjuster-045aac">
        <div className="boundary-adjuster-80e20a">
          <div className="boundary-adjuster-8e5f7f">
            Adjust Boundaries
          </div>
          {textsMatch ? (
            <span className="boundary-adjuster-0d2d9f">✓ Positions match</span>
          ) : (
            <span className="boundary-adjuster-78ad70">⚠ Position mismatch</span>
          )}
        </div>
        <div className="boundary-adjuster-a02ee9">
          Fine-tune the start and end positions of this bit using the sliders below
        </div>
      </div>

      {/* Visual preview */}
      <div className="boundary-adjuster-a390c4"
      >
        <span className="boundary-adjuster-f14e35">{before}</span>
        <span className="boundary-adjuster-010135"
        >
          {current || "(empty)"}
        </span>
        <span className="boundary-adjuster-f14e35">{after}</span>
      </div>

      {/* Stats */}
      <div className="boundary-adjuster-78b19c"
      >
        <div>
          <span className="boundary-adjuster-e5e678">Characters:</span>
          <span className="boundary-adjuster-50b74c">
            {charCount}
          </span>
        </div>
        <div>
          <span className="boundary-adjuster-e5e678">Words:</span>
          <span className="boundary-adjuster-50b74c">
            {wordCount}
          </span>
        </div>
        <div>
          <span className="boundary-adjuster-e5e678">Position:</span>
          <span className="boundary-adjuster-50b74c">
            {newStart} - {newEnd}
          </span>
        </div>
      </div>

      {/* Snap to words toggle */}
      <div className="boundary-adjuster-cdfcb6">
        <input className="boundary-adjuster-8410c9"
          type="checkbox"
          checked={snapToWords}
          onChange={(e) => setSnapToWords(e.target.checked)}
          id="snap-words"
        />
        <label className="boundary-adjuster-099e36" htmlFor="snap-words">
          Snap to word boundaries
        </label>
      </div>

      {/* Start boundary slider */}
      <div className="boundary-adjuster-045aac">
        <div className="boundary-adjuster-0c50af">
          <label className="boundary-adjuster-9fa594">
            Start Position
          </label>
          <span className="boundary-adjuster-295f51">
            {startOffset > 0 ? "+" : ""}{startOffset}
          </span>
        </div>
        <input className="boundary-adjuster-69d66e"
          type="range"
          min="-1000"
          max="1000"
          value={startOffset}
          onChange={(e) => setStartOffset(parseInt(e.target.value))}
        />
      </div>

      {/* End boundary slider */}
      <div className="boundary-adjuster-045aac">
        <div className="boundary-adjuster-0c50af">
          <label className="boundary-adjuster-9fa594">
            End Position
          </label>
          <span className="boundary-adjuster-295f51">
            {endOffset > 0 ? "+" : ""}{endOffset}
          </span>
        </div>
        <input className="boundary-adjuster-69d66e"
          type="range"
          min="-1000"
          max="1000"
          value={endOffset}
          onChange={(e) => setEndOffset(parseInt(e.target.value))}
        />
      </div>

      {/* Action buttons */}
      <div className="boundary-adjuster-693434">
        <button className="boundary-adjuster-f573ac"
          onClick={() => onSave({ startChar: newStart, endChar: newEnd })}
          disabled={!hasChanges}
          style={{ background: hasChanges ? "#ff6b6b" : "#333", color: hasChanges ? "#fff" : "#666", cursor: hasChanges ? "pointer" : "not-allowed" }}
        >
          Save Changes
        </button>
        <button className="boundary-adjuster-82c0ba"
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
