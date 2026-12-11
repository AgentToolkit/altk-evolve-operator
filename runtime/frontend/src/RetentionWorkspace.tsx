import { useState, useEffect, useRef } from "react";
import { Button, Column, Grid } from "@carbon/react";
import type { Capabilities } from "./api";
type Row = Record<string, any>;
type Confirmation = {
  heading: string;
  description: string;
  op: string;
  body: Row;
};
const known = new Set([
  "name",
  "action",
  "entity_type",
  "max_age_days",
  "max_unused_days",
  "source_deleted",
  "min_source_deleted_days",
  "cascade_derived",
  "on_missing_access_signal",
]);
const display = (value: unknown) =>
  typeof value === "object" ? JSON.stringify(value) : String(value);
export function cadence(spec: Row = {}) {
  const cron = spec.schedule || spec.cron || "";
  const clock = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-7])$/.exec(cron);
  const zone =
    spec.timeZone === "Etc/UTC"
      ? "UTC"
      : spec.timeZone || "time zone not provided";
  if (clock && +clock[1] < 60 && +clock[2] < 24) {
    const hour = +clock[2];
    const time = `${hour % 12 || 12}:${clock[1].padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
    const day =
      clock[3] === "*"
        ? "Every day"
        : `Every ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][+clock[3] % 7]}`;
    return `${day} at ${time} (${zone})`;
  }
  return cron ? `Custom schedule (${zone})` : "Schedule time not provided";
}
function RuleSummary({ rule }: { rule: Row }) {
  const thresholds = [
    rule.max_age_days != null
      ? `created more than ${rule.max_age_days} days ago`
      : "",
    rule.max_unused_days != null
      ? `unused for more than ${rule.max_unused_days} days`
      : "",
  ]
    .filter(Boolean)
    .join(" or ");
  return (
    <li className="retention-rule">
      <p>
        {rule.name && rule.name !== "age-limit" && (
          <>
            <strong>{rule.name}.</strong>{" "}
          </>
        )}
        {rule.action === "flag"
          ? "Flag"
          : rule.action === "delete"
            ? "Permanently delete"
            : display(rule.action || "Unreported action")}{" "}
        {rule.entity_type || "all memory types"}
        {thresholds ? ` ${thresholds}` : ""}
        {rule.source_deleted ? "; requires confirmed source deletion" : ""}
        {rule.min_source_deleted_days != null
          ? ` at least ${rule.min_source_deleted_days} days ago`
          : ""}
        .{rule.action === "flag" ? " Memories remain stored." : ""}
      </p>
      {rule.cascade_derived && (
        <p>When deleting a trajectory, also delete memories derived from it.</p>
      )}
      {rule.max_unused_days != null && (
        <p>
          Unused age uses recorded access, falling back to creation time. For
          unused-driven deletion without recorded access:{" "}
          {rule.on_missing_access_signal || "skip"}.
        </p>
      )}
      {Object.entries(rule)
        .filter(([key]) => !known.has(key))
        .map(([key, value]) => (
          <p key={key}>
            Additional condition — <code>{key}</code>:{" "}
            <code>{display(value)}</code>
          </p>
        ))}
    </li>
  );
}
export function RetentionWorkspace({
  preferredPolicyId,
  policies,
  schedules,
  capabilities,
  busy,
  loading,
  onAction,
  onConfirm,
  onEdit,
  report,
  reportPolicyId,
}: {
  preferredPolicyId?: string;
  policies: Row[];
  schedules: Row[];
  capabilities: Capabilities;
  busy: boolean;
  loading: boolean;
  onAction: (op: string, body: Row) => void;
  onConfirm: (confirmation: Confirmation) => void;
  onEdit: (policy: Row) => void;
  report: Row | null;
  reportPolicyId: string | null;
}) {
  const [selectedId, setSelectedId] = useState("");
  const [showReferences, setShowReferences] = useState(false);
  useEffect(() => {
    if (preferredPolicyId) setSelectedId(preferredPolicyId);
  }, [preferredPolicyId]);
  useEffect(() => {
    setShowReferences(false);
  }, [selectedId, report]);
  const [management, setManagement] = useState<"policy" | "schedules" | null>(
    null,
  );
  const [previewFingerprint, setPreviewFingerprint] = useState("");
  const can = (op: string) => capabilities.operations.includes(op);
  const selected =
    policies.find((policy) => policy.policy_id === selectedId) || policies[0];
  const disabled = busy || loading;
  const resultHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (report) resultHeading.current?.focus();
  }, [report]);
  const related = selected
    ? schedules.filter(
        (schedule) => schedule.definition?.policy_id === selected.policy_id,
      )
    : schedules;
  const fingerprint = selected ? JSON.stringify(selected) : "";
  const selectedReport =
    selected && reportPolicyId === selected.policy_id ? report : null;
  const previewReady =
    !!selectedReport &&
    selectedReport.dry_run === true &&
    !selectedReport.cancelled &&
    !selectedReport.error_count &&
    !selectedReport.error &&
    Array.isArray(selectedReport.deleted) &&
    previewFingerprint === fingerprint;
  const confirm = (op: string, heading: string, description: string) =>
    selected &&
    onConfirm({
      heading,
      description,
      op,
      body: { policy_id: selected.policy_id },
    });
  return (
    <Grid className="admin-group retention-workspace">
      <Column sm={4} md={8} lg={16}>
        <h2>Decide what to keep</h2>
        <p>
          Remove older information deliberately, or flag it for review first.
        </p>
        <ol className="cleanup-steps" aria-label="Cleanup workflow">
          <li>
            <span>1</span> Choose a rule
          </li>
          <li>
            <span>2</span> Preview affected memories
          </li>
          <li>
            <span>3</span> Apply or automate
          </li>
        </ol>
        <p className="admin-caption">
          Rules apply across this shared memory store. Editing an existing rule
          also changes automatic runs that use it.
        </p>
        {loading && <p role="status">Loading retention configuration…</p>}
      </Column>
      <Column sm={4} md={3} lg={5}>
        <h3>Cleanup rules</h3>
        {!loading && !policies.length && (
          <p>
            {can("list_retention_policies")
              ? "No cleanup rules are reported. Create your first rule below."
              : "Policy listing is not available with your current access."}
          </p>
        )}
        <ul className="retention-policy-list">
          {policies.map((policy) => (
            <li key={policy.policy_id}>
              <Button
                kind="ghost"
                disabled={busy}
                aria-pressed={selected?.policy_id === policy.policy_id}
                onClick={() => {
                  setSelectedId(policy.policy_id);
                  setManagement(null);
                }}
              >
                {policy.name || policy.policy_id} ·{" "}
                {policy.enabled === true
                  ? "Enabled"
                  : policy.enabled === false
                    ? "Disabled"
                    : "State unknown"}
              </Button>
            </li>
          ))}
        </ul>
      </Column>
      <Column sm={4} md={5} lg={11}>
        {selected && (
          <section
            aria-label="Selected retention policy"
            className="retention-policy-summary"
          >
            <h3>{selected.name || selected.policy_id}</h3>
            <p>
              {selected.enabled === true
                ? "Enabled"
                : selected.enabled === false
                  ? "Disabled — enable this policy in Edit policy before running it."
                  : "Enabled state not reported."}
            </p>
            {selected.policy?.rules?.length > 1 && (
              <p>Rules run in order; the first matching rule wins.</p>
            )}
            {Array.isArray(selected.policy?.rules) &&
            selected.policy.rules.length ? (
              <ul className="retention-rules">
                {selected.policy.rules.map((rule: Row, index: number) => (
                  <RuleSummary key={index} rule={rule} />
                ))}
              </ul>
            ) : (
              <p>No rules reported.</p>
            )}
            {Object.entries(selected.policy || {})
              .filter(([key]) => key !== "rules")
              .map(([key, value]) => (
                <p key={key}>
                  Additional policy setting — <code>{key}</code>:{" "}
                  <code>{display(value)}</code>
                </p>
              ))}
            <h4>Automatic runs</h4>
            {!can("list_retention_schedules") ? (
              <p>Schedules are not visible with your current access.</p>
            ) : !related.length ? (
              <p>No schedules reported for this policy.</p>
            ) : (
              <ul>
                {related.map((schedule) => {
                  const d = schedule.definition || {};
                  return (
                    <li key={schedule.schedule_id}>
                      <strong>{cadence(schedule.definition?.spec)}</strong> ·{" "}
                      {d.spec?.suspend === true
                        ? "Stopped"
                        : d.spec?.suspend === false
                          ? "Active"
                          : "State unknown"}{" "}
                      ·{" "}
                      {d.dry_run === true
                        ? "Preview only"
                        : d.dry_run === false
                          ? "Apply policy"
                          : "Mode unknown"}
                      <p>
                        {d.spec?.suspend === true
                          ? "Stopped. It will not run until you start it."
                          : d.dry_run === true
                            ? "Previews automatically without changing memories."
                            : d.dry_run === false
                              ? "Applies this policy automatically."
                              : "Review configuration before starting."}{" "}
                        {d.dry_run === true && d.spec?.suspend === true
                          ? "Preview mode changes no memories when started."
                          : ""}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}
            {can("run_retention") && (
              <div className="admin-actions">
                <Button
                  disabled={disabled || selected.enabled !== true}
                  onClick={() => {
                    setPreviewFingerprint(fingerprint);
                    onAction("run_retention", {
                      policy_id: selected.policy_id,
                      dry_run: true,
                    });
                  }}
                >
                  Preview impact
                </Button>
              </div>
            )}
            <p>Preview changes nothing. Results can change before you apply.</p>
            {selectedReport && (
              <section
                className="admin-report"
                aria-label="Retention result"
                aria-live="polite"
              >
                <h4 ref={resultHeading} tabIndex={-1}>
                  {selectedReport.dry_run ? "Preview result" : "Applied result"}
                </h4>
                <p>
                  {selectedReport.cancelled ? "Cancelled · " : ""}
                  {selectedReport.error_count || 0} errors ·{" "}
                  {selectedReport.warning_count || 0} warnings
                </p>
                <dl className="admin-facts">
                  {["flagged", "deleted", "skipped"].map((key) => (
                    <div key={key}>
                      <dt>
                        {selectedReport.dry_run ? `Would be ${key}` : key}
                      </dt>
                      <dd>
                        {Array.isArray(selectedReport[key])
                          ? selectedReport[key].length
                          : "Not reported"}
                      </dd>
                    </div>
                  ))}
                </dl>
                <Button
                  kind="ghost"
                  size="sm"
                  aria-expanded={showReferences}
                  onClick={() => setShowReferences(!showReferences)}
                >
                  {showReferences
                    ? "Hide record references"
                    : "Show affected record references"}
                </Button>
                {showReferences &&
                  ["flagged", "deleted", "skipped"].flatMap((key) =>
                    (Array.isArray(selectedReport[key])
                      ? selectedReport[key]
                      : []
                    ).map((item: Row, index: number) => (
                      <p key={`${key}-${index}`}>
                        <code>{item.entity_id}</code> · {item.outcome || key} ·{" "}
                        {item.reason || item.rule || "Reason not reported"}
                      </p>
                    )),
                  )}
                <p className="admin-caption">
                  {selectedReport.dry_run ? "No memories changed. " : ""}The
                  service does not report how many records it checked, so these
                  counts are not a complete inventory.
                </p>
                {selectedReport.dry_run && !previewReady && (
                  <p>
                    Run a successful preview of the current policy before
                    applying it.
                  </p>
                )}
                {previewReady && (
                  <Button
                    kind="danger--tertiary"
                    disabled={disabled || selected.enabled !== true}
                    onClick={() =>
                      onConfirm({
                        heading: "Apply retention policy?",
                        description: `Apply ${selected.name || selected.policy_id} to current memories. Flag rules mark memories for review; delete rules permanently remove eligible memories. Data or policy changes since the preview can change the outcome.`,
                        op: "run_retention",
                        body: { policy_id: selected.policy_id, dry_run: false },
                      })
                    }
                  >
                    Apply policy…
                  </Button>
                )}
              </section>
            )}
            <div className="admin-actions">
              {[
                "write_retention_policy",
                "mark_retention",
                "sweep_retention",
                "delete_retention_policy",
              ].some(can) && (
                <Button
                  kind="ghost"
                  disabled={disabled}
                  aria-expanded={management === "policy"}
                  aria-controls="retention-policy-management"
                  onClick={() =>
                    setManagement(management === "policy" ? null : "policy")
                  }
                >
                  Manage policy…
                </Button>
              )}
              {can("change_retention_schedule") && (
                <Button
                  kind="ghost"
                  disabled={disabled}
                  aria-expanded={management === "schedules"}
                  aria-controls="retention-schedule-management"
                  onClick={() =>
                    setManagement(
                      management === "schedules" ? null : "schedules",
                    )
                  }
                >
                  Manage schedules…
                </Button>
              )}
            </div>
            {management === "policy" && (
              <section
                id="retention-policy-management"
                className="admin-report"
                aria-label="Manage policy"
              >
                <h4>Manage policy</h4>
                <p>
                  Policy ID: <code>{selected.policy_id}</code>
                </p>
                <p>
                  Flag memories to review later, or delete previously flagged
                  memories that still match this policy.
                </p>
                <div className="admin-actions">
                  {can("write_retention_policy") && (
                    <Button
                      kind="tertiary"
                      disabled={disabled}
                      onClick={() => {
                        setPreviewFingerprint("");
                        onEdit(selected);
                      }}
                    >
                      Edit policy
                    </Button>
                  )}
                  {can("mark_retention") && (
                    <Button
                      kind="tertiary"
                      disabled={disabled || selected.enabled !== true}
                      onClick={() =>
                        confirm(
                          "mark_retention",
                          "Mark eligible memories?",
                          "Mark matching memories as candidates for review. This does not delete them.",
                        )
                      }
                    >
                      Flag memories for review…
                    </Button>
                  )}
                  {can("sweep_retention") && (
                    <Button
                      kind="danger--tertiary"
                      disabled={disabled || selected.enabled !== true}
                      onClick={() =>
                        confirm(
                          "sweep_retention",
                          "Delete marked memories?",
                          "Revalidate current candidates against this policy and permanently delete eligible memories.",
                        )
                      }
                    >
                      Delete flagged memories…
                    </Button>
                  )}
                  {can("delete_retention_policy") && (
                    <Button
                      kind="danger--ghost"
                      disabled={disabled || related.length > 0}
                      onClick={() =>
                        confirm(
                          "delete_retention_policy",
                          "Delete policy?",
                          "Remove this shared policy. Policies used by schedules cannot be deleted. This does not delete memories.",
                        )
                      }
                    >
                      Delete policy…
                    </Button>
                  )}
                </div>
                {related.length > 0 && (
                  <p>
                    Remove this policy's schedules before deleting the policy.
                  </p>
                )}
              </section>
            )}
          </section>
        )}
        {!selected && can("list_retention_schedules") && (
          <section aria-label="Schedules">
            <h3>Schedules</h3>
            {schedules.length ? (
              <ul>
                {schedules.map((schedule) => (
                  <li key={schedule.schedule_id}>
                    <strong>{cadence(schedule.definition?.spec)}</strong> · Rule{" "}
                    {schedule.definition?.policy_id || "not reported"} ·{" "}
                    {schedule.definition?.spec?.suspend === true
                      ? "Stopped"
                      : schedule.definition?.spec?.suspend === false
                        ? "Active"
                        : "State unknown"}{" "}
                    ·{" "}
                    {schedule.definition?.dry_run === true
                      ? "Preview only"
                      : schedule.definition?.dry_run === false
                        ? "Apply policy"
                        : "Mode unknown"}
                    <p>{cadence(schedule.definition?.spec)}</p>
                  </li>
                ))}
              </ul>
            ) : (
              !loading && <p>No schedules reported.</p>
            )}
          </section>
        )}
        {!selected && can("change_retention_schedule") && (
          <Button
            kind="ghost"
            disabled={disabled}
            aria-expanded={management === "schedules"}
            aria-controls="retention-schedule-management"
            onClick={() =>
              setManagement(management === "schedules" ? null : "schedules")
            }
          >
            Manage schedules…
          </Button>
        )}
        {management === "schedules" && (
          <section
            id="retention-schedule-management"
            className="admin-report"
            aria-label="Manage schedules"
          >
            <h4>Manage schedules</h4>
            {!related.length && (
              <p>No related schedules reported. Create a schedule below.</p>
            )}
            {related.map((schedule) => (
              <div key={schedule.schedule_id}>
                <p>
                  <strong>{cadence(schedule.definition?.spec)}</strong>
                </p>
                <div className="admin-actions">
                  {[
                    ...(typeof schedule.definition?.spec?.suspend === "boolean"
                      ? [schedule.definition.spec.suspend ? "start" : "stop"]
                      : []),
                    "delete",
                  ].map((action) => (
                    <Button
                      key={action}
                      kind={action === "delete" ? "danger--ghost" : "tertiary"}
                      disabled={disabled || !schedule.revision}
                      onClick={() =>
                        onConfirm({
                          heading: `${action === "start" ? "Start" : action === "stop" ? "Stop" : "Delete"} schedule?`,
                          description: `${cadence(schedule.definition?.spec)}.${action === "start" ? (schedule.definition?.dry_run === true ? " This schedule will only preview impact." : " This schedule will apply policy rules and may permanently delete matching memories.") : action === "stop" ? " Stopping prevents future scheduled runs; review Cleanup history for any runs already in progress." : " Remove this schedule; this does not delete memories."}`,
                          op: "change_retention_schedule",
                          body: {
                            schedule_id: schedule.schedule_id,
                            expected_revision: schedule.revision,
                            action,
                          },
                        })
                      }
                    >
                      {action === "start"
                        ? "Start"
                        : action === "stop"
                          ? "Stop"
                          : "Delete"}{" "}
                      automatic cleanup…
                    </Button>
                  ))}
                </div>
              </div>
            ))}
          </section>
        )}
      </Column>
    </Grid>
  );
}
