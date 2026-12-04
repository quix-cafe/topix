/** Active-learning match calibrator. */
import { getJson, postJson } from "./http.js";

export const getCalibratorStatus = () => getJson("/api/v2/calibrator/status");
/** {trained, cv_roc_auc, auc_gain, medoidTouchstones} or {trained:false, reason} */
export const trainCalibrator = () => postJson("/api/v2/calibrator/train");
/** {ok, kept, removedCount} — drops matches the calibrator scores below `threshold`. */
export const cullWeakMatches = (matches, threshold = 0.45) =>
  postJson("/api/v2/matches/cull-weak", { matches, threshold });
