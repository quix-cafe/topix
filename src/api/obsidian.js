/** Obsidian vault export: current vault state, dry-run preview, write, single-level undo. */
import { getJson, postJson } from "./http.js";

/** {jokes: [{path, content, mtimeMs}], manifest} */
export const getVaultState = () => getJson("/api/export/obsidian/state");
/** {total, created, modified, unchanged, folders} */
export const previewVaultExport = (files) => postJson("/api/export/obsidian/preview", { files });
/** {written, errors, files, hasBackup, renamed} */
export const writeVaultExport = (files) => postJson("/api/export/obsidian", { files });
/** {restored, removed, errors, backupTimestamp} */
export const undoVaultExport = () => postJson("/api/export/obsidian/undo");
