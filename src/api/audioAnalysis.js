/** Laugh detection (YAMNet) and bit/laugh timelines for a recording. */
import { getJson, postJson } from "./http.js";

/** Cached laugh analysis: {ok, laughs, laughCount, lpm, ...} or {ok:false}. */
export const getLaughs = (filename) => getJson(`/api/v2/audio/laughs?filename=${encodeURIComponent(filename)}`);

/** Run (or re-run with force) laugh detection. */
export const analyzeLaughs = (filename, force = false) => postJson("/api/v2/audio/analyze-laughs", { filename, force });

/** Align bits to audio time using saved line timings: {audioFilename, transcriptText, durationSec, bits}. */
export const getAudioTimeline = (payload) => postJson("/api/v2/audio/timeline", payload);
