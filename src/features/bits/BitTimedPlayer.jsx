import { useEffect, useMemo, useRef, useState } from "react";
import { listAudioFiles, audioStreamUrl } from "../../api/audioFiles";
import { getAudioTimeline } from "../../api/audioAnalysis";

// The recordings list changes rarely: fetch it once per page load (refetched when a lookup misses).
let filesPromise = null;
const audioFiles = (refresh = false) => {
  if (!filesPromise || refresh) {
    filesPromise = listAudioFiles()
      .then((d) => (Array.isArray(d) ? d : d?.files || []))
      .catch(() => { filesPromise = null; return []; });
  }
  return filesPromise;
};

const fmt = (sec) => {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Finds the recording behind a bit, if it has a timed (Whisper) transcript. */
async function findTimedRecording(bit, transcript) {
  const match = (files) => files.find((f) => f.transcript_filename === bit.sourceFile
    || (transcript?.playHash && f.hash === transcript.playHash)
    || (transcript?.name && f.transcript_filename === transcript.name));
  let f = match(await audioFiles());
  if (!f) f = match(await audioFiles(true));
  return f && f.has_audio && f.has_timing ? f : null;
}

/**
 * Timed transcript for one bit with its own audio: play along from the bit's first line,
 * the current line is highlighted, click any line to jump there. Stops at the end of the bit.
 * Renders nothing when the recording has no exact line timings (the caller shows plain text).
 */
export function BitTimedPlayer({ bit, transcript, fallback }) {
  const [state, setState] = useState({ status: "loading" });
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef(null);
  const boxRef = useRef(null);

  useEffect(() => {
    let live = true;
    setState({ status: "loading" });
    setPlaying(false);
    (async () => {
      const file = await findTimedRecording(bit, transcript);
      if (!file) { if (live) setState({ status: "none" }); return; }
      try {
        const data = await getAudioTimeline({
          audioFilename: file.audio_filename,
          transcriptText: transcript?.text || "",
          durationSec: file.duration_seconds || 0,
          bits: [{ id: bit.id, title: bit.title, textPosition: bit.textPosition }],
        });
        const lines = (data?.lines || []).filter((l) => l.bitId === bit.id);
        if (!live) return;
        if (!data?.exactTiming || !lines.length) { setState({ status: "none" }); return; }
        const meta = (data.bits || []).find((b) => b.id === bit.id) || {};
        const start = meta.startSec ?? lines[0].startSec;
        const last = lines[lines.length - 1];
        const end = meta.endSec ?? last.endSec ?? last.startSec + 5;
        setState({ status: "ready", file, lines, start, end, meta });
        setT(start);
      } catch {
        if (live) setState({ status: "none" });
      }
    })();
    return () => { live = false; };
  }, [bit.id, bit.sourceFile, bit.textPosition?.startChar, bit.textPosition?.endChar, transcript?.id, transcript?.text]);

  const ready = state.status === "ready";
  const currentIdx = useMemo(() => {
    if (!ready) return -1;
    let idx = -1;
    state.lines.forEach((l, i) => { if (t >= l.startSec - 0.05) idx = i; });
    return idx;
  }, [ready, state.lines, t]);

  // keep the playing line in view
  useEffect(() => {
    if (!playing || currentIdx < 0) return;
    boxRef.current?.querySelector(`[data-i="${currentIdx}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [currentIdx, playing]);

  if (state.status === "loading") return fallback;
  if (!ready) return fallback;

  const { file, lines, start, end, meta } = state;
  const span = Math.max(0.1, end - start);
  const seek = (sec, autoplay = true) => {
    const a = audioRef.current;
    if (!a) return;
    a.currentTime = sec;
    setT(sec);
    if (autoplay) play();
  };
  const play = () => {
    const a = audioRef.current;
    if (!a) return;
    // one thing plays at a time: pause the mini player and any other audio
    document.querySelectorAll("audio").forEach((el) => { if (el !== a) el.pause(); });
    if (a.currentTime < start - 0.5 || a.currentTime >= end) a.currentTime = start;
    a.play().catch(() => {});
  };
  const toggle = () => (playing ? audioRef.current?.pause() : play());

  return (
    <div className="btp">
      <audio
        ref={audioRef}
        src={audioStreamUrl(file.audio_filename)}
        preload="metadata"
        onLoadedMetadata={(e) => { e.currentTarget.currentTime = start; }}
        onTimeUpdate={(e) => {
          const now = e.currentTarget.currentTime;
          setT(now);
          if (now >= end + 0.4) { e.currentTarget.pause(); }
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
      />
      <div className="btp-bar">
        <button className="btp-play" onClick={toggle} aria-label={playing ? "Pause" : "Play this bit"}>{playing ? "❚❚" : "▶"}</button>
        <div className="btp-track" onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          seek(start + ((e.clientX - r.left) / r.width) * span);
        }} title="Click to jump">
          <div className="btp-fill" style={{ width: `${Math.min(100, Math.max(0, ((t - start) / span) * 100))}%` }} />
          {lines.filter((l) => l.laughHit).map((l) => (
            <span key={l.idx} className="btp-laugh" style={{ left: `${((l.startSec - start) / span) * 100}%`, opacity: 0.35 + Math.min(0.65, (l.laughIntensity || 0) * 1.5) }} />
          ))}
        </div>
        <span className="btp-time mono">{fmt(Math.max(0, t - start))} / {fmt(span)}</span>
      </div>
      <div className="btp-meta mono">
        {fmt(start)}–{fmt(end)} in the set{meta.laughCount > 0 ? ` · ${meta.laughCount} laughs · ${meta.lpm} LPM` : ""}
      </div>
      <div className="btp-lines" ref={boxRef}>
        {lines.map((l, i) => (
          <div key={l.idx} data-i={i}
            className={`btp-line ${i === currentIdx && (playing || t > start) ? "on" : ""} ${l.laughHit ? "laugh" : ""}`}
            onClick={() => seek(l.startSec)}
            title={`Play from ${fmt(l.startSec)}${l.laughHit ? ` · laugh ${Math.round(l.laughIntensity * 100)}%` : ""}`}>
            <span className="btp-ts mono">{fmt(l.startSec)}</span>
            <span className="btp-text">{l.text}</span>
            {l.laughHit && <span className="btp-lmeter" style={{ width: Math.max(8, Math.round(Math.min(1, l.laughIntensity * 1.8) * 34)) }} />}
          </div>
        ))}
      </div>
    </div>
  );
}
