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
import { AdminInventory, PolicyEditor, ProfileEditor } from "./AdminExtras";

import { CleanupRecords, cleanupTime } from "./CleanupRecords";
import { RetentionWorkspace } from "./RetentionWorkspace";
import { MemoryDashboard } from "./MemoryDashboard";
import { AdminStatus } from "./AdminStatus";

type Row = Record<string, any>;
const sections = [
  ["admin_learning_status", "Learning activity"],
  ["admin_list_memories", "Stored memories"],
  ["list_processing_profiles", "Processing profiles"],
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
}: {
  api: Api;
  capabilities: Capabilities;
  policies: Row[];
  preferredPolicyId?: string;
  onSaved: (policyId?: string) => void;
  disabled: boolean;
}) {
  const [kind, setKind] = useState(""),
    [id, setId] = useState(""),
    [name, setName] = useState(""),
    [days, setDays] = useState("90"),
    [action, setAction] = useState("flag"),
    [policy, setPolicy] = useState(""),
    [frequency, setFrequency] = useState("daily"),
    [time, setTime] = useState("02:00"),
    [weekday, setWeekday] = useState("1"),
    [mode, setMode] = useState("preview");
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
    <Grid className="admin-group">
      <Column sm={4} md={8} lg={16}>
        <h2>
          {policies.length ? "Add a cleanup rule" : "Start with a cleanup rule"}
        </h2>
        <div className="admin-actions">
          {canPolicy && (
            <Button
              kind="tertiary"
              disabled={busy || disabled}
              aria-pressed={kind === "policy"}
              onClick={() => {
                setKind("policy");
                setId(`cleanup-${crypto.randomUUID()}`);
                setError("");
                setNotice("");
              }}
            >
              Create cleanup rule
            </Button>
          )}
          {canSchedule && policies.length > 0 && (
            <Button
              kind="tertiary"
              disabled={busy || disabled}
              aria-pressed={kind === "schedule"}
              onClick={() => {
                setKind("schedule");
                setPolicy(policies.some(p => p.policy_id === preferredPolicyId) ? preferredPolicyId! : policies[0]?.policy_id || "");
                setId(`schedule-${crypto.randomUUID()}`);
                setError("");
                setNotice("");
              }}
            >
              Set up automatic runs
            </Button>
          )}
        </div>
        {notice && !kind && <p role="status">{notice}</p>}
        {kind && (
          <section aria-label={isPolicy ? "Create policy" : "Create schedule"}>
            <h3>{isPolicy ? "New cleanup rule" : "Automatic cleanup"}</h3>
            <form
              className="admin-form"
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
                          rules: [
                            {
                              name: "age-limit",
                              max_age_days: Number(days),
                              action,
                            },
                          ],
                        },
                      }
                    : {
                        schedule_id: id,
                        policy_id: policy,
                        expected_revision: 0,
                        dry_run: mode === "preview",
                        spec: {
                          schedule: `${Number(time.split(":")[1])} ${Number(time.split(":")[0])} * * ${frequency === "weekly" ? weekday : "*"}`,
                          timeZone: "Etc/UTC",
                          suspend: true,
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
                      : "Schedule saved in stopped state. Start it when ready.",
                  );
                  setKind("");
                  onSaved(isPolicy ? id : undefined);
                  setId("");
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
                  <TextInput
                    id="policy-age"
                    labelText="Older than (days)"
                    type="number"
                    min={0}
                    step={1}
                    required
                    value={days}
                    onChange={(e) => setDays(e.target.value)}
                  />
                  <Select
                    id="policy-action"
                    labelText="What should happen?"
                    value={action}
                    onChange={(e) => setAction(e.target.value)}
                  >
                    <SelectItem value="flag" text="Flag for review" />
                    <SelectItem value="delete" text="Permanently delete" />
                  </Select>
                  <p>
                    Memories created more than {days || "…"} days ago will be{" "}
                    {action === "delete"
                      ? "permanently deleted"
                      : "marked for review and kept"}{" "}
                    when this rule runs. This applies to all users and all
                    memory types in this shared memory store. Age is measured
                    from creation, not last use. Saving changes no memories;
                    preview comes next.
                  </p>
                  {action === "flag" && (
                    <p>
                      Review flags do not stop agents from using memories or
                      delete them later. See the records in Cleanup history. To
                      remove them, change the action to permanently delete and
                      preview again.
                    </p>
                  )}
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
                    labelText="Repeat"
                    value={frequency}
                    onChange={(e) => setFrequency(e.target.value)}
                  >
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
                    labelText="Time (UTC)"
                    type="time"
                    required
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                  />
                  <p>
                    All scheduled times use UTC.{" "}
                    {(() => {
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
                    The schedule stays off until you start it. Runs will not
                    overlap.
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
                    : "Save automatic run"}
              </Button>
              <Button
                type="button"
                kind="ghost"
                disabled={busy || disabled}
                onClick={() => setKind("")}
              >
                Cancel creation
              </Button>
            </form>
          </section>
        )}
      </Column>
    </Grid>
  );
}

export function Admin({
  api,
  capabilities,
  onMemoryChanged,
}: {
  api: Api;
  capabilities: Capabilities;
  onMemoryChanged: () => void;
}) {
  const [panel, setPanel] = useState(0);
  const [selectedOwner, setSelectedOwner] = useState("");
  const [configuration, setConfiguration] = useState("retention");
  const [preferredPolicyId, setPreferredPolicyId] = useState("");
  const [reportPolicyId, setReportPolicyId] = useState<string | null>(null);
  const [editPolicy, setEditPolicy] = useState<Row | null>(null);
  const [editProfile, setEditProfile] = useState<Row | null>(null);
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
  const [profile, setProfile] = useState<Row | null>(null);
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
    if (op === "run_retention") {
      setReport(null);
      setReportPolicyId(null);
    }
    setActionError("");
    setNotice("");
    try {
      const result = await api<Row>(`/actions/${op}`, body);
      if (op === "read_processing_profile") setProfile(result);
      if (op === "read_retention_job") setJob(result);
      if (["mark_retention", "sweep_retention"].includes(op))
        setCollection(result);
      if (
        [
          "mark_retention",
          "sweep_retention",
          "delete_retention_policy",
          "cancel_retention_job",
          "recover_retention_job",
        ].includes(op)
      ) {
        if (op === "cancel_retention_job" && !result.cancellation_requested)
          throw new Error("Job was not cancellable. Refresh its status.");
        if (op === "recover_retention_job" && !result.acknowledged)
          throw new Error("Job was not acknowledged. Refresh its status.");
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
                    <p>Changes are managed in deployment configuration.</p>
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
                        No additional automatic exclusion rules are configured.
                        Cleanup still requires its matching conditions and
                        deletion confirmation.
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
                    {op === "list_processing_profiles" && (
                      <table className="admin-profiles">
                        <thead>
                          <tr>
                            <th>Profile</th>
                            <th>Version</th>
                            <th>Source</th>
                            <th>Details</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data[op].items.map((row: Row) => (
                            <tr key={row.profile_id}>
                              <td data-label="Profile">{row.profile_id}</td>
                              <td data-label="Version">{row.revision}</td>
                              <td data-label="Source">{row.ownership}</td>
                              <td data-label="Details">
                                {can("read_processing_profile") && (
                                  <Button
                                    kind="ghost"
                                    size="sm"
                                    disabled={busy || loading}
                                    onClick={() =>
                                      perform("read_processing_profile", {
                                        profile_id: row.profile_id,
                                        revision: row.revision,
                                      })
                                    }
                                  >
                                    Inspect {row.profile_id}
                                  </Button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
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
                {op === "list_processing_profiles" && profile && (
                  <div className="admin-report">
                    <h3>
                      {profile.profile_id} · Revision {profile.revision}
                    </h3>
                    {profile.editable && can("write_processing_profile") && (
                      <Button
                        kind="tertiary"
                        disabled={busy || loading}
                        onClick={() => setEditProfile(profile)}
                      >
                        Edit profile
                      </Button>
                    )}
                    <table>
                      <thead>
                        <tr>
                          <th>Processor</th>
                          <th>Plugin</th>
                          <th>Model</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(profile.manifest?.processors || []).map((p: Row) => (
                          <tr key={p.id}>
                            <td>{p.id}</td>
                            <td>{p.plugin}</td>
                            <td>
                              {p.config?.model ||
                                p.config?.guidelines_model ||
                                "Default"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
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
              <p>Memory for this application.</p>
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
                  <Button
                    kind="ghost"
                    className="configuration-choice"
                    aria-pressed={configuration === "learning"}
                    onClick={() => setConfiguration("learning")}
                  >
                    Processing settings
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
                {!errors.list_retention_policies &&
                  !errors.list_retention_schedules && (
                    <RetentionWorkspace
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
                    />
                  )}
                <CreateRetention
                  preferredPolicyId={preferredPolicyId}
                  api={api}
                  capabilities={capabilities}
                  policies={data.list_retention_policies?.items || []}
                  disabled={busy || loading}
                  onSaved={(policyId) => {
                    if (policyId) setPreferredPolicyId(policyId);
                    setReport(null);
                    setLoading(true);
                    setRevision((n) => n + 1);
                  }}
                />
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
            ) : (
              <>
                <Grid>
                  <Column sm={4} md={8} lg={16}>
                    <p>
                      These are available processing profiles. This view does
                      not report the application's selected profile or when it
                      sends conversations for learning. Ask the application
                      maintainer to check those settings in the agent
                      integration.
                    </p>
                  </Column>
                </Grid>
                {renderSections([
                  "list_processing_profiles",
                  "protection_status",
                ])}
              </>
            )}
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
      {editProfile && (
        <ProfileEditor
          record={editProfile}
          api={api}
          onClose={() => setEditProfile(null)}
          onSaved={() => {
            setProfile(null);
            setLoading(true);
            setRevision((n) => n + 1);
          }}
        />
      )}
      <Modal
        open={!!pending}
        danger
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
