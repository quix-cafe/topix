/**
 * Minimal JSON-over-HTTP helpers shared by every api/* client.
 * All backend traffic goes through the Vite proxy (/api → FastAPI :8000).
 */

export class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

function withTimeout(signal, timeout) {
  if (!timeout) return signal;
  const t = AbortSignal.timeout(timeout);
  return signal ? AbortSignal.any([signal, t]) : t;
}

/** Raw fetch with optional JSON body + timeout. Throws ApiError on non-2xx. */
export async function request(method, url, { body, signal, timeout, headers } = {}) {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json", ...headers } : headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: withTimeout(signal, timeout),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    const detail = parsed?.detail ?? parsed?.error ?? parsed?.message ?? text ?? res.statusText;
    throw new ApiError(typeof detail === "string" ? detail : JSON.stringify(detail), res.status, parsed ?? text);
  }
  return res;
}

async function json(res) {
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

export const getJson = async (url, opts) => json(await request("GET", url, opts));
export const postJson = async (url, body = {}, opts) => json(await request("POST", url, { ...opts, body }));
export const deleteJson = async (url, opts) => json(await request("DELETE", url, opts));

/**
 * POST and consume a `text/event-stream` response, awaiting onEvent(parsedData)
 * for every `data:` line (errors thrown by onEvent are swallowed so one bad event
 * can't kill the stream). Resolves when the stream ends.
 */
export async function postEventStream(url, body, onEvent, { signal } = {}) {
  const res = await request("POST", url, { body, signal });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      try { await onEvent(JSON.parse(line.slice(6))); } catch { /* partial / non-JSON line, or handler error */ }
    }
  }
}
