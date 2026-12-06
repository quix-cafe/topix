-- Topix v2 SQLite Schema (FTS5 + sqlite-vec)
-- Vector virtual tables (bits_vec, touchstones_vec) are created in connection.py
-- after loading the sqlite-vec extension.

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

-- ─── Transcripts ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS transcripts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    text TEXT NOT NULL,
    play_hash TEXT,
    audio_path TEXT,
    rating TEXT,
    duration_sec REAL,
    timestamp INTEGER NOT NULL,
    extra_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_transcripts_name ON transcripts(name);
CREATE INDEX IF NOT EXISTS idx_transcripts_timestamp ON transcripts(timestamp);

-- ─── Utterances (sentence / ASR timestamp units for single-pass parsing) ─────
CREATE TABLE IF NOT EXISTS utterances (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    transcript_id TEXT NOT NULL REFERENCES transcripts(id) ON DELETE CASCADE,
    idx INTEGER NOT NULL,
    text TEXT NOT NULL,
    start_char INTEGER NOT NULL,
    end_char INTEGER NOT NULL,
    start_ms INTEGER,
    end_ms INTEGER,
    UNIQUE(transcript_id, idx)
);
CREATE INDEX IF NOT EXISTS idx_utterances_transcript ON utterances(transcript_id, idx);

-- ─── Bits (extracted comedic units or note-derived bits) ─────────────────────
CREATE TABLE IF NOT EXISTS bits (
    id TEXT PRIMARY KEY,
    transcript_id TEXT REFERENCES transcripts(id) ON DELETE SET NULL,
    source_file TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    full_text TEXT NOT NULL DEFAULT '',
    start_char INTEGER NOT NULL DEFAULT 0,
    end_char INTEGER NOT NULL DEFAULT 0,
    start_utterance_idx INTEGER,
    end_utterance_idx INTEGER,
    tags_json TEXT NOT NULL DEFAULT '[]',
    keywords_json TEXT NOT NULL DEFAULT '[]',
    edit_history_json TEXT NOT NULL DEFAULT '[]',
    parsed_with_model TEXT,
    note_id TEXT,
    timestamp INTEGER NOT NULL,
    extra_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_bits_transcript ON bits(transcript_id);
CREATE INDEX IF NOT EXISTS idx_bits_source_file ON bits(source_file);
CREATE INDEX IF NOT EXISTS idx_bits_timestamp ON bits(timestamp);

-- Full-text BM25 index over bits (title + full_text)
CREATE VIRTUAL TABLE IF NOT EXISTS bits_fts USING fts5(
    bit_id UNINDEXED,
    title,
    full_text,
    tokenize='porter unicode61'
);

-- Tracks which embedding model & text hash produced each bit's vector
CREATE TABLE IF NOT EXISTS bit_embedding_meta (
    bit_id TEXT PRIMARY KEY REFERENCES bits(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    text_hash TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

-- ─── Matches (pairwise joke relationships) ───────────────────────────────────
CREATE TABLE IF NOT EXISTS matches (
    id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL REFERENCES bits(id) ON DELETE CASCADE,
    target_id TEXT NOT NULL REFERENCES bits(id) ON DELETE CASCADE,
    pair_key TEXT NOT NULL,  -- canonical sorted "minId:maxId"
    confidence REAL NOT NULL DEFAULT 0.0,
    match_percentage INTEGER NOT NULL DEFAULT 0,
    relationship TEXT NOT NULL DEFAULT 'none',
    reason TEXT NOT NULL DEFAULT '',
    shared_premise TEXT,
    shared_punchline TEXT,
    dense_score REAL,
    bm25_score REAL,
    hybrid_score REAL,
    model TEXT,
    timestamp INTEGER NOT NULL,
    extra_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_matches_source ON matches(source_id);
CREATE INDEX IF NOT EXISTS idx_matches_target ON matches(target_id);
CREATE INDEX IF NOT EXISTS idx_matches_pair_key ON matches(pair_key);
CREATE INDEX IF NOT EXISTS idx_matches_rel_pct ON matches(relationship, match_percentage);

-- ─── Touchstones (recurring jokes) ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS touchstones (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    keyword TEXT,
    summary TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'possible',  -- confirmed | possible | rejected
    ideal_text TEXT,
    ideal_text_notes TEXT,
    manual_ideal_text INTEGER NOT NULL DEFAULT 0,
    manual_name INTEGER NOT NULL DEFAULT 0,
    auto_named INTEGER NOT NULL DEFAULT 0,
    tags_json TEXT NOT NULL DEFAULT '[]',
    theme_tags_json TEXT NOT NULL DEFAULT '[]',
    user_reasons_json TEXT NOT NULL DEFAULT '[]',
    rejected_reasons_json TEXT NOT NULL DEFAULT '[]',
    match_info_json TEXT NOT NULL DEFAULT '{}',
    corrections_json TEXT NOT NULL DEFAULT '[]',
    related_ids_json TEXT NOT NULL DEFAULT '[]',
    ideal_text_versions_json TEXT NOT NULL DEFAULT '[]',
    timestamp INTEGER NOT NULL,
    extra_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_touchstones_category ON touchstones(category);

-- Normalized touchstone <-> bit memberships
CREATE TABLE IF NOT EXISTS touchstone_bits (
    touchstone_id TEXT NOT NULL REFERENCES touchstones(id) ON DELETE CASCADE,
    bit_id TEXT NOT NULL REFERENCES bits(id) ON DELETE CASCADE,
    is_core INTEGER NOT NULL DEFAULT 0,
    instance_number INTEGER NOT NULL DEFAULT 0,
    confidence REAL NOT NULL DEFAULT 1.0,
    match_percentage INTEGER NOT NULL DEFAULT 100,
    relationship TEXT NOT NULL DEFAULT 'same_bit',
    communion_status TEXT,
    communion_score REAL,
    communion_reasoning TEXT,
    extra_json TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (touchstone_id, bit_id)
);
CREATE INDEX IF NOT EXISTS idx_touchstone_bits_bit ON touchstone_bits(bit_id);

-- Explicit (touchstone, bit) exclusions from user removals
CREATE TABLE IF NOT EXISTS touchstone_removed_bits (
    touchstone_id TEXT NOT NULL REFERENCES touchstones(id) ON DELETE CASCADE,
    bit_id TEXT NOT NULL REFERENCES bits(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (touchstone_id, bit_id)
);
CREATE INDEX IF NOT EXISTS idx_touchstone_removed_bit ON touchstone_removed_bits(bit_id);

CREATE TABLE IF NOT EXISTS touchstone_embedding_meta (
    touchstone_id TEXT PRIMARY KEY REFERENCES touchstones(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    member_count INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

-- ─── Notes ───────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL DEFAULT '',
    source TEXT,
    generation TEXT,
    date TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]',
    source_file TEXT,
    sort_order INTEGER,
    timestamp INTEGER NOT NULL,
    extra_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_notes_source ON notes(source);
CREATE INDEX IF NOT EXISTS idx_notes_date ON notes(date);

-- ─── Sets (setlists / themed bit trees) ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS sets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    items_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    extra_json TEXT NOT NULL DEFAULT '{}'
);

-- ─── Universal Corrections (ASR text replacements) ───────────────────────────
CREATE TABLE IF NOT EXISTS universal_corrections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_text TEXT NOT NULL,
    to_text TEXT NOT NULL,
    UNIQUE(from_text, to_text)
);

-- ─── App Metadata & Background Jobs ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS metadata (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',  -- queued | running | completed | failed | cancelled
    progress_current INTEGER NOT NULL DEFAULT 0,
    progress_total INTEGER NOT NULL DEFAULT 0,
    message TEXT NOT NULL DEFAULT '',
    payload_json TEXT NOT NULL DEFAULT '{}',
    result_json TEXT,
    error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, created_at);

-- Recoverable history of the client vault snapshot (metadata 'ui_vault_snapshot').
-- /state/sync saves the previous version whenever a collection shrinks sharply, and at
-- most hourly otherwise; the newest 30 are kept.
CREATE TABLE IF NOT EXISTS vault_snapshot_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    saved_at INTEGER NOT NULL,
    reason TEXT NOT NULL,
    value_json TEXT NOT NULL
);

-- Change feed: every vault write transaction that changes content bumps metadata
-- 'vault:revision' and records the touched entities (client collection names) here.
CREATE TABLE IF NOT EXISTS vault_changes (
    revision INTEGER NOT NULL,
    entity TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    op TEXT NOT NULL,  -- upsert | delete
    created_at INTEGER NOT NULL,
    PRIMARY KEY (revision, entity, entity_id)
);

-- Every genre classification an LLM made (touchstone premises and notes) and every note-kind
-- verdict, kept even after a later run overwrites the live value — so local vs Gemini vs Claude
-- can be compared. (`facet` is added by services/genre_history on older databases.)
-- `seeded` rows were captured from genres that existed before this history began.
CREATE TABLE IF NOT EXISTS genre_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_type TEXT NOT NULL,  -- note | touchstone
    target_id TEXT NOT NULL,
    run_id TEXT,                -- one classify run (all its batches)
    provider TEXT NOT NULL,     -- local | gemini | claude …
    model TEXT,                 -- the model behind the provider, when known
    at TEXT NOT NULL,           -- ISO time of the classification
    genres_json TEXT NOT NULL,  -- [{id, weight}]
    why TEXT,
    version TEXT,               -- genre list version
    seeded INTEGER NOT NULL DEFAULT 0,
    facet TEXT NOT NULL DEFAULT 'genre'  -- genre | kind (genres_json then holds [{id: kind, weight: confidence}])
);
CREATE INDEX IF NOT EXISTS idx_genre_history_target ON genre_history(target_type, target_id, id);
