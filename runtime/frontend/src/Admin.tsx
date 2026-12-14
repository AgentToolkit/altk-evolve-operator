import { useEffect, useState } from "react";
import {
  Tabs,
  TabList,
  Tab,
  TabPanels,
  TabPanel,
  Button,
  Column,
  Grid,
  Modal,
  Select,
  SelectItem,
  TextInput,
} from "@carbon/react";
import { ApiError, type Api, type Capabilities } from "./api";
import { AdminInventory, PolicyEditor } from "./AdminExtras";

import { CleanupRecords, cleanupTime } from "./CleanupRecords";
import { RetentionWorkspace } from "./RetentionWorkspace";
import { MemoryDashboard } from "./MemoryDashboard";
import { AdminStatus } from "./AdminStatus";

type Row = Record<string, any>;
const sections = [
  ["admin_learning_status", "Learning activity"],
  ["admin_list_memories", "Stored memories"],
  ["list_processing_profiles", "Learning configurations"],
  ["protection_status", "Protections"],
  ["list_retention_policies", "Retention policies"],
  ["list_retention_schedules", "Schedules"],
  ["list_retention_jobs", "Scheduled cleanup runs"],
  ["retention_audit", "Cleanup history"],
  ["list_retention_candidates", "Memory cleanup status"],
] as const;
export const hasAdminPanel = (caps: Capabilities) =>
  [
    "list_retention_policies",
    "write_retention_policy",
    "run_retention",
    "list_retention_schedules",
    "write_retention_schedule",
    "change_retention_schedule",
    "list_retention_jobs",
    "read_retention_job",
    "cancel_retention_job",
    "retention_audit",
    "admin_list_memories",
    "admin_list_users",
    "admin_learning_status",
    "admin_read_user_diagnostics",
    "write_instance_memory_preferences",
  ].some((op) => caps.operations.includes(op));
const label = (value: unknown) => (value == null ? "—" : String(value));

// The runtime may have a single client slot. Retry only known read operations.
async function readAdmin(
  api: Api,
  op: string,
  signal: AbortSignal,
): Promise<Row> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await api<Row>(`/actions/${op}`, {}, signal);
    } catch (error) {
      if (
        !(error instanceof ApiError) ||
        error.status !== 503 ||
        attempt >= 2 ||
        signal.aborted
      )
        throw error;
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer);
          reject(signal.reason);
        };
        const timer = setTimeout(
          () => {
            signal.removeEventListener("abort", abort);
            resolve();
          },
          attempt === 0 ? 250 : 750,
        );
        signal.addEventListener("abort", abort, { once: true });
      });
    }
  }
}

function RunReport({ report }: { report: Row }) {
  const [references, setReferences] = useState(false);
  return (
    <div className="admin-report">
      <h3>{report.dry_run ? "Preview result" : "Run result"}</h3>
      <p>
        {report.cancelled ? "Cancelled · " : ""}
        {report.error_count || 0} errors · {report.warning_count || 0} warnings
      </p>
      <dl className="admin-facts">
        {["flagged", "deleted", "skipped"].map((key) => (
          <div key={key}>
            <dt>{report.dry_run ? `Would be ${key}` : key}</dt>
            <dd>
              {Array.isArray(report[key]) ? report[key].length : "Not reported"}
            </dd>
          </div>
        ))}
      </dl>
      <Button kind="ghost" size="sm" aria-expanded={references} onClick={() => setReferences(!references)}>{references ? "Hide record references" : "Show record references"}</Button>
      {references && ["flagged", "deleted", "skipped"].flatMap((key) =>
        (report[key] || []).map((item: Row, i: number) => (
          <p key={`${key}-${i}`}>
            <code>{item.entity_id}</code> · {item.outcome || key} ·{" "}
            {item.reason || item.rule}
          </p>
        )),
      )}
    </div>
  );
}

function CreateRetention({
  api,
  capabilities,
  policies,
  preferredPolicyId,
  onSaved,
  disabled,
  request,
  onClose,
}: {
  api: Api;
  capabilities: Capabilities;
  policies: Row[];
  preferredPolicyId?: string;
  onSaved: (policyId?: string) => void;
  disabled: boolean;
  request: { kind: string; policyId?: string; schedule?: Row };
  onClose: () => void;
}) {
  const existing = request.schedule;
  const existingSpec = existing?.definition?.spec;
  const clock = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-7])$/.exec(existingSpec?.schedule || "");
  const zone = existingSpec?.timeZone || "Etc/UTC";
  const [kind, setKind] = useState(request.kind),
    [id, setId] = useState(existing?.schedule_id || `${request.kind === "policy" ? "cleanup" : "schedule"}-${crypto.randomUUID()}`),
    [name, setName] = useState(""),
    [days, setDays] = useState("90"),
    [action, setAction] = useState("flag"),
    [memoryType, setMemoryType] = useState("memories"),
    [policy, setPolicy] = useState(request.policyId || preferredPolicyId || policies[0]?.policy_id || ""),
    [frequency, setFrequency] = useState(existing ? clock ? clock[3] === "*" ? "daily" : "weekly" : "" : "daily"),
    [time, setTime] = useState(clock ? `${clock[2].padStart(2, "0")}:${clock[1].padStart(2, "0")}` : "02:00"),
    [weekday, setWeekday] = useState(clock && clock[3] !== "*" ? String(+clock[3] % 7) : "1"),
    [mode, setMode] = useState(existing?.definition?.dry_run === false ? "apply" : "preview");
  const [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  const canPolicy = capabilities.operations.includes("write_retention_policy");
  const canSchedule = capabilities.operations.includes(
    "write_retention_schedule",
  );
  const isPolicy = canPolicy && (kind === "policy" || !canSchedule);
  if (!canPolicy && !canSchedule) return null;
  return (
    <Modal open passiveModal size="sm" modalHeading={isPolicy ? "New cleanup rule" : existing ? "Edit schedule" : "Automatic runs"} onRequestClose={() => !busy && onClose()}>
            <form
              className="admin-form cleanup-create-form"
              onSubmit={async (e) => {
                e.preventDefault();
                if (busy || disabled) return;
                setBusy(true);
                setError("");
                setNotice("");
                try {
                  if (isPolicy && policies.some((p) => p.policy_id === id))
                    throw new Error(
                      "A policy with this ID is already listed. Choose a new ID.",
                    );
                  const op = isPolicy
                    ? "write_retention_policy"
                    : "write_retention_schedule";
                  const body = isPolicy
                    ? {
                        policy_id: id,
                        name,
                        enabled: true,
                        policy: {
                          rules: (memoryType === "memories" ? ["fact", "guideline"] : [memoryType]).map(entity_type => ({
                            name: `age-limit-${entity_type}`, max_age_days: Number(days), action, entity_type,
                          })),
                        },
                      }
                    : {
                        schedule_id: id,
                        policy_id: policy,
                        expected_revision: existing?.revision || 0,
                        dry_run: mode === "preview",
                        spec: {
                          ...existingSpec,
                          schedule: `${Number(time.split(":")[1])} ${Number(time.split(":")[0])} * * ${frequency === "weekly" ? weekday : "*"}`,
                          timeZone: zone,
                          suspend: false,
                          concurrencyPolicy: "Forbid",
                        },
                      };
                  const result = await api<Row>(`/actions/${op}`, body);
                  if (
                    isPolicy
                      ? result.policy_id !== id
                      : result.schedule_id !== id
                  )
                    throw new Error(
                      "Configuration save was not confirmed. Refresh before retrying.",
                    );
                  setNotice(
                    isPolicy
                      ? "Rule saved. Preview its effect before applying it."
                      : "Schedule saved. It runs automatically while the rule is on.",
                  );
                  setKind("");
                  onSaved(isPolicy ? id : undefined);
                  setId("");
                  onClose();
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {isPolicy ? (
                <>
                  <TextInput
                    id="policy-name"
                    labelText="Rule name"
                    required
                    maxLength={200}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                  <div className="cleanup-rule-sentence">
                    <Select id="policy-action" labelText="Action" value={action} onChange={e => setAction(e.target.value)}>
                      <SelectItem value="flag" text="Flag for review" />
                      <SelectItem value="delete" text="Permanently delete" />
                    </Select>
                    <Select id="policy-type" labelText="Memory type" value={memoryType} onChange={e => setMemoryType(e.target.value)}>
                      <SelectItem value="memories" text="Facts and guidelines" />
                      <SelectItem value="fact" text="Facts" />
                      <SelectItem value="guideline" text="Guidelines" />
                    </Select>
                    <TextInput id="policy-age" labelText="Older than (days)" type="number" min={0} step={1} required value={days} onChange={e => setDays(e.target.value)} />
                  </div>
                  <p>{action === "flag" ? "Flagged memories stay available to agents." : "Deletion is permanent."} Saving only creates the rule. Automatic runs stay off.</p>
                </>
              ) : (
                <>
                  <Select
                    id="schedule-policy"
                    labelText="Cleanup rule"
                    required
                    value={policy}
                    onChange={(e) => setPolicy(e.target.value)}
                  >
                    <SelectItem value="" text="Choose a cleanup rule" />
                    {policies.map((p) => (
                      <SelectItem
                        key={p.policy_id}
                        value={p.policy_id}
                        text={p.name || p.policy_id}
                      />
                    ))}
                  </Select>
                  <Select
                    id="schedule-frequency"
                    required
                    labelText="Repeat"
                    value={frequency}
                    onChange={(e) => setFrequency(e.target.value)}
                  >
                    {!frequency && <SelectItem value="" text="Choose a new repeat pattern" />}
                    <SelectItem value="daily" text="Every day" />
                    <SelectItem value="weekly" text="Every week" />
                  </Select>
                  {frequency === "weekly" && (
                    <Select
                      id="schedule-weekday"
                      labelText="Day"
                      value={weekday}
                      onChange={(e) => setWeekday(e.target.value)}
                    >
                      {[
                        "Sunday",
                        "Monday",
                        "Tuesday",
                        "Wednesday",
                        "Thursday",
                        "Friday",
                        "Saturday",
                      ].map((day, i) => (
                        <SelectItem key={day} value={String(i)} text={day} />
                      ))}
                    </Select>
                  )}
                  <TextInput
                    id="schedule-time"
                    labelText={`Time (${zone === "Etc/UTC" ? "UTC" : zone})`}
                    type="time"
                    required
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                  />
                  <p>
                    All scheduled times use {zone === "Etc/UTC" ? "UTC" : zone}.{" "}
                    {(() => {
                      if (zone !== "Etc/UTC" && zone !== "UTC") return "";
                      const d = new Date();
                      const [h, m] = time.split(":").map(Number);
                      if (!Number.isFinite(h) || !Number.isFinite(m)) return "";
                      d.setUTCHours(h, m, 0, 0);
                      return `Today, that is ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", timeZoneName: "short" })} on your computer. Local time can change with daylight saving.`;
                    })()}
                  </p>
                  <Select
                    id="schedule-mode"
                    labelText="Run mode"
                    value={mode}
                    onChange={(e) => setMode(e.target.value)}
                  >
                    <SelectItem value="preview" text="Preview only" />
                    <SelectItem value="apply" text="Apply cleanup rule" />
                  </Select>
                  <p>
                    This schedule runs while the rule is on. Runs will not overlap.
                  </p>
                </>
              )}
              {error && (
                <p role="alert" className="error">
                  {error}
                </p>
              )}
              {notice && <p role="status">{notice}</p>}
              <Button type="submit" disabled={busy || disabled}>
                {busy
                  ? "Saving…"
                  : isPolicy
                    ? "Save rule"
                    : "Save schedule"}
              </Button>
              <Button
                type="button"
                kind="ghost"
                disabled={busy || disabled}
                onClick={onClose}
              >
                {existing ? "Cancel" : "Cancel creation"}
              </Button>
            </form>
    </Modal>
  );
}

function LearningSettings({ api, records, loading, error, canRead }: {
  api: Api; records?: Row[]; loading: boolean; error?: string;
  canRead: boolean;
}) {
  const [details, setDetails] = useState<Record<string, Row>>({});
  const [failures, setFailures] = useState<Record<string, string>>({});
  useEffect(() => {
    setDetails({}); setFailures({});
    if (loading || !canRead || !records) return;
    const controller = new AbortController();
    void (async () => {
      for (const row of records) {
        try {
          const result = await api<Row>("/actions/read_processing_profile", { profile_id: row.profile_id, revision: row.revision }, controller.signal);
          if (controller.signal.aborted) return;
          setDetails(old => ({ ...old, [row.profile_id]: result }));
        } catch {
          if (controller.signal.aborted) return;
          setFailures(old => ({ ...old, [row.profile_id]: "Couldn’t load learning settings. Refresh to try again." }));
        }
      }
    })();
    return () => controller.abort();
  }, [api, records, loading, canRead]);
  return <section aria-label="Learning configuration">
    <h2>Learning</h2>
    {error ? <p role="alert">{error}</p> : loading ? <p role="status">Loading learning settings…</p> : !records?.length ? <p>No learning configurations available.</p> :
      <ul className="status-learning-list">{records.map(row => {
        const detail = details[row.profile_id];
        const processors: Row[] = detail?.manifest?.processors || detail?.definition?.processors || [];
        const facts = processors.find(p => p.id === "facts");
        const guidelines = processors.find(p => p.id === "guidelines");
        const model = facts?.config?.model || "Deployment default";
        const guidelineModel = guidelines?.config?.guidelines_model || guidelines?.config?.model;
        return <li key={row.profile_id}><div className="learning-configuration-summary">
          {records.length > 1 && <h3>{row.name || row.profile_id}</h3>}
          {failures[row.profile_id] ? <p role="alert">{failures[row.profile_id]}</p> : detail ? <>
            <p>{facts ? "Facts and preferences" : "Fact learning is missing"}</p>
            <p className="learning-guidelines-state">{guidelines ? "Guidelines enabled" : "Guidelines disabled"}</p>
            <p className="configuration-model">Model: {model}</p>
            {guidelineModel && guidelineModel !== model && <p className="configuration-model">Guideline model: {guidelineModel}</p>}
            {!facts && <p role="alert">Ask your service operator to restore fact learning.</p>}
          </> : <p>{canRead ? "Loading learning settings…" : "Learning settings are managed by your application."}</p>}
        </div></li>;
      })}</ul>}
  </section>;
}

export function Admin({
  panel: routePanel,
  onPanelChange,
  api,
  capabilities,
  onMemoryChanged,
}: {
  panel?: number;
  onPanelChange?: (index: number) => void;
  api: Api;
  capabilities: Capabilities;
  onMemoryChanged: () => void;
}) {
  const [localPanel, setLocalPanel] = useState(0);
  const panel = routePanel ?? localPanel;
  const setPanel = onPanelChange ?? setLocalPanel;
  const [selectedOwner, setSelectedOwner] = useState("");
  const [configuration, setConfiguration] = useState("retention");
  const [preferredPolicyId, setPreferredPolicyId] = useState("");
  const [reportFingerprint, setReportFingerprint] = useState("");
  const [reportPolicyId, setReportPolicyId] = useState<string | null>(null);
  const [createRetention, setCreateRetention] = useState<{kind: string; policyId?: string; schedule?: Row} | null>(null);
  const [editPolicy, setEditPolicy] = useState<Row | null>(null);
  const [job, setJob] = useState<Row | null>(null);
  const [collection, setCollection] = useState<Row | null>(null);
  const [data, setData] = useState<Record<string, Row>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [selectedConversation, setSelectedConversation] = useState("");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [report, setReport] = useState<Row | null>(null);
  const [pending, setPending] = useState<{
    heading: string;
    description: string;
    op: string;
    body: Row;
  } | null>(null);
  const can = (op: string) => capabilities.operations.includes(op);
  useEffect(() => {
    const controller = new AbortController();
    setData({});
    setErrors({});
    setLoading(true);
    void (async () => {
      for (const [op] of sections) {
        if (controller.signal.aborted) return;
        if (!capabilities.operations.includes(op)) continue;
        try {
          const value = await readAdmin(api, op, controller.signal);
          if (controller.signal.aborted) return;
          setData((old) => ({ ...old, [op]: value }));
        } catch (error) {
          if (controller.signal.aborted) return;
          setErrors((old) => ({ ...old, [op]: (error as Error).message }));
        }
      }
      if (!controller.signal.aborted) setLoading(false);
    })();
    return () => controller.abort();
  }, [api, capabilities, revision]);
  async function perform(op: string, body: Row) {
    if (busy || loading) return;
    setBusy(true);
    const requestFingerprint = JSON.stringify(data.list_retention_policies?.items?.find((p: Row) => p.policy_id === body.policy_id));
    if (op === "run_retention") {
      setReport(null);
      setReportPolicyId(null);
      setReportFingerprint("");
    }
    setActionError("");
    setNotice("");
    try {
      const result = await api<Row>(`/actions/${op}`, body);
      if (op === "read_retention_job") setJob(result);
      if (["mark_retention", "sweep_retention"].includes(op))
        setCollection(result);
      if (
        [
          "mark_retention",
          "sweep_retention",
          "write_retention_policy",
          "delete_retention_policy",
          "cancel_retention_job",
          "recover_retention_job",
        ].includes(op)
      ) {
        if (op === "cancel_retention_job" && !result.cancellation_requested)
          throw new Error("Job was not cancellable. Refresh its status.");
        if (op === "recover_retention_job" && !result.acknowledged)
          throw new Error("Job was not acknowledged. Refresh its status.");
        if (op === "write_retention_policy") {
          if (result.policy_id !== body.policy_id || result.enabled !== body.enabled)
            throw new Error("Rule change was not confirmed. Refresh before retrying.");
          setReport(null);
          setReportPolicyId(null);
          setReportFingerprint("");
        }
        setNotice("Change confirmed.");
        setLoading(true);
        setRevision((n) => n + 1);
        onMemoryChanged();
      }
      if (op === "run_retention") {
        if (result.dry_run !== body.dry_run || !Array.isArray(result.deleted))
          throw new Error(
            "Retention result was not confirmed. Refresh activity before retrying.",
          );
        setReport(result);
        setReportPolicyId(body.policy_id);
        setReportFingerprint(requestFingerprint);
        if (!body.dry_run) {
          onMemoryChanged();
          setLoading(true);
          setRevision((n) => n + 1);
        }
      }
      if (op === "change_retention_schedule") {
        if (
          body.action === "delete" ? result.deleted !== true : !result.revision
        )
          throw new Error(
            "Schedule change was not confirmed. Refresh before retrying.",
          );
        setNotice(
          `Schedule ${body.action === "delete" ? "deleted" : body.action === "start" ? "started" : "stopped"}.`,
        );
        setLoading(true);
        setRevision((n) => n + 1);
      }
      setPending(null);
    } catch (error) {
      const cleanupWrite = ["mark_retention", "sweep_retention"].includes(op) || (op === "run_retention" && body.dry_run === false);
      const uncertainResult = !(error instanceof ApiError) || (error.status >= 500 && error.status !== 503) || error.status === 0;
      if (cleanupWrite && uncertainResult) {
        setActionError("Cleanup did not return a confirmed result. Some memories may already have changed. Review the recorded outcomes below before running a fresh preview.");
        setPending(null);
        setConfiguration("activity");
        onMemoryChanged();
        setLoading(true);
        setRevision(n => n + 1);
      } else {
        setActionError((error as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }
  const renderSections = (selected: string[]) =>
    sections
      .filter(([op]) => can(op) && selected.includes(op))
      .map(([op, heading]) => (
        <Grid key={op} className="admin-group">
          <Column sm={4} md={8} lg={16}>
            <h2>{heading}</h2>
            {errors[op] ? (
              <p role="alert" className="error">
                {errors[op]}
              </p>
            ) : !data[op] ? (
              <p role="status">Loading {heading.toLowerCase()}…</p>
            ) : (
              <>
                {op === "protection_status" ? (
                  <>
                    <p>Additional safeguards are configured when this service is deployed.</p>
                    {data[op].plugins?.length ? (
                      <ul>
                        {data[op].plugins.map((plugin: Row) => (
                          <li key={plugin.name}>
                            <strong>{plugin.name}</strong> ·{" "}
                            {(plugin.hooks || []).join(", ")} · On error:{" "}
                            {label(plugin.on_error)}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>
                        No additional safeguards configured.
                      </p>
                    )}
                  </>
                ) : !(data[op].items || []).length ? (
                  <p>
                    {op === "list_retention_jobs"
                      ? "No scheduled runs recorded. Manual cleanup appears in Cleanup history below."
                      : op === "retention_audit" ? "No memory changes recorded. Preview runs do not change memories." : `No ${heading.toLowerCase()} reported.`}
                  </p>
                ) : (
                  <div
                    className="table-scroll"
                    role="region"
                    aria-label={heading}
                    tabIndex={0}
                  >
                    {op === "list_retention_jobs" && (
                      <table className="admin-jobs">
                        <thead>
                          <tr>
                            <th>Run</th>
                            <th>Cleanup rule</th>
                            <th>Status</th>
                            <th>Updated</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data[op].items.map((row: Row) => (
                            <tr key={row.job_id}>
                              <td>
                                {row.definition?.dry_run
                                  ? "Scheduled preview"
                                  : "Scheduled cleanup"}
                              </td>
                              <td>
                                {data.list_retention_policies?.items?.find(
                                  (p: Row) =>
                                    p.policy_id === row.definition?.policy_id,
                                )?.name || "Rule name unavailable"}
                              </td>
                              <td>{({queued:"Waiting",running:"Running",succeeded:"Completed",completed:"Completed",failed:"Failed",cancelled:"Cancelled",cancelling:"Stopping",interrupted:"Interrupted"} as Row)[row.status] || row.status}</td>
                              <td>
                                {cleanupTime(
                                  row.finished_at ||
                                    row.scheduled_at ||
                                    row.created_at,
                                )}
                                {can("read_retention_job") && (
                                  <Button
                                    size="sm"
                                    kind="ghost"
                                    disabled={busy || loading}
                                    onClick={() =>
                                      perform("read_retention_job", {
                                        job_id: row.job_id,
                                      })
                                    }
                                  >
                                    View run details
                                  </Button>
                                )}
                                {can("cancel_retention_job") &&
                                  ["queued", "running"].includes(
                                    row.status,
                                  ) && (
                                    <Button
                                      size="sm"
                                      kind="danger--ghost"
                                      disabled={busy || loading}
                                      onClick={() =>
                                        setPending({
                                          heading: "Cancel retention job?",
                                          description:
                                            "Already committed changes remain. Changes already made are not undone.",
                                          op: "cancel_retention_job",
                                          body: { job_id: row.job_id },
                                        })
                                      }
                                    >
                                      Cancel run
                                    </Button>
                                  )}
                                {can("recover_retention_job") &&
                                  ["running", "cancelling"].includes(
                                    row.status,
                                  ) && (
                                    <Button
                                      size="sm"
                                      kind="danger--ghost"
                                      disabled={busy || loading}
                                      onClick={() =>
                                        setPending({
                                          heading:
                                            "Confirm the owning worker has stopped",
                                          description:
                                            "Only acknowledge after independently stopping or fencing the worker. Partial changes may exist. This does not retry or undo the job.",
                                          op: "recover_retention_job",
                                          body: {
                                            job_id: row.job_id,
                                            worker_stopped: true,
                                          },
                                        })
                                      }
                                    >
                                      Confirm worker stopped
                                    </Button>
                                  )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {["list_retention_candidates", "retention_audit"].includes(
                      op,
                    ) && (
                      <CleanupRecords
                        items={data[op].items}
                        policies={data.list_retention_policies?.items || []}
                        candidates={op === "list_retention_candidates"}
                      />
                    )}
                  </div>
                )}

              </>
            )}
          </Column>
        </Grid>
      ));
  return (
    <section className="admin" aria-label="Memory administration">
      <Grid className="admin-page-heading">
        <Column sm={4} md={8} lg={16}>
          <div className="context">
            <div>
              <h1>Administration</h1>

            </div>
            <Button
              kind="ghost"
              size="sm"
              aria-label="Refresh administration"
              disabled={busy || loading}
              onClick={() => {
                setLoading(true);
                setRevision((n) => n + 1);
              }}
            >
              Refresh
            </Button>
          </div>
          {notice && <p role="status">{notice}</p>}
          {actionError && !pending && (
            <p role="alert" className="error">
              {actionError}
            </p>
          )}
        </Column>
      </Grid>
      <Tabs
        selectedIndex={panel}
        onChange={({ selectedIndex }) => setPanel(selectedIndex)}
      >
        <TabList
          className="admin-tabs"
          aria-label="Memory administration"
          contained
        >
          <Tab>Status</Tab>
          <Tab
            disabled={!can("admin_list_memories") && !can("admin_list_users")}
          >
            Memories
          </Tab>
          <Tab>Keep &amp; remove memories</Tab>
        </TabList>
        <TabPanels>
          <TabPanel className="admin-panel">
            <AdminStatus
              api={api}
              capabilities={capabilities}
              data={data}
              errors={errors}
              loading={loading}
              onHelp={(owner = "", conversation = "") => {
                setSelectedOwner(owner);
                setSelectedConversation(conversation);
                setPanel(1);
              }}
              onHistory={() => {
                setConfiguration("activity");
                setPanel(2);
              }}
              configuration={<>
            {panel === 0 && can("list_processing_profiles") && <Column sm={4} md={4} lg={6}><LearningSettings api={api} records={data.list_processing_profiles?.items} loading={loading} error={errors.list_processing_profiles} canRead={can("read_processing_profile")} /></Column>}
            {can("protection_status") && <Column sm={4} md={4} lg={6}><section aria-label="Protection configuration">
              <h2>Protections</h2>
              {errors.protection_status ? <p role="alert">Couldn’t check protections. Refresh to try again.</p> : !data.protection_status ? <p role="status">Loading protections…</p> : <dl className="effective-settings">
                {[{hook:"memory_pre_write", title:"Before saving"}, {hook:"llm_pre_call", title:"Before sending"}].map(stage => {
                  const plugins: Row[] = (data.protection_status.plugins || []).filter((p: Row) => p.hooks?.includes(stage.hook));
                  return <div key={stage.hook}><dt>{stage.title}</dt><dd>{plugins.length ? plugins.map(p => p.display_name || p.name).join(" · ") : "Not configured"}</dd></div>;
                })}
              </dl>}
            </section></Column>}
                {(can("list_processing_profiles") || can("protection_status")) && <Column sm={4} md={8} lg={16}><p className="configuration-owner">Learning and protections are managed by your service operator.</p></Column>}
              </>}
            />

          </TabPanel>
          <TabPanel className="admin-panel">
            {panel === 1 &&
              !loading &&
              (can("admin_list_users") && can("admin_read_user_diagnostics") ? (
                <MemoryDashboard
                  api={api}
                  inventory={data.admin_list_memories}
                  initialOwner={selectedOwner}
                  initialConversation={selectedConversation}
                  onConfigure={() => setPanel(0)}
                />
              ) : (
                <AdminInventory api={api} initialOwner={selectedOwner} />
              ))}
          </TabPanel>
          <TabPanel className="admin-panel">
            <Grid className="admin-config-selector">
              <Column sm={4} md={8} lg={16}>
                <div
                  className="admin-actions"
                  aria-label="Configuration sections"
                >
                  <Button
                    kind="ghost"
                    className="configuration-choice"
                    aria-pressed={configuration === "retention"}
                    onClick={() => setConfiguration("retention")}
                  >
                    Cleanup rules
                  </Button>
                  <Button
                    kind="ghost"
                    className="configuration-choice"
                    aria-pressed={configuration === "activity"}
                    onClick={() => setConfiguration("activity")}
                  >
                    Cleanup history
                  </Button>

                </div>
              </Column>
            </Grid>
            {configuration === "retention" ? (
              <>
                {errors.list_retention_policies && (
                  <p role="alert">{errors.list_retention_policies}</p>
                )}
                {errors.list_retention_schedules && (
                  <p role="alert">
                    Schedules could not be loaded:{" "}
                    {errors.list_retention_schedules}
                  </p>
                )}
                {panel === 2 && !errors.list_retention_policies &&
                  !errors.list_retention_schedules && (
                    <RetentionWorkspace
                      onCreate={() => setCreateRetention({kind: "policy"})}
                      onSchedule={(policyId, schedule) => setCreateRetention({kind: "schedule", policyId, schedule})}
                      memories={data.admin_list_memories?.items || []}
                      preferredPolicyId={preferredPolicyId}
                      onSelect={setPreferredPolicyId}
                      policies={data.list_retention_policies?.items || []}
                      schedules={data.list_retention_schedules?.items || []}
                      capabilities={capabilities}
                      busy={busy}
                      loading={loading}
                      onAction={perform}
                      onConfirm={setPending}
                      onEdit={setEditPolicy}
                      report={report}
                      reportPolicyId={reportPolicyId}
                      reportFingerprint={reportFingerprint}
                    />
                  )}
                {createRetention && <CreateRetention
                  request={createRetention}
                  onClose={() => setCreateRetention(null)}
                  preferredPolicyId={preferredPolicyId}
                  api={api}
                  capabilities={capabilities}
                  policies={data.list_retention_policies?.items || []}
                  disabled={busy || loading}
                  onSaved={(policyId) => {
                    setNotice(policyId ? "Rule saved." : "Schedule saved. It runs automatically while the rule is on.");
                    if (policyId) setPreferredPolicyId(policyId);
                    setReport(null);
                    setLoading(true);
                    setRevision((n) => n + 1);
                  }}
                />}
              </>
            ) : configuration === "activity" ? (
              <>
                {!loading &&
                [
                  "list_retention_candidates",
                  "list_retention_jobs",
                  "retention_audit",
                ].some(can) &&
                [
                  "list_retention_candidates",
                  "list_retention_jobs",
                  "retention_audit",
                ]
                  .filter(can)
                  .every(
                    (op) =>
                      data[op] && !errors[op] && !(data[op].items || []).length,
                  ) ? (
                  <Grid className="admin-empty">
                    <Column sm={4} md={8} lg={16}>
                      <h2>No memory changes or scheduled runs yet</h2>
                      <p>
                        Completed runs and memories flagged for review will
                        appear here.
                      </p>
                      <Button
                        kind="tertiary"
                        onClick={() => {
                          setConfiguration("retention");
                          setPanel(2);
                        }}
                      >
                        Review what to keep
                      </Button>
                    </Column>
                  </Grid>
                ) : (
                  renderSections([
                    "list_retention_candidates",
                    "list_retention_jobs",
                    "retention_audit",
                  ])
                )}
              </>
            ) : null}
          </TabPanel>
        </TabPanels>
      </Tabs>
      {collection && panel === 2 && configuration === "activity" && (
        <section className="admin-extra" role="status">
          <h2>Collection result</h2>
          <p>
            {Object.entries(collection)
              .filter(([, v]) => typeof v === "number")
              .map(([k, v]) => `${k}: ${v}`)
              .join(" · ") ||
              "Collection completed. Review candidates and activity for outcomes."}
          </p>
        </section>
      )}

      {job && panel === 2 && configuration === "activity" && (
        <section className="admin-extra">
          <h2>Scheduled run details</h2>
          <p>{data.list_retention_policies?.items?.find((p: Row) => p.policy_id === job.definition?.policy_id)?.name || "Rule name unavailable"} · {({succeeded:"Completed",completed:"Completed",failed:"Failed",running:"Running",queued:"Waiting",cancelled:"Cancelled"} as Row)[job.status] || job.status}</p>
          {job.error && <p>{job.error}</p>}
          {job.run?.report && <RunReport report={job.run.report} />}
        </section>
      )}
      {editPolicy && (
        <PolicyEditor
          record={editPolicy}
          api={api}
          onClose={() => setEditPolicy(null)}
          onSaved={() => {
            setReport(null);
            setLoading(true);
            setRevision((n) => n + 1);
          }}
        />
      )}
      <Modal
        open={!!pending}
        danger={pending?.op !== "run_retention" || !!report?.deleted?.length}
        modalHeading={pending?.heading || "Confirm change"}
        primaryButtonText={
          busy
            ? "Applying…"
            : pending?.op === "change_retention_schedule"
              ? `${pending.body.action === "start" ? "Start" : pending.body.action === "stop" ? "Stop" : "Delete"} automatic cleanup`
              : "Confirm"
        }
        secondaryButtonText="Cancel"
        primaryButtonDisabled={busy}
        onRequestClose={() => {
          if (!busy) setPending(null);
        }}
        onRequestSubmit={() => {
          if (pending) perform(pending.op, pending.body);
        }}
      >
        <p>{pending?.description}</p>
        {pending && actionError && (
          <p role="alert" className="error">
            {actionError}
          </p>
        )}
      </Modal>
    </section>
  );
}
