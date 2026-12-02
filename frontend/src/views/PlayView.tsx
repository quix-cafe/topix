import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Headphones, Mic, Play, Star } from "lucide-react";
import { api, type BitRecord, type UtteranceRecord } from "../api";

interface PlayViewProps {
  onJobStarted: (jobId: string) => void;
}

function estimateBitSeconds(
  bit: BitRecord,
  utterances: UtteranceRecord[],
  transcriptLen: number,
  audioDuration: number
): number {
  // Prefer exact timed utterance timestamp when available
  if (utterances.length > 0) {
    const match = utterances.find(
      (u) => u.start_ms !== null && u.end_char >= bit.start_char
    );
    if (match && match.start_ms !== null) {
      return match.start_ms / 1000;
    }
  }
  if (transcriptLen > 0 && audioDuration > 0) {
    return (bit.start_char / transcriptLen) * audioDuration;
  }
  return 0;
}

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

export function PlayView({ onJobStarted }: PlayViewProps) {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const audioQuery = useQuery({
    queryKey: ["audio-files"],
    queryFn: () => api.listAudio(),
  });

  const rateMut = useMutation({
    mutationFn: ({ filename, rating }: { filename: string; rating: number }) =>
      api.rateAudio(filename, rating),
    onSuccess: (res) => {
      setSelectedFile(res.new_name);
      qc.invalidateQueries({ queryKey: ["audio-files"] });
    },
  });

  const filtered = useMemo(() => {
    const files = audioQuery.data?.files || [];
    const q = search.trim().toLowerCase();
    if (!q) return files;
    return files.filter((f) => f.name.toLowerCase().includes(q));
  }, [audioQuery.data, search]);

  const activeFile = filtered.find((f) => f.name === selectedFile) || filtered[0] || null;

  const transcriptQuery = useQuery({
    queryKey: ["transcript", activeFile?.transcript_id],
    queryFn: () => api.getTranscript(activeFile!.transcript_id!),
    enabled: Boolean(activeFile?.transcript_id),
  });

  const transcribeMut = useMutation({
    mutationFn: (filename: string) => api.transcribeAudio(filename, "large-v3-turbo"),
    onSuccess: (job) => onJobStarted(job.id),
  });

  const seekTo = (seconds: number) => {
    if (!audioRef.current) return;
    audioRef.current.currentTime = seconds;
    audioRef.current.play().catch(() => {});
  };

  const utterances = transcriptQuery.data?.utterances || [];
  const hasExactTimestamps = utterances.some((u) => u.start_ms !== null);
  const trTextLen = transcriptQuery.data?.transcript.text.length || 0;

  return (
    <div className="workspace">
      <aside className="split-left">
        <div className="pane-header">
          <div className="row-between">
            <strong style={{ fontSize: 14 }}>
              Recordings ({audioQuery.data?.count ?? 0})
            </strong>
          </div>
          <input
            className="input"
            placeholder="Filter audio files..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {audioQuery.data && !audioQuery.data.exists && (
            <span className="dim" style={{ fontSize: 11.5 }}>
              Audio folder not found: {audioQuery.data.audio_dir}
            </span>
          )}
        </div>

        <div className="pane-list">
          {filtered.map((f) => (
            <button
              key={f.name}
              className={`list-item ${activeFile?.name === f.name ? "selected" : ""}`}
              onClick={() => {
                setSelectedFile(f.name);
                setDuration(0);
                setCurrentTime(0);
              }}
            >
              <div style={{ fontWeight: 600, fontSize: 12.5 }}>{f.name}</div>
              <div className="row-between">
                <span className="dim mono" style={{ fontSize: 11 }}>
                  {(f.size_bytes / (1024 * 1024)).toFixed(1)} MB
                </span>
                {f.transcript_id ? (
                  <span className="tag tag-green">{f.bit_count} bits</span>
                ) : (
                  <span className="tag">untranscribed</span>
                )}
              </div>
            </button>
          ))}
        </div>
      </aside>

      <main className="split-right">
        {activeFile ? (
          <div className="stack">
            <div className="card stack">
              <div className="row-between wrap">
                <div>
                  <h2 style={{ margin: "0 0 4px", fontSize: 18 }}>{activeFile.name}</h2>
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    {activeFile.transcript_name
                      ? `Synced to ${activeFile.transcript_name}${hasExactTimestamps ? " (exact ASR timestamps)" : " (estimated char-offset seek)"}`
                      : "No linked transcript yet"}
                  </span>
                </div>
                <div className="row wrap">
                  <div className="row" style={{ gap: 2 }} title="Rate recording (updates filename prefix)">
                    {[1, 2, 3, 4, 5].map((star) => {
                      const filled = star <= activeFile.rating;
                      return (
                        <button
                          key={star}
                          className="btn"
                          style={{
                            padding: "5px 6px",
                            color: filled ? "var(--accent)" : "var(--text-dim)",
                            borderColor: filled ? "rgba(245,184,65,0.4)" : undefined,
                          }}
                          disabled={rateMut.isPending}
                          onClick={() =>
                            rateMut.mutate({
                              filename: activeFile.name,
                              rating: star === activeFile.rating ? 0 : star,
                            })
                          }
                        >
                          <Star size={13} fill={filled ? "currentColor" : "none"} />
                        </button>
                      );
                    })}
                  </div>
                  <button
                    className="btn btn-cyan"
                    onClick={() => transcribeMut.mutate(activeFile.name)}
                    disabled={transcribeMut.isPending}
                  >
                    <Mic size={14} />
                    {transcribeMut.isPending
                      ? "Starting..."
                      : activeFile.transcript_id
                      ? "Re-transcribe (Timed ASR)"
                      : "Transcribe (faster-whisper)"}
                  </button>
                </div>
              </div>

              <audio
                ref={audioRef}
                key={activeFile.name}
                controls
                style={{ width: "100%" }}
                src={`/api/audio/${encodeURIComponent(activeFile.name)}`}
                onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
                onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime || 0)}
              />
            </div>

            {transcriptQuery.data && transcriptQuery.data.bits.length > 0 && (
              <section className="stack">
                <h3 className="section-title">
                  Click Any Bit to Jump in Audio ({transcriptQuery.data.bits.length} bits)
                </h3>
                {transcriptQuery.data.bits.map((b, idx) => {
                  const startSec = estimateBitSeconds(b, utterances, trTextLen, duration);
                  const nextBit = transcriptQuery.data.bits[idx + 1];
                  const endSec = nextBit
                    ? estimateBitSeconds(nextBit, utterances, trTextLen, duration)
                    : duration;
                  const isPlaying =
                    duration > 0 && currentTime >= startSec && currentTime < endSec;

                  return (
                    <div
                      key={b.id}
                      className="card stack"
                      style={{
                        borderColor: isPlaying ? "var(--accent)" : undefined,
                      }}
                    >
                      <div className="row-between wrap">
                        <button className="btn btn-primary" onClick={() => seekTo(startSec)}>
                          <Play size={13} /> {fmtTime(startSec)}
                        </button>
                        <strong style={{ flex: 1 }}>{b.title}</strong>
                        <span className="tag mono">
                          {b.start_char}..{b.end_char}
                        </span>
                      </div>
                      <div className="bit-text">{b.full_text}</div>
                    </div>
                  );
                })}
              </section>
            )}
          </div>
        ) : (
          <div className="empty-state">
            <Headphones size={34} className="dim" />
            <span>No audio files found in AUDIO_DIR.</span>
          </div>
        )}
      </main>
    </div>
  );
}
