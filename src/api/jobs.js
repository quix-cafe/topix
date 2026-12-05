/** Server jobs (long LLM work that runs on the backend and survives closing the tab). */
import { getJson, postJson } from "./http";

const V2 = "/api/v2";

export const jobEventsUrl = (jobId) => `${V2}/jobs/${encodeURIComponent(jobId)}/events`;
export const cancelJob = (jobId) => postJson(`${V2}/jobs/${encodeURIComponent(jobId)}/cancel`);

/** Start a hunt job: {model, transcript?: {id, name}} → job. 409 while one is running. */
export const startHunt = (body) => postJson(`${V2}/hunt`, body);
export const getActiveHunt = async () => (await getJson(`${V2}/hunt/active`))?.job || null;

export const TERMINAL_JOB_STATES = ["completed", "failed", "cancelled", "interrupted"];
