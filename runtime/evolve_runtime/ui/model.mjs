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
export function evidenceView(value) {
  if (!value || typeof value !== "object" || !text(value.source_id))
    return null;
  const ids = (items) =>
    Array.isArray(items)
      ? items
          .slice(0, 1000)
          .map((item) => text(item, 256))
          .filter(Boolean)
      : [];
  return {
    source_id: text(value.source_id, 256),
    conversation_id: text(value.conversation_id, 256),
    source_revision: text(value.source_revision, 256),
    content_digest: /^[0-9a-f]{64}$/.test(value.content_digest)
      ? value.content_digest
      : "",
    source_ref: text(value.source_ref, 2048),
    event_ids: ids(value.event_ids),
    context_event_ids: ids(value.context_event_ids),
  };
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
    revision: number(value.revision),
    attempts: number(value.attempts),
    max_attempts: number(value.max_attempts),
    input_expires_at: text(value.input_expires_at),
    error_code: text(value.error_code, 100),
    result_status: text(value.result_status, 100),
    evidence: evidenceView(value.evidence),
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
