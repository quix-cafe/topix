import { useState } from "react";
import { findWordBoundary } from "../../llm/ollama";

export function useBoundaryAdjuster({ transcript, bit, onSave, onCancel }) {
  const transcriptText = transcript.text.replace(/\n/g, " ");
  const [startOffset, setStartOffset] = useState(0);
  const [endOffset, setEndOffset] = useState(0);
  const [snapToWords, setSnapToWords] = useState(true);

  const originalStart = bit.textPosition?.startChar || 0;
  const originalEnd = bit.textPosition?.endChar || 0;

  // Calculate adjusted positions
  let newStart = Math.max(0, originalStart + startOffset);
  let newEnd = Math.min(transcriptText.length, originalEnd + endOffset);

  // Validate that extracted text matches fullText
  const extractedText = transcriptText.substring(originalStart, originalEnd);
  const expectedText = (bit.fullText || "").trim().replace(/\s+/g, " ");
  const actualText = extractedText.trim().replace(/\s+/g, " ");
  const textsMatch = expectedText === actualText;

  // Snap to word boundaries if enabled
  if (snapToWords) {
    newStart = findWordBoundary(transcriptText, newStart, "start");
    newEnd = findWordBoundary(transcriptText, newEnd, "end");
  }

  // Extract context text (before, current, after)
  const contextBefore = Math.max(0, newStart - 60);
  const contextAfter = Math.min(transcriptText.length, newEnd + 60);

  const before = transcriptText.substring(contextBefore, newStart);
  const current = transcriptText.substring(newStart, newEnd);
  const after = transcriptText.substring(newEnd, contextAfter);

  const charCount = newEnd - newStart;
  const wordCount = current.match(/\b\w+\b/g)?.length || 0;

  const hasChanges = startOffset !== 0 || endOffset !== 0;

  return {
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
  };
}
