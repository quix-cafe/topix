import { useState, useRef, useCallback } from "react";

export function useBitEditor({ transcript, bit, onSplitComplete, onCancel }) {
  const [splitPoints, setSplitPoints] = useState([]);
  const [mode, setMode] = useState("split"); // "split" or "preview"
  const textRef = useRef(null);
  // Use the bit's own stored fullText as the source of truth
  const transcriptText = transcript.text.replace(/\n/g, " ");

  const start = bit.textPosition?.startChar || 0;
  const end = bit.textPosition?.endChar || 0;
  const bitText = bit.fullText || transcriptText.substring(start, end);

  // Handle clicks to add split points using Range API for accurate positioning
  const handleTextClick = useCallback((e) => {
    if (mode !== "split") return;

    // Use caretPositionFromPoint or caretRangeFromPoint for accurate char offset
    let charOffset;
    if (document.caretPositionFromPoint) {
      const pos = document.caretPositionFromPoint(e.clientX, e.clientY);
      if (!pos) return;
      charOffset = pos.offset;
      // Walk up to find which text segment we're in
      const node = pos.offsetNode;
      if (node && node.parentElement) {
        const segIdx = node.parentElement.dataset?.segIdx;
        if (segIdx != null) {
          // Calculate offset within the full bitText from segment index + local offset
          const segments = getSegments();
          let cumulative = 0;
          for (let i = 0; i < Number(segIdx); i++) {
            cumulative += segments[i].length;
          }
          charOffset = cumulative + pos.offset;
        }
      }
    } else if (document.caretRangeFromPoint) {
      const range = document.caretRangeFromPoint(e.clientX, e.clientY);
      if (!range) return;
      charOffset = range.startOffset;
      const node = range.startContainer;
      if (node && node.parentElement) {
        const segIdx = node.parentElement.dataset?.segIdx;
        if (segIdx != null) {
          const segments = getSegments();
          let cumulative = 0;
          for (let i = 0; i < Number(segIdx); i++) {
            cumulative += segments[i].length;
          }
          charOffset = cumulative + range.startOffset;
        }
      }
    } else {
      return; // Fallback: can't determine position
    }

    if (charOffset <= 0 || charOffset >= bitText.length) return;

    const globalCharPos = start + charOffset;

    // Snap to nearest word boundary (prefer splitting between words)
    const localPos = charOffset;
    let snapped = localPos;
    // Search within 5 chars for a word boundary
    for (let d = 0; d <= 5; d++) {
      if (localPos + d < bitText.length && /\s/.test(bitText[localPos + d]) && !/\s/.test(bitText[localPos + d - 1] || '')) {
        snapped = localPos + d;
        break;
      }
      if (localPos - d > 0 && /\s/.test(bitText[localPos - d]) && !/\s/.test(bitText[localPos - d + 1] || '')) {
        snapped = localPos - d + 1;
        break;
      }
    }
    const snappedGlobal = start + snapped;

    // Don't add duplicate or near-duplicate split points
    if (splitPoints.some((p) => Math.abs(p - snappedGlobal) < 5)) return;

    setSplitPoints([...splitPoints, snappedGlobal].sort((a, b) => a - b));
  }, [mode, splitPoints, start, bitText]);

  // Get text segments split by current split points (for rendering)
  const getSegments = useCallback(() => {
    const localPoints = splitPoints.map((p) => p - start).filter((p) => p > 0 && p < bitText.length);
    const allPoints = [0, ...localPoints, bitText.length];
    const segments = [];
    for (let i = 0; i < allPoints.length - 1; i++) {
      segments.push(bitText.substring(allPoints[i], allPoints[i + 1]));
    }
    return segments;
  }, [splitPoints, start, bitText]);

  // Generate new bits from split points
  const generateSplitBits = () => {
    if (splitPoints.length === 0) return [bit];

    // Convert global split points to local offsets within bitText
    const localPoints = splitPoints
      .map((p) => p - start)
      .filter((p) => p > 0 && p < bitText.length);
    const allLocalPoints = [0, ...localPoints, bitText.length];
    const newBits = [];

    for (let i = 0; i < allLocalPoints.length - 1; i++) {
      const localStart = allLocalPoints[i];
      const localEnd = allLocalPoints[i + 1];
      const segmentText = bitText.substring(localStart, localEnd).trim();

      if (segmentText.length > 0) {
        newBits.push({
          ...bit,
          id: undefined, // Will be assigned by parent
          title: `${bit.title} [${i + 1}/${allLocalPoints.length - 1}]`,
          summary: `Segment ${i + 1} of split bit`,
          fullText: segmentText,
          textPosition: {
            startChar: start + localStart,
            endChar: start + localEnd,
          },
          editHistory: [
            ...(bit.editHistory || []),
            {
              timestamp: Date.now(),
              action: "split",
              details: { originalBitId: bit.id, segmentNumber: i + 1 },
            },
          ],
        });
      }
    }

    return newBits;
  };

  const segments = getSegments();
  const newBits = mode === "preview" ? generateSplitBits() : [];

  return {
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
  };
}
