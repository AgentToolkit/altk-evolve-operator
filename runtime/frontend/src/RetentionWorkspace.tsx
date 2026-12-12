import { useState, useEffect, useRef } from "react";
import { Button, Column, Grid, Toggle } from "@carbon/react";
import { Play, Edit, TrashCan } from "@carbon/icons-react";
import type { Capabilities } from "./api";
type Row = Record<string, any>;
type Confirmation = { heading: string; description: string; op: string; body: Row };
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

const plural = (type: string, count: number) => count === 1 ? type : type === "trajectory" ? "trajectories" : `${type}s`;
export function ruleDescription(policy: Row) {
  const rules: Row[] = policy.policy?.rules || [];
  if (!rules.length) return "Cleanup rule";
  const comparable = ({ entity_type: _type, name: _name, ...conditions }: Row) =>
    JSON.stringify(Object.entries(conditions).sort(([a], [b]) => a.localeCompare(b)));
  const combined = rules.length > 1 && rules.every(rule => rule.entity_type && comparable(rule) === comparable(rules[0]));
  return (combined ? [rules[0]] : rules).map(rule => {
    const names = [...new Set(rules.map(item => plural(item.entity_type, 2)))];
    const type = combined ? names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] : rule.entity_type ? plural(rule.entity_type, 2) : "memories";
    const conditions = [
      rule.max_age_days != null ? `older than ${rule.max_age_days} ${plural("day", rule.max_age_days)}` : "",
      rule.max_unused_days != null ? `unused for ${rule.max_unused_days} ${plural("day", rule.max_unused_days)}` : "",
    ].filter(Boolean).join(" or ");
    return `${rule.action === "flag" ? "Review" : rule.action === "delete" ? "Delete" : "Check"} ${type}${conditions ? ` ${conditions}` : ""}${rule.source_deleted ? " with deleted sources" : ""}`;
  }).join("; then ");
}
export function RetentionWorkspace({ preferredPolicyId, policies, schedules, capabilities,
  busy, loading, onAction, onConfirm, onEdit, report, reportPolicyId, reportFingerprint,
  memories = [], onSelect, onCreate, onSchedule,
}: {
  memories?: Row[]; onSelect?: (id: string) => void; preferredPolicyId?: string;
  policies: Row[]; schedules: Row[]; capabilities: Capabilities; busy: boolean; loading: boolean;
  onAction: (op: string, body: Row) => void; onConfirm: (confirmation: Confirmation) => void;
  onEdit: (policy: Row) => void; report: Row | null; reportPolicyId: string | null;
  reportFingerprint?: string; onCreate?: () => void; onSchedule?: (policyId: string, schedule?: Row) => void;
}) {
  const [selectedId, setSelectedId] = useState(preferredPolicyId || "");
  const [request, setRequest] = useState<{ fingerprint: string; previousReport: Row | null } | null>(null);
  const attempted = useRef("");
  const [showUsers, setShowUsers] = useState(false);
  useEffect(() => setShowUsers(false), [selectedId, report]);
  useEffect(() => { if (preferredPolicyId) setSelectedId(preferredPolicyId); }, [preferredPolicyId]);
  const selected = policies.find(policy => policy.policy_id === selectedId) || policies[0];
  const fingerprint = selected ? JSON.stringify(selected) : "";
  const can = (op: string) => capabilities.operations.includes(op);
  const canRun = can("run_retention");
  const disabled = busy || loading;
  const toggleRule = (policy: Row, enabled: boolean) => {
    if (disabled || !can("write_retention_policy") || typeof policy.enabled !== "boolean" || !policy.policy) return;
    const body = { policy_id: policy.policy_id, name: policy.name, description: policy.description, policy: policy.policy, enabled };
    const mayApplyAutomatically = !can("list_retention_schedules") || schedules.some(schedule =>
      schedule.definition?.policy_id === policy.policy_id && schedule.definition?.spec?.suspend !== true && schedule.definition?.dry_run !== true);
    if (enabled && mayApplyAutomatically && (policy.policy.rules || []).some((rule: Row) => rule.action === "delete")) {
      onConfirm({ heading: "Turn on cleanup rule?", description: "Turning on this rule allows active schedules to permanently delete matching memories across all users. Deletion cannot be undone here.", op: "write_retention_policy", body });
    } else {
      onAction("write_retention_policy", body);
    }
  };
  const preview = () => {
    if (!selected || disabled || !canRun || selected.enabled !== true) return;
    attempted.current = fingerprint;
    setRequest({ fingerprint, previousReport: report });
    onAction("run_retention", { policy_id: selected.policy_id, dry_run: true });
  };
  useEffect(() => {
    if (attempted.current !== fingerprint && !disabled && canRun && selected?.enabled === true) preview();
  }, [fingerprint, disabled, canRun]);
  const selectedReport = selected && reportPolicyId === selected.policy_id &&
    reportFingerprint === fingerprint && request?.fingerprint === fingerprint &&
    report !== request.previousReport ? report : null;
  const flagged: Row[] = Array.isArray(selectedReport?.flagged) ? selectedReport.flagged : [];
  const deleted: Row[] = Array.isArray(selectedReport?.deleted) ? selectedReport.deleted : [];
  const count = flagged.length + deleted.length;
  const failed = selectedReport && (selectedReport.cancelled || selectedReport.error_count || selectedReport.error);
  const previewReady = selectedReport?.dry_run === true && !failed &&
    Array.isArray(selectedReport.deleted) && Array.isArray(selectedReport.flagged);
  const runNow = () => {
    if (!selected || disabled || !canRun || selected.enabled !== true) return;
    if (!previewReady || !count) { preview(); return; }
    onConfirm({ heading: deleted.length ? "Delete matching memories?" : "Flag memories for review?", description: deleted.length ? `The preview found ${deleted.length} ${deleted.length === 1 ? "memory" : "memories"} to permanently delete${flagged.length ? ` and ${flagged.length} to keep for review` : ""} across all users. Deletion cannot be undone here. The rule is checked again against current data, so these counts may change.` : `Flag ${flagged.length} memories for review across all users. They remain stored and available to agents. The rule is checked again against current data, so this count may change.`, op: "run_retention", body: { policy_id: selected.policy_id, dry_run: false } });
  };
  const related = selected ? schedules.filter(schedule => schedule.definition?.policy_id === selected.policy_id) : schedules;
  const affectedGroups = new Map<string, { owner: string; type: string; outcome: string; count: number }>();
  for (const [outcome, records] of [["Review", flagged], ["Delete", deleted]] as [string, Row[]][]) {
    for (const item of records) {
      const memory = memories.find(m => String(m.id) === String(item.entity_id));
      const owner = memory?.owner || "Not reported";
      const type = item.entity_type || memory?.type || "Memory";
      const key = JSON.stringify([owner, type, outcome]);
      const group = affectedGroups.get(key) || {owner, type, outcome, count: 0};
      group.count++;
      affectedGroups.set(key, group);
    }
  }
  const breakdown = [...flagged, ...deleted].reduce((counts: Record<string, number>, item) => {
    const type = item.entity_type || "memory";
    counts[type] = (counts[type] || 0) + 1;
    return counts;
  }, {});
  const isPreview = selectedReport?.dry_run !== false;
  const outcome = failed ? isPreview ? "Preview couldn’t finish" : "Cleanup couldn’t finish" : !count ? (selected?.policy?.rules || []).some((rule: Row) => rule.action === "delete") ? "Nothing to remove" : "Nothing to review" :
    [deleted.length ? `${deleted.length} ${plural("memory", deleted.length)} ${isPreview ? "will be removed" : "removed"}` : "",
      flagged.length ? `${flagged.length} ${plural("memory", flagged.length)} ${isPreview ? "will be flagged for review" : "flagged for review"}` : ""].filter(Boolean).join(" · ");
  const warnings = (selectedReport?.warnings?.length ? selectedReport.warnings : selectedReport?.warning_count ? ["Some cleanup checks need attention. Check cleanup history."] : []).filter((warning: string) => warning !== "Some memories have no recorded last-use time.");
  return <Grid narrow className="admin-group retention-workspace retention-simple">
    <Column sm={4} md={3} lg={5}>
      <div className="cleanup-list-heading"><h2>Cleanup rules</h2>
        {can("write_retention_policy") && onCreate && <Button kind="ghost" size="sm" disabled={disabled} onClick={onCreate}>Create cleanup rule</Button>}
      </div>
      {loading && !policies.length && <p role="status">Loading cleanup rules…</p>}
      {!loading && !policies.length && <p>{can("list_retention_policies") ? "No cleanup rules yet." : "Rules are not visible with your current access."}</p>}
      <ul className="retention-policy-list">{policies.map(policy => <li key={policy.policy_id} className="cleanup-rule-row" data-selected={selected?.policy_id === policy.policy_id}>
        <Button kind="ghost" className="cleanup-rule-choice" disabled={busy} aria-pressed={selected?.policy_id === policy.policy_id}
          onClick={() => { setSelectedId(policy.policy_id); onSelect?.(policy.policy_id); }}>
          <span id={`cleanup-rule-label-${policy.policy_id}`}>{ruleDescription(policy)}{policies.filter(p => ruleDescription(p) === ruleDescription(policy)).length > 1 && <small>{policy.name || policy.policy_id}</small>}{typeof policy.enabled !== "boolean" && <small>State unknown</small>}</span>
        </Button>
        <Toggle className="cleanup-rule-toggle" id={`cleanup-rule-toggle-${policy.policy_id}`} size="sm"
          aria-labelledby={`cleanup-rule-label-${policy.policy_id}`} labelA="Off" labelB="On"
          toggled={policy.enabled === true} disabled={disabled || !can("write_retention_policy") || typeof policy.enabled !== "boolean" || !policy.policy}
          onToggle={enabled => toggleRule(policy, enabled)} />
      </li>)}</ul>
    </Column>
    <Column sm={4} md={5} lg={11}>
      {selected && <section aria-label="Selected cleanup rule" className="cleanup-impact">
        <div className="cleanup-impact-heading"><h3>{isPreview ? "Next cleanup" : "Last cleanup"}</h3><div className="admin-actions">
          {can("write_retention_policy") && <Button kind="ghost" size="sm" disabled={disabled} onClick={() => onEdit(selected)}>Edit rule</Button>}
          {can("delete_retention_policy") && <Button kind="danger--ghost" size="sm" disabled={disabled || related.length > 0}
            onClick={() => onConfirm({ heading: "Remove cleanup rule?", description: "Remove this shared rule. This does not delete memories. Rules used by schedules cannot be removed.", op: "delete_retention_policy", body: { policy_id: selected.policy_id } })}>Remove rule…</Button>}
        </div></div>
        {selected.enabled !== true && <p>{selected.enabled === false ? "This rule is off." : "The rule’s enabled state is not reported."}</p>}
        {!canRun && <p>Preview and cleanup are not available with your current access.</p>}
        <div aria-live="polite" aria-busy={busy}>
          {busy && !selectedReport && <p role="status">Checking matching memories…</p>}
          {selectedReport && <>
            <h4 className="cleanup-impact-count">{outcome}</h4>
            {failed ? <p role="alert">{isPreview ? "Try refreshing the preview." : "Some memories may have changed. Check cleanup history before retrying."}</p> : count > 0 ? <p className="admin-caption">{Object.entries(breakdown).map(([type, amount]) => `${amount} ${plural(type, amount)}`).join(" · ")}{!deleted.length && " · Kept available to agents"}</p> : <p>No memories match this rule.</p>}
            {warnings.map((warning: string, index: number) => <p key={index} role="status">{warning}</p>)}
            {!failed && count > 0 && <>
              <Button kind="ghost" size="sm" aria-expanded={showUsers} onClick={() => setShowUsers(value => !value)}>{showUsers ? "Hide affected users" : "Review affected users"}</Button>
              {showUsers && <div className="table-scroll cleanup-impact-table"><table className="cleanup-records-table">
                <caption>Affected memories by user</caption><thead><tr><th scope="col">User</th><th scope="col">Memories</th>{flagged.length > 0 && deleted.length > 0 && <th scope="col">Action</th>}</tr></thead>
                <tbody>{[...affectedGroups.values()].map((group, index) => <tr key={index}><td>{group.owner}</td><td>{group.count} {plural(group.type, group.count)}</td>{flagged.length > 0 && deleted.length > 0 && <td>{group.outcome}</td>}</tr>)}</tbody>
              </table></div>}
            </>}
          </>}
        </div>
        <div className="admin-actions cleanup-impact-actions">
          {canRun && previewReady && count > 0 && <Button kind={deleted.length ? "danger" : "primary"} disabled={disabled || selected.enabled !== true}
            onClick={runNow}>
            {deleted.length ? `Delete ${deleted.length} ${deleted.length === 1 ? "memory" : "memories"}…` : `Flag ${flagged.length} for review`}
          </Button>}
          {canRun && <Button kind="ghost" size="sm" disabled={disabled || selected.enabled !== true} onClick={preview}>Refresh preview</Button>}
        </div>

      </section>}
      {(selected || can("list_retention_schedules")) && <section className="cleanup-schedule-context">
          <h4>Automatically runs</h4>
          {!can("list_retention_schedules") ? <p>Schedules are not visible with your current access.</p> : !related.length ? <div className="cleanup-schedule-row"><p>Does not automatically run</p>{selected && canRun && <Button kind="ghost" size="sm" hasIconOnly renderIcon={Play} iconDescription="Run cleanup now" disabled={disabled || selected.enabled !== true} onClick={runNow} />}{selected && can("write_retention_schedule") && onSchedule && <Button kind="ghost" size="sm" hasIconOnly renderIcon={Edit} iconDescription="Set up automatic runs" disabled={disabled} onClick={() => onSchedule(selected.policy_id)} />}</div> : related.map(schedule => <div key={schedule.schedule_id} className="cleanup-schedule-row">
            <p>{schedule.definition?.spec?.suspend === true ? "Does not automatically run. Schedule paused." : selected?.enabled === false ? "Does not automatically run while this rule is off." : cadence(schedule.definition?.spec)}{schedule.definition?.dry_run === true ? " · Preview only" : ""}</p>
            <div className="admin-actions">
              {selected && canRun && <Button kind="ghost" size="sm" hasIconOnly renderIcon={Play} iconDescription="Run cleanup now" disabled={disabled || selected.enabled !== true} onClick={runNow} />}
              {can("write_retention_schedule") && onSchedule && <Button kind="ghost" size="sm" hasIconOnly renderIcon={Edit} iconDescription="Edit schedule" disabled={disabled || !schedule.revision} onClick={() => onSchedule(schedule.definition.policy_id, schedule)} />}
              {can("change_retention_schedule") && <Button kind="danger--ghost" size="sm" hasIconOnly renderIcon={TrashCan} iconDescription="Remove schedule" disabled={disabled || !schedule.revision} onClick={() => onConfirm({ heading: "Remove schedule?", description: "Removes this schedule without deleting memories.", op: "change_retention_schedule", body: { schedule_id: schedule.schedule_id, expected_revision: schedule.revision, action: "delete" } })} />}
            </div>
          </div>)}
      </section>}
    </Column>
  </Grid>;
}
