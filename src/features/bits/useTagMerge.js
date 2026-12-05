import { useCallback } from "react";
import { applyTagMerges, proposeTagMerges, watchJob } from "../../api/jobs";

/**
 * Tag merge runs on the server (backend/app/services/tags.py): a job proposes merges
 * (lexical pre-pass → LLM master list → embedding assignment), the user reviews the preview,
 * and confirming applies them to every bit server-side (results arrive through live sync).
 */
export function useTagMerge(ctx) {
  const { dispatch, stateRef } = ctx;
  const set = (field, value) => dispatch({ type: 'SET', field, value });

  const onMergeTags = useCallback(async () => {
    const s = stateRef.current;
    if (s.processing) return;
    set('processing', true);
    try {
      const job = await proposeTagMerges({ model: s.selectedModel, embed_model: s.embeddingModel });
      const final = await watchJob(job, (e) => {
        if (e.status === 'running' && e.message) set('status', e.message);
      });
      if (final.status !== 'completed') throw new Error(final.error || final.status);
      const { proposals = [], unchanged = 0, masterCount = 0, status } = final.result || {};
      if (proposals.length) set('tagMergePreview', { proposals, unchanged, masterCount });
      set('status', status || 'Tag merge finished.');
    } catch (err) {
      set('status', `Tag merge failed: ${err.message}`);
    } finally {
      set('processing', false);
    }
  }, []);

  const onConfirmMergePreview = useCallback(async () => {
    const preview = stateRef.current.tagMergePreview;
    if (!preview?.proposals?.length) return;
    set('processing', true);
    set('status', 'Applying tag merges...');
    try {
      const res = await applyTagMerges(Object.fromEntries(preview.proposals.map((p) => [p.from, p.to])));
      set('tagMergeResult', res.descriptions || []);
      set('tagMergePreview', null);
      set('status', res.status);
    } catch (err) {
      set('status', `Applying tag merges failed: ${err.message}`);
    } finally {
      set('processing', false);
    }
  }, []);

  const onCancelMergePreview = useCallback(() => {
    set('tagMergePreview', null);
    set('status', 'Tag merge canceled.');
  }, []);

  return { onMergeTags, onConfirmMergePreview, onCancelMergePreview };
}
