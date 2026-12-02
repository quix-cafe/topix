/** Typed API client for Topix v2 FastAPI backend */

export interface HealthResponse {
  status: string;
  version: string;
  db_path: string;
  config: {
    llm_model: string;
    embed_model: string;
    leiden_resolution: number;
  };
  ollama: {
    healthy: boolean;
    models: string[];
    error?: string;
  };
  stats: {
    transcripts: number;
    bits: number;
    embedded_bits: number;
    matches: number;
    touchstones_confirmed: number;
    touchstones_possible: number;
    touchstones_rejected: number;
    touchstone_centroids: number;
    notes: number;
    sets: number;
  };
}

export interface JobRecord {
  id: string;
  type: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  progress_current: number;
  progress_total: number;
  message: string;
  result?: Record<string, unknown> | null;
  error?: string | null;
  created_at?: number;
  updated_at?: number;
}

export interface TouchstoneSummary {
  id: string;
  name: string;
  keyword: string | null;
  summary: string;
  category: "confirmed" | "possible" | "rejected";
  ideal_text: string | null;
  tags: string[];
  theme_tags: string[];
  member_count: number;
  source_count: number;
  timestamp: number;
}

export interface TouchstoneMember {
  touchstone_id: string;
  bit_id: string;
  is_core: number;
  instance_number: number;
  confidence: number;
  match_percentage: number;
  relationship: string;
  communion_status: string | null;
  title: string;
  summary: string;
  full_text: string;
  source_file: string;
  transcript_id: string | null;
}

export interface TouchstoneDetailResponse {
  touchstone: {
    id: string;
    name: string;
    keyword: string | null;
    summary: string;
    category: "confirmed" | "possible" | "rejected";
    ideal_text: string | null;
    ideal_text_notes: string | null;
    tags: string[];
    theme_tags: string[];
    user_reasons: string[];
    match_info: Record<string, unknown>;
  };
  members: TouchstoneMember[];
  removed_bits: { bit_id: string; title: string; source_file: string; created_at: number }[];
}

export interface LeidenDetectResponse {
  resolution: number;
  min_edge_score: number;
  confirmed_additions: {
    bit_id: string;
    bit_title: string;
    source_file: string;
    touchstone_id: string;
    touchstone_name: string;
    supporting_edges: number;
    best_score: number;
    avg_score: number;
  }[];
  possible_clusters: {
    suggested_name: string;
    bit_ids: string[];
    size: number;
    source_count: number;
    avg_confidence: number;
    bits: { id: string; title: string; source_file: string }[];
  }[];
  persisted_possible?: number;
}

export interface BitRecord {
  id: string;
  transcript_id: string | null;
  source_file: string;
  title: string;
  summary: string;
  full_text: string;
  start_char: number;
  end_char: number;
  tags: string[];
  keywords: string[];
  parsed_with_model: string | null;
  timestamp: number;
}

export interface BitCandidatesResponse {
  bit_id: string;
  title: string;
  nearest_touchstones: {
    touchstone_id: string;
    name: string;
    keyword: string | null;
    ideal_text: string | null;
    cosine_score: number;
    member_count: number;
  }[];
  hybrid_bit_candidates: {
    bit_id: string;
    title: string;
    source_file: string;
    full_text: string;
    dense_score: number;
    bm25_score: number;
    hybrid_score: number;
    rrf_score: number;
  }[];
}

export interface TranscriptSummary {
  id: string;
  name: string;
  char_count: number;
  bit_count: number;
  rating: string | null;
  duration_sec: number | null;
  timestamp: number;
}

export interface NoteRecord {
  id: string;
  title: string;
  text: string;
  source: string | null;
  date: string | null;
  tags: string[];
  timestamp: number;
}

export interface UtteranceRecord {
  idx: number;
  text: string;
  start_char: number;
  end_char: number;
  start_ms: number | null;
  end_ms: number | null;
}

export interface AudioFileRecord {
  name: string;
  rating: number;
  size_bytes: number;
  mtime: number;
  transcript_id: string | null;
  transcript_name: string | null;
  bit_count: number;
}

export interface AnalyticsResponse {
  total_bits: number;
  assigned_bits: number;
  unassigned_bits: number;
  assigned_pct: number;
  total_transcripts: number;
  parsed_transcripts: number;
  top_touchstones: {
    id: string;
    name: string;
    keyword: string | null;
    member_count: number;
    show_count: number;
  }[];
  top_themes: { tag: string; count: number }[];
  match_breakdown: { relationship: string; count: number; avg_pct: number }[];
}

export interface RuntimeSettingsResponse {
  settings: {
    llm_model: string;
    embed_model: string;
    leiden_resolution: number;
    hybrid_dense_weight: number;
    hybrid_bm25_weight: number;
  };
  universal_corrections: { id: number; from_text: string; to_text: string }[];
}

export interface SetRecord {
  id: string;
  name: string;
  items: {
    id: string;
    type: string;
    title?: string;
    text?: string;
    touchstoneId?: string | null;
    children?: { id: string; type: string; text?: string; touchstoneId?: string | null }[];
  }[];
  created_at: number;
  updated_at: number;
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
    ...init,
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${res.status} ${res.statusText}: ${body}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  health: () => req<HealthResponse>("/api/health"),
  listJobs: () => req<{ jobs: JobRecord[] }>("/api/jobs"),
  cancelJob: (id: string) => req(`/api/jobs/${id}/cancel`, { method: "POST" }),
  syncEmbeddings: () =>
    req<JobRecord>("/api/embeddings/sync", {
      method: "POST",
      body: JSON.stringify({ rebuild_centroids: true }),
    }),

  listTouchstones: (category?: string) =>
    req<{ count: number; touchstones: TouchstoneSummary[] }>(
      `/api/touchstones${category ? `?category=${encodeURIComponent(category)}` : ""}`
    ),
  getTouchstone: (id: string) => req<TouchstoneDetailResponse>(`/api/touchstones/${id}`),
  confirmTouchstone: (id: string) => req(`/api/touchstones/${id}/confirm`, { method: "POST" }),
  rejectTouchstone: (id: string) => req(`/api/touchstones/${id}/reject`, { method: "POST" }),
  updateTouchstone: (
    id: string,
    patch: {
      name?: string;
      keyword?: string;
      ideal_text?: string;
      theme_tags?: string[];
      user_reasons?: string[];
    }
  ) =>
    req(`/api/touchstones/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  mergeTouchstones: (target_id: string, source_id: string) =>
    req("/api/touchstones/merge", {
      method: "POST",
      body: JSON.stringify({ target_id, source_id }),
    }),
  addBitToTouchstone: (tsId: string, bitId: string) =>
    req(`/api/touchstones/${tsId}/bits/${bitId}`, { method: "POST" }),
  removeBitFromTouchstone: (tsId: string, bitId: string) =>
    req(`/api/touchstones/${tsId}/bits/${bitId}`, { method: "DELETE" }),
  synthesizeTouchstone: (tsId: string) =>
    req<{ touchstone_id: string; ideal_text: string; notes: string }>(
      `/api/touchstones/${tsId}/synthesize`,
      { method: "POST" }
    ),
  detectLeiden: (opts: { resolution: number; min_edge_score: number; persist_possible: boolean }) =>
    req<LeidenDetectResponse>("/api/touchstones/detect", {
      method: "POST",
      body: JSON.stringify(opts),
    }),

  listBits: (params: { limit?: number; offset?: number; unassigned_only?: boolean }) => {
    const qs = new URLSearchParams();
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.offset) qs.set("offset", String(params.offset));
    if (params.unassigned_only) qs.set("unassigned_only", "true");
    return req<{ total: number; bits: BitRecord[] }>(`/api/bits?${qs.toString()}`);
  },
  searchBits: (q: string) =>
    req<{
      query: string;
      count: number;
      results: { id: string; title: string; summary: string; source_file: string; full_text: string; score: number }[];
    }>(`/api/bits/search?q=${encodeURIComponent(q)}&limit=40`),
  getBitCandidates: (bitId: string) => req<BitCandidatesResponse>(`/api/bits/${bitId}/candidates`),
  verifyBitTouchstones: (bitId: string) =>
    req<{
      bit_id: string;
      suggestions: {
        touchstone_id: string;
        touchstone_name: string;
        cosine_score: number;
        match_percentage: number;
        relationship: string;
        reason: string;
      }[];
    }>(`/api/bits/${bitId}/match-touchstones`, { method: "POST" }),

  startHunt: (opts: {
    transcript_id?: string;
    bit_ids?: string[];
    unassigned_only?: boolean;
    top_k_candidates?: number;
    verify_borderline?: boolean;
  }) =>
    req<JobRecord>("/api/hunt", {
      method: "POST",
      body: JSON.stringify(opts),
    }),

  listTranscripts: () => req<{ total: number; transcripts: TranscriptSummary[] }>("/api/transcripts?limit=300"),
  getTranscript: (id: string) =>
    req<{
      transcript: { id: string; name: string; text: string; duration_sec?: number | null };
      utterances: UtteranceRecord[];
      bits: BitRecord[];
    }>(`/api/transcripts/${id}`),
  createTranscript: (name: string, text: string) =>
    req<{ id: string; name: string; char_count: number; timestamp: number }>("/api/transcripts", {
      method: "POST",
      body: JSON.stringify({ name, text }),
    }),
  parseTranscript: (id: string, granularity: "fine" | "standard" | "broad" = "standard") =>
    req<JobRecord>(`/api/transcripts/${id}/parse`, {
      method: "POST",
      body: JSON.stringify({ granularity, replace_existing: true, embed_after: true }),
    }),

  updateBit: (bitId: string, patch: { title?: string; summary?: string }) =>
    req(`/api/bits/${bitId}`, { method: "PATCH", body: JSON.stringify(patch) }),
  joinBits: (first_bit_id: string, second_bit_id: string) =>
    req("/api/bits/join", {
      method: "POST",
      body: JSON.stringify({ first_bit_id, second_bit_id }),
    }),
  splitBit: (bitId: string, split_offset: number, second_title?: string) =>
    req(`/api/bits/${bitId}/split`, {
      method: "POST",
      body: JSON.stringify({ split_offset, second_title }),
    }),
  deleteBit: (bitId: string) => req(`/api/bits/${bitId}`, { method: "DELETE" }),

  listAudio: () =>
    req<{ audio_dir: string; exists: boolean; count: number; files: AudioFileRecord[] }>("/api/audio"),
  rateAudio: (filename: string, rating: number) =>
    req<{ old_name: string; new_name: string; rating: number }>(
      `/api/audio/${encodeURIComponent(filename)}/rate`,
      { method: "POST", body: JSON.stringify({ rating }) }
    ),
  transcribeAudio: (filename: string, model_size = "large-v3-turbo") =>
    req<JobRecord>(`/api/audio/${encodeURIComponent(filename)}/transcribe`, {
      method: "POST",
      body: JSON.stringify({ model_size }),
    }),

  listNotes: (q?: string) =>
    req<{ total: number; sources: string[]; notes: NoteRecord[] }>(
      `/api/notes?limit=100${q ? `&q=${encodeURIComponent(q)}` : ""}`
    ),
  listSets: () => req<{ sets: SetRecord[] }>("/api/sets"),
  saveSet: (payload: { id?: string; name: string; items: SetRecord["items"] }) =>
    req<{ id: string; name: string; updated_at: number }>("/api/sets", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteSet: (id: string) => req(`/api/sets/${id}`, { method: "DELETE" }),

  getAnalytics: () => req<AnalyticsResponse>("/api/analytics"),
  getSettings: () => req<RuntimeSettingsResponse>("/api/settings"),
  patchSettings: (patch: Partial<RuntimeSettingsResponse["settings"]>) =>
    req<{ settings: RuntimeSettingsResponse["settings"] }>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  addCorrection: (from_text: string, to_text: string) =>
    req("/api/corrections", {
      method: "POST",
      body: JSON.stringify({ from_text, to_text }),
    }),
  deleteCorrection: (id: number) => req(`/api/corrections/${id}`, { method: "DELETE" }),
};
