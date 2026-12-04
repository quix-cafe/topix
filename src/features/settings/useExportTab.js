import { useState } from "react";

export function useExportTab({
  topics,
  exportVault,
  exportMarkdownZip,
  exportSingleMd,
  previewVaultSync,
  syncToVault,
  undoVaultSync,
}) {
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState(null);
  const [undoing, setUndoing] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState(null);

  const handlePreview = async () => {
    setPreviewing(true);
    setPreview(null);
    try {
      const data = await previewVaultSync();
      setPreview({ ok: true, ...data });
    } catch (e) {
      setPreview({ ok: false, error: e.message });
    } finally {
      setPreviewing(false);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    setSyncResult(null);
    setPreview(null);
    try {
      const data = await syncToVault();
      setSyncResult({ ok: true, written: data.written, errors: data.errors || [], hasBackup: data.hasBackup, pulled: data.pulled || 0, conflicts: data.conflicts || 0 });
    } catch (e) {
      setSyncResult({ ok: false, error: e.message });
    } finally {
      setSyncing(false);
    }
  };

  const handleUndo = async () => {
    setUndoing(true);
    try {
      const data = await undoVaultSync();
      setSyncResult({ ok: true, undone: true, restored: data.restored, removed: data.removed });
    } catch (e) {
      setSyncResult({ ok: false, error: e.message });
    } finally {
      setUndoing(false);
    }
  };

  return {
    handlePreview,
    handleSync,
    handleUndo,
    preview,
    previewing,
    syncResult,
    syncing,
    undoing,
  };
}
