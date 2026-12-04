import { useEffect, useState } from "react";

export function useTriageModal({
  open,
  onClose,
  possibleTouchstones = [],
  topics = [],
  onConfirm,
  onReject,
  onRename,
  onRemoveBit,
  onToggleCoreBit,
  onRetrainCalibrator,
}) {
  const [skipIds, setSkipIds] = useState(() => new Set());
  const [decisionsCount, setDecisionsCount] = useState(0);
  const [editName, setEditName] = useState("");
  const [editingName, setEditingName] = useState(false);
  const [expandedBits, setExpandedBits] = useState(() => new Set());

  useEffect(() => {
    if (open) {
      setSkipIds(new Set());
      setDecisionsCount(0);
      setEditingName(false);
      setExpandedBits(new Set());
    }
  }, [open]);

  const queue = possibleTouchstones.filter((ts) => !skipIds.has(ts.id));
  const current = queue[0] || null;

  useEffect(() => {
    setEditName(current?.name || "");
    setEditingName(false);
    setExpandedBits(new Set());
  }, [current?.id]);

  const handleClose = () => {
    if (decisionsCount > 0 && onRetrainCalibrator) {
      onRetrainCalibrator();
    }
    onClose();
  };

  const commitRename = () => {
    const trimmed = editName.trim();
    if (current && trimmed && trimmed !== current.name) {
      onRename?.(current.id, trimmed);
    }
    setEditingName(false);
  };

  const handleApprove = () => {
    if (!current) return;
    if (editingName) commitRename();
    onConfirm?.(current.id);
    setDecisionsCount((c) => c + 1);
  };

  const handleReject = () => {
    if (!current) return;
    onReject?.(current.id);
    setDecisionsCount((c) => c + 1);
  };

  const handleSkip = () => {
    if (!current) return;
    setSkipIds((prev) => new Set([...prev, current.id]));
  };

  const toggleExpand = (bitId) => {
    setExpandedBits((prev) => {
      const next = new Set(prev);
      if (next.has(bitId)) next.delete(bitId);
      else next.add(bitId);
      return next;
    });
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
      if (e.key === "Escape") {
        e.preventDefault();
        handleClose();
      } else if (e.key.toLowerCase() === "a") {
        e.preventDefault();
        handleApprove();
      } else if (e.key.toLowerCase() === "r") {
        e.preventDefault();
        handleReject();
      } else if (e.key.toLowerCase() === "s" || e.key === "ArrowRight") {
        e.preventDefault();
        handleSkip();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return {
    commitRename,
    current,
    decisionsCount,
    editName,
    editingName,
    expandedBits,
    handleApprove,
    handleClose,
    handleReject,
    handleSkip,
    queue,
    setDecisionsCount,
    setEditName,
    setEditingName,
    toggleExpand,
  };
}
