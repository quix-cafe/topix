import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, Layers, Search, StickyNote } from "lucide-react";
import { api } from "../api";

export function LibraryView() {
  const [sub, setSub] = useState<"search" | "notes" | "sets" | "export">("search");
  const [bitQuery, setBitQuery] = useState("");
  const [noteQuery, setNoteQuery] = useState("");

  const searchQuery = useQuery({
    queryKey: ["fts-search", bitQuery],
    queryFn: () => api.searchBits(bitQuery.trim()),
    enabled: sub === "search" && bitQuery.trim().length >= 2,
  });

  const notesQuery = useQuery({
    queryKey: ["notes", noteQuery],
    queryFn: () => api.listNotes(noteQuery.trim() || undefined),
    enabled: sub === "notes",
  });

  const setsQuery = useQuery({
    queryKey: ["sets"],
    queryFn: () => api.listSets(),
    enabled: sub === "sets",
  });

  return (
    <div className="workspace" style={{ flexDirection: "column" }}>
      <div
        className="row-between"
        style={{
          padding: "12px 24px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg-elevated)",
        }}
      >
        <div className="row">
          <button
            className={`btn ${sub === "search" ? "btn-primary" : ""}`}
            onClick={() => setSub("search")}
          >
            <Search size={14} /> FTS5 Bit Search
          </button>
          <button
            className={`btn ${sub === "notes" ? "btn-primary" : ""}`}
            onClick={() => setSub("notes")}
          >
            <StickyNote size={14} /> Notes
          </button>
          <button
            className={`btn ${sub === "sets" ? "btn-primary" : ""}`}
            onClick={() => setSub("sets")}
          >
            <Layers size={14} /> Sets
          </button>
          <button
            className={`btn ${sub === "export" ? "btn-primary" : ""}`}
            onClick={() => setSub("export")}
          >
            <Download size={14} /> Export
          </button>
        </div>
      </div>

      <main className="split-right">
        {sub === "search" && (
          <div className="stack" style={{ maxWidth: 960 }}>
            <input
              className="input"
              placeholder="Instant SQLite FTS5 BM25 search across all 1,948 bits (e.g. bathroom bouncer, mushroom, red robin)..."
              value={bitQuery}
              onChange={(e) => setBitQuery(e.target.value)}
            />
            {searchQuery.data && (
              <div className="muted" style={{ fontSize: 12.5 }}>
                {searchQuery.data.count} matches for &ldquo;{searchQuery.data.query}&rdquo;
              </div>
            )}
            <div className="stack">
              {(searchQuery.data?.results || []).map((r) => (
                <div key={r.id} className="card stack">
                  <div className="row-between">
                    <strong>{r.title}</strong>
                    <span className="tag tag-cyan mono">bm25 {r.score.toFixed(2)}</span>
                  </div>
                  <div className="dim" style={{ fontSize: 12 }}>
                    {r.source_file}
                  </div>
                  <div className="bit-text">{r.full_text}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {sub === "notes" && (
          <div className="stack" style={{ maxWidth: 960 }}>
            <div className="row-between">
              <input
                className="input"
                placeholder="Search notes..."
                value={noteQuery}
                onChange={(e) => setNoteQuery(e.target.value)}
              />
              <span className="muted" style={{ whiteSpace: "nowrap" }}>
                {notesQuery.data?.total ?? "…"} notes
              </span>
            </div>
            <div className="stack">
              {(notesQuery.data?.notes || []).map((n) => (
                <div key={n.id} className="card stack">
                  <div className="row-between wrap">
                    <strong>{n.title}</strong>
                    <div className="row">
                      {n.source && <span className="tag">{n.source}</span>}
                      {n.date && <span className="tag mono">{n.date}</span>}
                    </div>
                  </div>
                  <div className="bit-text">{n.text}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {sub === "sets" && (
          <div className="grid-2">
            {(setsQuery.data?.sets || []).map((s) => (
              <div key={s.id} className="card stack">
                <h3 style={{ margin: 0 }}>{s.name}</h3>
                <div className="stack" style={{ gap: 8 }}>
                  {s.items.map((item) => (
                    <div
                      key={item.id}
                      style={{
                        padding: "8px 10px",
                        borderRadius: 8,
                        background: "rgba(0,0,0,0.22)",
                      }}
                    >
                      <div style={{ fontWeight: 600, color: "var(--accent)", marginBottom: 4 }}>
                        {item.title || item.text || item.type}
                      </div>
                      {item.children && item.children.length > 0 && (
                        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5 }}>
                          {item.children.map((ch) => (
                            <li key={ch.id} className="muted">
                              {ch.text || ch.touchstoneId || "(touchstone)"}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {sub === "export" && (
          <div className="grid-2" style={{ maxWidth: 820 }}>
            <div className="card stack">
              <h3 style={{ margin: 0 }}>Full SQLite JSON Backup</h3>
              <p className="muted" style={{ margin: 0 }}>
                Download a complete portable JSON export of transcripts, bits, matches, touchstones,
                exclusions, notes, sets, and corrections.
              </p>
              <a className="btn btn-primary" href="/api/export/json" download="topix-v2-backup.json">
                <Download size={14} /> Download JSON Backup
              </a>
            </div>
            <div className="card stack">
              <h3 style={{ margin: 0 }}>Obsidian Vault (.zip)</h3>
              <p className="muted" style={{ margin: 0 }}>
                Export all confirmed touchstones as clean YAML-frontmatter Markdown notes with ideal
                texts and all performance transcripts.
              </p>
              <a className="btn btn-cyan" href="/api/export/obsidian.zip" download>
                <Download size={14} /> Download Obsidian Vault
              </a>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
