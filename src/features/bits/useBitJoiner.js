import { useState } from "react";
import { uid } from "../../llm/ollama";

export function useBitJoiner({ transcript, bits, onJoinComplete, onCancel }) {
  const [selectedBitIds, setSelectedBitIds] = useState([]);
  const [mergedTitle, setMergedTitle] = useState("");
  const [mergedSummary, setMergedSummary] = useState("");

  const transcriptText = transcript.text;

  // Filter bits from this transcript
  const availableBits = bits.filter((b) => b.transcriptId === transcript.id || b.sourceFile === transcript.name);

  // Get selected bits
  const selectedBits = availableBits.filter((b) => selectedBitIds.includes(b.id));

  // Check if selection is valid for joining
  const isValidSelection = () => {
    if (selectedBits.length < 2) return false;

    // Check if bits are contiguous or close together
    const sorted = [...selectedBits].sort((a, b) => (a.textPosition?.startChar || 0) - (b.textPosition?.startChar || 0));

    for (let i = 0; i < sorted.length - 1; i++) {
      const current = sorted[i];
      const next = sorted[i + 1];
      const gap = (next.textPosition?.startChar || 0) - (current.textPosition?.endChar || 0);

      // Allow small gaps (whitespace)
      if (gap > 200) {
        return false;
      }
    }

    return true;
  };

  // Calculate merged position
  const getMergedPosition = () => {
    if (selectedBits.length === 0) return null;

    const sorted = [...selectedBits].sort((a, b) => (a.textPosition?.startChar || 0) - (b.textPosition?.startChar || 0));
    const firstBit = sorted[0];
    const lastBit = sorted[sorted.length - 1];

    return {
      startChar: firstBit.textPosition?.startChar || 0,
      endChar: lastBit.textPosition?.endChar || 0,
    };
  };

  // Generate merged bit
  const generateMergedBit = () => {
    const pos = getMergedPosition();
    if (!pos) return null;

    const mergedText = transcriptText.substring(pos.startChar, pos.endChar);
    const allTags = [...new Set(selectedBits.flatMap((b) => b.tags || []))];
    const allKeywords = [...new Set(selectedBits.flatMap((b) => b.keywords || []))];

    return {
      id: uid(),
      title: mergedTitle || `${selectedBits[0].title} + ${selectedBits.length - 1} more`,
      summary: mergedSummary || selectedBits.map((b) => b.summary).join(" "),
      fullText: mergedText,
      tags: allTags,
      keywords: allKeywords,
      textPosition: pos,
      sourceFile: transcript.name,
      transcriptId: transcript.id,
      editHistory: [
        {
          timestamp: Date.now(),
          action: "join",
          details: {
            joinedBitIds: selectedBits.map((b) => b.id),
            mergedFrom: selectedBits.length,
          },
        },
      ],
    };
  };

  const mergedBit = isValidSelection() ? generateMergedBit() : null;

  return {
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
  };
}
