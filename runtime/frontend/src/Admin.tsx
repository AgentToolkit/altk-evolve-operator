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
import {
  Preferences,
  AdminInventory,
  PolicyEditor,
  ProfileEditor,
} from "./AdminExtras";

import { RetentionWorkspace } from "./RetentionWorkspace";
import { UserDiagnostics } from "./UserDiagnostics";

type Row = Record<string, any>;
const sections = [
  ["admin_list_memories", "Stored memories"],
  ["list_processing_profiles", "Processing profiles"],
  ["protection_status", "Protections"],
  ["list_retention_policies", "Retention policies"],
  ["list_retention_schedules", "Schedules"],
  ["list_retention_jobs", "Retention jobs"],
  ["retention_audit", "Retention activity"],
  ["list_retention_candidates", "Retention candidates"],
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
      {["flagged", "deleted", "skipped"].flatMap((key) =>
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
  onSaved,
  disabled,
}: {
  api: Api;
  capabilities: Capabilities;
  policies: Row[];
  onSaved: () => void;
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
        <h2>Retention configuration</h2>
        <div className="admin-actions">
          {canPolicy && (
            <Button
              kind="tertiary"
              disabled={busy || disabled}
              aria-pressed={kind === "policy"}
              onClick={() => {
                setKind("policy");
                setId("");
                setError("");
                setNotice("");
              }}
            >
              Create policy
            </Button>
          )}
          {canSchedule && (
            <Button
              kind="tertiary"
              disabled={busy || disabled}
              aria-pressed={kind === "schedule"}
              onClick={() => {
                setKind("schedule");
                setId("");
                setError("");
                setNotice("");
              }}
            >
              Create schedule
            </Button>
          )}
        </div>
        {kind && (
          <section aria-label={isPolicy ? "Create policy" : "Create schedule"}>
            <h3>{isPolicy ? "Create policy" : "Create schedule"}</h3>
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
                      ? "Policy saved. Preview it before running retention."
                      : "Schedule saved in stopped state. Start it when ready.",
                  );
                  setId("");
                  onSaved();
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <TextInput
                id="config-id"
                labelText={isPolicy ? "Policy ID" : "Schedule ID"}
                required
                pattern="[A-Za-z0-9_.:-]+"
                maxLength={128}
                value={id}
                onChange={(e) => setId(e.target.value)}
              />
              {isPolicy ? (
                <>
                  <TextInput
                    id="policy-name"
                    labelText="Policy name"
                    required
                    maxLength={200}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                  <TextInput
                    id="policy-age"
                    labelText="Memory age in days"
                    type="number"
                    min={0}
                    step={1}
                    required
                    value={days}
                    onChange={(e) => setDays(e.target.value)}
                  />
                  <Select
                    id="policy-action"
                    labelText="Action on matching memories"
                    value={action}
                    onChange={(e) => setAction(e.target.value)}
                  >
                    <SelectItem value="flag" text="Flag for review" />
                    <SelectItem value="delete" text="Delete" />
                  </Select>
                  <p>
                    Applies to all memory types. Saving does not run retention.
                    The service can replace an existing policy with the same ID.
                  </p>
                </>
              ) : (
                <>
                  <Select
                    id="schedule-policy"
                    labelText="Policy"
                    required
                    value={policy}
                    onChange={(e) => setPolicy(e.target.value)}
                  >
                    <SelectItem value="" text="Choose a policy" />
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
                    All scheduled times use UTC, not your computer’s local time.
                  </p>
                  <Select
                    id="schedule-mode"
                    labelText="Run mode"
                    value={mode}
                    onChange={(e) => setMode(e.target.value)}
                  >
                    <SelectItem value="preview" text="Preview only" />
                    <SelectItem value="apply" text="Apply policy" />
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
                {busy ? "Saving…" : "Save configuration"}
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
  const [reportPolicyId, setReportPolicyId] = useState<string | null>(null);
  const [editPolicy, setEditPolicy] = useState<Row | null>(null);
  const [editProfile, setEditProfile] = useState<Row | null>(null);
  const [job, setJob] = useState<Row | null>(null);
  const [collection, setCollection] = useState<Row | null>(null);
  const [data, setData] = useState<Record<string, Row>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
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
      setActionError((error as Error).message);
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
                      <p>No protection plugins configured.</p>
                    )}
                  </>
                ) : !(data[op].items || []).length ? (
                  <p>No {heading.toLowerCase()} reported.</p>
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
                            <th>Job</th>
                            <th>Policy</th>
                            <th>Status</th>
                            <th>Updated</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data[op].items.map((row: Row) => (
                            <tr key={row.job_id}>
                              <td>{row.job_id}</td>
                              <td>{row.definition?.policy_id || "—"}</td>
                              <td>{row.status}</td>
                              <td>
                                {label(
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
                                    Inspect job {row.job_id}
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
                                            "Already committed changes remain. Cancellation is cooperative.",
                                          op: "cancel_retention_job",
                                          body: { job_id: row.job_id },
                                        })
                                      }
                                    >
                                      Cancel job {row.job_id}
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
                                      Acknowledge stopped worker {row.job_id}
                                    </Button>
                                  )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {op === "list_retention_candidates" && (
                      <table>
                        <thead>
                          <tr>
                            <th>Memory</th>
                            <th>Policy</th>
                            <th>Status</th>
                            <th>Reason</th>
                            <th>Updated</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data[op].items.map((r: Row) => (
                            <tr key={`${r.policy_id}-${r.entity_id}`}>
                              <td>{r.entity_id}</td>
                              <td>{r.policy_id}</td>
                              <td>{r.status}</td>
                              <td>{r.reason || r.rule}</td>
                              <td>{r.updated_at}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {op === "retention_audit" && (
                      <table className="admin-activity">
                        <thead>
                          <tr>
                            <th>Memory reference</th>
                            <th>Outcome</th>
                            <th>Policy / rule</th>
                            <th>Initiated by</th>
                            <th>Recorded</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data[op].items.map((row: Row, i: number) => (
                            <tr key={row.id || i}>
                              <td>{row.entity_id || row.id}</td>
                              <td>
                                {label(
                                  row.outcome ||
                                    row.action ||
                                    row.metadata?.retention_action,
                                )}
                              </td>
                              <td>
                                {row.policy_id}
                                <br />
                                {label(
                                  row.rule || row.metadata?.retention_rule,
                                )}
                              </td>
                              <td>{row.initiated_by || "System"}</td>
                              <td title={row.run_id}>
                                {row.occurred_at
                                  ? new Date(row.occurred_at).toLocaleString()
                                  : "Not recorded"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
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
          <Tab>Overview</Tab>
          <Tab
            disabled={!can("admin_list_memories") && !can("admin_list_users")}
          >
            Users
          </Tab>
          <Tab>Configuration</Tab>
          <Tab>Retention activity</Tab>
        </TabList>
        <TabPanels>
          <TabPanel className="admin-panel">
            <Grid className="admin-overview">
              <Column sm={4} md={8} lg={10}>
                <h2>Memory setting</h2>
                {!loading && (
                  <Preferences api={api} capabilities={capabilities} admin />
                )}
                {!can("read_memory_preferences") && (
                  <p>Application setting is not available with this access.</p>
                )}
                <h2>Saved memories</h2>
                {errors.admin_list_memories ? (
                  <p role="alert">Stored records could not be loaded.</p>
                ) : data.admin_list_memories ? (
                  <>
                    <p>
                      {data.admin_list_memories.total} saved{" "}
                      {data.admin_list_memories.total === 1
                        ? "memory"
                        : "memories"}
                      {data.admin_list_memories.truncated
                        ? " · Scan limit reached"
                        : ""}
                      .
                    </p>
                    <div className="admin-actions">
                      {Array.from(
                        new Set<string>(
                          (data.admin_list_memories.items || [])
                            .map((m: Row) => m.owner)
                            .filter(Boolean),
                        ),
                      )
                        .slice(0, 6)
                        .map((owner) => (
                          <Button
                            key={owner}
                            kind="ghost"
                            onClick={() => {
                              setSelectedOwner(owner);
                              setPanel(1);
                            }}
                          >
                            View records for {owner}
                          </Button>
                        ))}
                    </div>
                  </>
                ) : (
                  <p>
                    {loading
                      ? "Loading stored records…"
                      : "Inventory is not available with this access."}
                  </p>
                )}
                <h2>Recent memory cleanup</h2>
                {loading ? (
                  <p role="status">Checking reported activity…</p>
                ) : (
                  <>
                    {errors.list_retention_jobs ? (
                      <p role="alert">
                        Retention activity could not be loaded:{" "}
                        {errors.list_retention_jobs}
                      </p>
                    ) : data.list_retention_jobs ? (
                      <>
                        <p>
                          {data.list_retention_jobs.items?.length || 0} cleanup
                          runs shown.
                        </p>
                        {(data.list_retention_jobs.items || [])
                          .filter((j: Row) =>
                            ["failed", "interrupted", "cancelling"].includes(
                              j.status,
                            ),
                          )
                          .map((j: Row) => (
                            <p key={j.job_id}>
                              {j.status} · {j.job_id}
                            </p>
                          ))}
                        <Button kind="ghost" onClick={() => setPanel(3)}>
                          Review retention activity
                        </Button>
                      </>
                    ) : (
                      <p>
                        Retention activity is not available with this access.
                      </p>
                    )}
                    <p className="admin-caption">
                      Choose a user to check whether their conversations reached
                      Evolve and finished processing.
                    </p>
                  </>
                )}
              </Column>
              <Column sm={4} md={8} lg={6}>
                <section className="admin-next-task">
                  <h2>A user reports a problem</h2>
                  <p>
                    Check their memory settings and find out what happened to a
                    conversation.
                  </p>
                  <Button
                    kind="tertiary"
                    disabled={
                      !can("admin_list_memories") && !can("admin_list_users")
                    }
                    onClick={() => {
                      setSelectedOwner("");
                      setPanel(1);
                    }}
                  >
                    Find a user
                  </Button>
                </section>
                <section className="admin-next-task">
                  <h2>Change what is kept</h2>
                  <p>
                    Review learning configuration and preview retention before
                    applying it.
                  </p>
                  <Button kind="tertiary" onClick={() => setPanel(2)}>
                    Configure memory
                  </Button>
                </section>
              </Column>
            </Grid>
          </TabPanel>
          <TabPanel className="admin-panel">
            {panel === 1 &&
              !loading &&
              (can("admin_list_users") && can("admin_read_user_diagnostics") ? (
                <UserDiagnostics
                  api={api}
                  initialOwner={selectedOwner}
                  onConfigure={() => {
                    setConfiguration("learning");
                    setPanel(2);
                  }}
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
                    Retention
                  </Button>
                  <Button
                    kind="ghost"
                    className="configuration-choice"
                    aria-pressed={configuration === "learning"}
                    onClick={() => setConfiguration("learning")}
                  >
                    Learning and protections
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
                  api={api}
                  capabilities={capabilities}
                  policies={data.list_retention_policies?.items || []}
                  disabled={busy || loading}
                  onSaved={() => {
                    setReport(null);
                    setLoading(true);
                    setRevision((n) => n + 1);
                  }}
                />
              </>
            ) : (
              <>
                <Grid>
                  <Column sm={4} md={8} lg={16}>
                    <p>
                      Profiles available to this account. A listed profile is
                      not necessarily the application's default.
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
          <TabPanel className="admin-panel">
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
                  <h2>No cleanup activity yet</h2>
                  <p>
                    Completed runs and memories flagged for review will appear
                    here.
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
          </TabPanel>
        </TabPanels>
      </Tabs>
      {collection && panel === 3 && (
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
      {job && panel === 3 && (
        <section className="admin-extra">
          <h2>Job {job.job_id}</h2>
          <p>
            {job.status} · Policy {job.definition?.policy_id}
          </p>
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
        primaryButtonText={busy ? "Applying…" : "Confirm"}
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
        {actionError && (
          <p role="alert" className="error">
            {actionError}
          </p>
        )}
      </Modal>
    </section>
  );
}
