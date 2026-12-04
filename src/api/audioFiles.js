/** Audio library on disk: registry listing, per-file details, edits, transcription (SSE). */
import { getJson, postJson, postEventStream } from "./http.js";

const enc = encodeURIComponent;

/** All registered recordings: [{hash, audio_filename, transcript_filename, has_audio, has_transcript, duration_*, rating}] */
export const listAudioFiles = () => getJson("/api/transcripts");

/** One recording plus its transcript `text`. */
export const getAudioFile = (hash) => getJson(`/api/transcripts/${enc(hash)}`);

/** URL the <audio> element streams from (Range requests supported). */
export const audioStreamUrl = (filename) => `/api/audio/${enc(filename)}`;

export const rateAudioFile = (hash, rating) => postJson(`/api/files/${enc(hash)}/rate`, { rating });
export const renameAudioFile = (hash, title) => postJson(`/api/files/${enc(hash)}/rename`, { title });
/** Returns {success, filename, hash} — the hash changes because trimming changes the content. */
export const trimAudioFile = (hash, start, end) => postJson(`/api/files/${enc(hash)}/trim`, { start, end });
export const deleteAudioFile = (hash) => postJson(`/api/files/${enc(hash)}/delete`, {});
export const pruneAudioRegistry = (hashes) => postJson("/api/prune-registry", { hashes });

/**
 * Run faster-whisper transcription; onEvent receives {line} | {error} | {done, code}.
 * Without a filename, transcribes every recording that has no transcript yet.
 */
export const transcribeAudio = ({ filename, force } = {}, onEvent, opts) =>
  postEventStream("/api/transcribe", filename ? { filename, force: Boolean(force) } : {}, onEvent, opts);
