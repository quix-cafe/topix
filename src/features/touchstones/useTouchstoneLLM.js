import { useState } from "react";
import { discardAutofixCheckpoint, externalTouchstoneTask, getExternalPrompt, postExternalReply, watchJob } from "../../api/jobs";
import { parseGeminiVariant, GEMINI_VARIANTS, DEFAULT_GEMINI_VARIANT } from "../../llm/geminiModels";

/**
 * External-LLM work on one touchstone. The server builds the prompts, calls the passthru (as a
 * job, so it survives closing the tab), parses the reply and applies it as ground truth; the
 * result is a report of what happened. With the "copy & paste" provider the prompt goes to the
 * clipboard and the pasted reply goes through the same parser.
 *
 * Tasks: autofix · verify ("why matched") · commune · synthesize
 */
export const EXTERNAL_PROVIDERS = [
  ...GEMINI_VARIANTS.map((v) => ({ id: `gemini-${v.id}`, label: `Gemini ${v.label}` })),
  { id: "claude", label: "Claude (web)" },
  { id: "ollama-high", label: "Ollama high-end" },
  { id: "manual", label: "Copy & paste…" },
];
export const TASK_LABELS = { autofix: "Autofix", verify: "Why Matched", commune: "Commune", synthesize: "Synthesize" };
const PROVIDER_KEY = "topix.externalProvider";

function loadProvider() {
  try {
    const v = localStorage.getItem(PROVIDER_KEY);
    if (v && EXTERNAL_PROVIDERS.some((p) => p.id === v)) return v;
  } catch { /* private mode */ }
  return `gemini-${DEFAULT_GEMINI_VARIANT}`;
}

// A report whose touchstone was merged away follows it to the survivor (the detail remounts there)
const carriedReports = new Map();

export function useTouchstoneLLM({ touchstone, onNavigate }) {
  const [provider, setProviderRaw] = useState(loadProvider);
  const [running, setRunning] = useState(null); // {task, message, startedAt}
  const [report, setReportRaw] = useState(() => {
    const r = carriedReports.get(touchstone.id);
    carriedReports.delete(touchstone.id);
    return r || null;
  }); // job result / pasted-reply result, or {task, error}
  /** Show a report; if Autofix merged this touchstone into another, go there and show it there. */
  const setReport = (r) => {
    if (r?.mergedInto?.id && r.mergedInto.id !== touchstone.id && onNavigate) {
      carriedReports.set(r.mergedInto.id, r);
      onNavigate(r.mergedInto.id);
      return;
    }
    setReportRaw(r);
  };
  const [paste, setPaste] = useState(null); // {task, layout, text, copied, prompt}

  const setProvider = (id) => {
    setProviderRaw(id);
    try { localStorage.setItem(PROVIDER_KEY, id); } catch { /* ignore */ }
  };

  /** Continue an interrupted Autofix from its checkpoint, with the model it was using. */
  const resumeAutofix = async () => {
    const cp = touchstone.autofixResume;
    if (!cp) return;
    setReport(null);
    setRunning({ task: "autofix", message: `Resuming at ${cp.step}…`, startedAt: Date.now() });
    try {
      const job = await externalTouchstoneTask(touchstone.id, "autofix", {
        provider: cp.provider, gemini_model: cp.gemini_model, thinking_level: cp.thinking_level, resume: true });
      const final = await watchJob(job, (e) => {
        if (e.status === "running" && e.message) setRunning((r) => r && { ...r, message: e.message });
      });
      if (final.status === "completed") setReport({ ...final.result, task: "autofix" });
      else setReport({ task: "autofix", error: final.error || final.status });
    } catch (e) {
      setReport({ task: "autofix", error: e.message });
    } finally {
      setRunning(null);
    }
  };
  const discardAutofix = () => discardAutofixCheckpoint(touchstone.id).catch(() => {});

  const runExternal = async (task) => {
    setReport(null);
    if (provider === "manual") {
      try {
        const p = await getExternalPrompt(touchstone.id, task);
        let copied = false;
        try { await navigator.clipboard.writeText(p.text); copied = true; } catch { /* no clipboard */ }
        setPaste({ task, layout: p.layout, text: "", copied, prompt: p.text, stepName: p.stepName, steps: [] });
      } catch (e) {
        setReport({ task, error: e.message });
      }
      return;
    }
    const geminiMatch = provider.match(/^gemini-(.+)$/);
    const { geminiModel, thinkingLevel } = geminiMatch ? parseGeminiVariant(geminiMatch[1]) : {};
    const body = { provider: geminiMatch ? "gemini" : provider, gemini_model: geminiModel, thinking_level: thinkingLevel };
    setRunning({ task, message: `Sending to ${EXTERNAL_PROVIDERS.find((p) => p.id === provider)?.label}…`, startedAt: Date.now() });
    try {
      const job = await externalTouchstoneTask(touchstone.id, task, body);
      const final = await watchJob(job, (e) => {
        if (e.status === "running" && e.message) setRunning((r) => r && { ...r, message: e.message });
      });
      if (final.status === "completed") setReport({ ...final.result, task });
      else setReport({ task, error: final.error || final.status });
    } catch (e) {
      setReport({ task, error: e.message });
    } finally {
      setRunning(null);
    }
  };

  const submitPaste = async () => {
    if (!paste?.text.trim()) return;
    try {
      const res = await postExternalReply(touchstone.id, paste.task, { text: paste.text, layout: paste.layout });
      if (res.partial) {
        // Autofix by copy & paste is a conversation: the reply was applied, here's the next step
        let copied = false;
        try { await navigator.clipboard.writeText(res.text); copied = true; } catch { /* needs a click */ }
        setPaste({ task: paste.task, layout: res.layout, text: "", copied, prompt: res.text, stepName: res.stepName,
                   steps: res.steps || [], status: res.status });
        return;
      }
      setReport({ ...res, task: paste.task });
      setPaste(null);
    } catch (e) {
      setReport({ task: paste.task, error: e.message });
    }
  };

  return { provider, setProvider, running, report, setReport, paste, setPaste, runExternal, submitPaste, resumeAutofix, discardAutofix };
}
