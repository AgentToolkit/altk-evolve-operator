// Deliberately project only public read-model fields, never an arbitrary payload.
export const STATUSES = new Set([
  "queued",
  "running",
  "retry_wait",
  "succeeded",
  "failed",
  "cancelled",
  "expired",
]);
export function text(value, limit = 240) {
  return typeof value === "string" ? value.slice(0, limit) : "";
}
export function jobView(value) {
  if (!value || !text(value.job_id)) throw new Error("invalid_response");
  const batch =
    value.batch && typeof value.batch === "object" ? value.batch : {};
  const number = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
  return {
    job_id: text(value.job_id),
    status: STATUSES.has(value.status) ? value.status : "unknown",
    accepted_at: text(value.accepted_at),
    finished_at: text(value.finished_at),
    profile_id: text(value.profile_id),
    profile_revision: number(value.profile_revision),
    attempts: number(value.attempts),
    max_attempts: number(value.max_attempts),
    input_expires_at: text(value.input_expires_at),
    error_code: text(value.error_code, 100),
    result_status: text(value.result_status, 100),
    completed_processors: Array.isArray(value.completed_processors)
      ? value.completed_processors.map((v) => text(v)).filter(Boolean)
      : [],
    batch: Object.fromEntries(
      ["source", "conversation_id", "batch_id", "revision"].map((k) => [
        k,
        text(batch[k]),
      ]),
    ),
    result_refs: Array.isArray(value.result_refs)
      ? value.result_refs
          .filter((v) => v && text(v.entity_id))
          .map((v) => ({
            entity_id: text(v.entity_id),
            processor_id: text(v.processor_id),
          }))
      : [],
  };
}
export function entityPath(entityId) {
  if (!text(entityId)) throw new Error("invalid_entity");
  return `/memory/entities/${encodeURIComponent(entityId)}`;
}
export function errorText(error) {
  const status = error?.status;
  if (status === 401 || status === 403)
    return "Access denied. Check the token and your permissions. No identity fallback was attempted.";
  if (status === 400)
    return "This request is not supported by the service. Check its authentication mode and input requirements.";
  if (status === 404)
    return "This item or operation is not available to your current identity.";
  if (status === 429) return "The service is busy. Wait briefly, then refresh.";
  if (status === 503)
    return "The service is temporarily unavailable. Your accepted jobs remain server-side; refresh when it is ready.";
  return "Unable to load this view. Check the connection and try again.";
}
