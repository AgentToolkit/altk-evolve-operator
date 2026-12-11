import { useEffect, useState } from "react";
import { Button, Modal } from "@carbon/react";
import type { Api } from "./api";

type Job = {
  job_id: string;
  status: string;
  conversation_id?: string;
  accepted_at?: string;
  finished_at?: string;
  result_count?: number | null;
  present_result_count?: number | null;
  missing_result_count?: number | null;
  error_code?: string | null;
};
type Activity = {
  preferences: {
    effective_enabled: boolean;
    instance_enabled: boolean;
    user_enabled: boolean;
  };
  jobs: Job[];
  truncated?: boolean;
};
const date = (value?: string) =>
  value
    ? new Date(value).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone: "UTC",
      }) + " UTC"
    : "Time not recorded";
function outcome(job: Job) {
  if (["succeeded", "completed"].includes(job.status))
    return job.result_count == null
      ? "Learning completed"
      : job.result_count === 0
        ? "Completed · no new memories"
        : `Completed · ${job.result_count} memory results`;
  return (
    (
      {
        failed: "Learning failed",
        cancelled: "Learning cancelled",
        expired: "Learning expired",
        queued: "Waiting to learn",
        pending: "Waiting to learn",
        running: "Learning in progress",
        processing: "Learning in progress",
        retry_wait: "Waiting to retry",
        skipped: "Learning skipped",
        interrupted: "Learning interrupted",
      } as Record<string, string>
    )[job.status] || "Outcome not reported"
  );
}
function advice(job: Job) {
  if (job.error_code === "memory_disabled")
    return "Memory was off when this attempt ran. Enabling it now will not restart that attempt.";
  if (job.status === "retry_wait")
    return "Evolve will retry this request automatically.";
  if (["failed", "expired", "interrupted"].includes(job.status))
    return "Copy the technical details for the application maintainer to check why this attempt did not finish.";
  if (job.status === "cancelled")
    return "This attempt was cancelled. Its reason was not recorded.";
  if ((job.missing_result_count || 0) > 0)
    return "Some results from this attempt are no longer stored. Check cleanup history if that was unexpected.";
  return "";
}
export function UserMemorySummary({
  api,
  owner,
  conversation = "",
  onConfigure,
}: {
  api: Api;
  owner: string;
  conversation?: string;
  onConfigure: () => void;
}) {
  const [data, setData] = useState<Activity>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(20);
  const [revision, setRevision] = useState(0);
  const [open, setOpen] = useState(Boolean(conversation));
  const [selected, setSelected] = useState<string>();
  const [copied, setCopied] = useState("");
  useEffect(() => {
    const c = new AbortController();
    setBusy(true);
    setError("");
    api<Activity>(
      "/actions/admin_read_user_diagnostics",
      {
        user_id: owner,
        limit,
        ...(conversation ? { conversation_id: conversation } : {}),
      },
      c.signal,
    )
      .then((d) => {
        if (!c.signal.aborted) {
          setData(d);
          setSelected((old) =>
            d.jobs.some((j) => j.job_id === old) ? old : d.jobs[0]?.job_id,
          );
        }
      })
      .catch(() => {
        if (!c.signal.aborted) setError("Activity could not be loaded.");
      })
      .finally(() => {
        if (!c.signal.aborted) setBusy(false);
      });
    return () => c.abort();
  }, [api, owner, conversation, limit, revision]);
  const job = data?.jobs.find((j) => j.job_id === selected);
  const show = (id?: string) => {
    setSelected(id || data?.jobs[0]?.job_id);
    setCopied("");
    setOpen(true);
  };
  const setting = data?.preferences;
  return (
    <section
      className="user-memory-summary"
      aria-label={`Memory activity for ${owner}`}
    >
      <div className="user-memory-setting">
        <h4>Memory</h4>
        {setting && (
          <>
            <strong>{setting.effective_enabled ? "On" : "Off"}</strong>
            <p>
              {!setting.instance_enabled
                ? "Off for this application."
                : !setting.user_enabled
                  ? "Switched off by the user."
                  : "Enabled for this user."}
            </p>
            {!setting.instance_enabled && (
              <Button kind="ghost" size="sm" onClick={onConfigure}>
                Application settings
              </Button>
            )}
          </>
        )}
        {busy && !data && <p role="status">Loading…</p>}
        {error && (
          <p role="alert">
            {error}{" "}
            <Button
              kind="ghost"
              size="sm"
              onClick={() => setRevision((v) => v + 1)}
            >
              Retry
            </Button>
          </p>
        )}
      </div>
      <div className="user-memory-recent">
        <div className="user-memory-recent-heading">
          <h4>{conversation ? "Selected conversation" : "Recent learning"}</h4>
          {data && (
            <Button kind="ghost" size="sm" onClick={() => show()}>
              View activity
            </Button>
          )}
        </div>
        {data?.jobs.length === 0 && <p>No learning requests recorded.</p>}
        <ul>
          {data?.jobs.slice(0, 3).map((j) => (
            <li key={j.job_id}>
              <button onClick={() => show(j.job_id)}>
                <span>{outcome(j)}</span>
                <time>{date(j.finished_at || j.accepted_at)}</time>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {open && <Modal
        open={open}
        passiveModal
        size="lg"
        modalHeading={`Learning activity · ${owner}`}
        onRequestClose={() => setOpen(false)}
        className="user-activity-dialog"
      >
        {error && <p role="alert">{error}</p>}
        {busy && <p role="status">Loading activity…</p>}
        {data && (
          <>
            <div className="user-activity-tools">
              <p>
                {conversation
                  ? "Activity for the selected conversation"
                  : "Most recent attempts first"}
              </p>
              <Button
                kind="ghost"
                size="sm"
                disabled={busy}
                onClick={() => setRevision((v) => v + 1)}
              >
                Refresh
              </Button>
            </div>
            {data.jobs.length === 0 ? (
              <p>
                No learning requests recorded. This does not mean the user has
                had no conversations.
              </p>
            ) : (
              <div className="user-activity-browser">
                <ul aria-label="Learning attempts">
                  {data.jobs.map((j) => (
                    <li key={j.job_id}>
                      <button
                        aria-pressed={j.job_id === selected}
                        onClick={() => {
                          setSelected(j.job_id);
                          setCopied("");
                        }}
                      >
                        <span>{outcome(j)}</span>
                        <time>{date(j.finished_at || j.accepted_at)}</time>
                      </button>
                    </li>
                  ))}
                </ul>
                {job && (
                  <section
                    className="user-activity-attempt"
                    aria-label="Selected learning attempt"
                  >
                    <h4>{outcome(job)}</h4>
                    <p>{date(job.finished_at || job.accepted_at)}</p>
                    {job.present_result_count != null && (
                      <p>
                        {job.present_result_count} of this attempt’s memory
                        results are still stored.
                      </p>
                    )}
                    {advice(job) && (
                      <p className="user-activity-advice">{advice(job)}</p>
                    )}
                    <Button
                      kind="ghost"
                      size="sm"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(
                            JSON.stringify(
                              { user_id: owner, attempt: job },
                              null,
                              2,
                            ),
                          );
                          setCopied("Technical details copied.");
                        } catch {
                          setCopied("Copy is unavailable in this browser.");
                        }
                      }}
                    >
                      Copy technical details
                    </Button>
                    {copied && <p role="status">{copied}</p>}
                  </section>
                )}
              </div>
            )}
            {data.truncated &&
              data.jobs.length >= limit &&
              (limit < 100 ? (
                <Button
                  kind="ghost"
                  disabled={busy}
                  onClick={() => setLimit((v) => Math.min(100, v + 20))}
                >
                  Load older activity
                </Button>
              ) : (
                <p>
                  Showing the most recent 100 attempts. Search by conversation
                  link in the user table to find a particular conversation.
                </p>
              ))}
          </>
        )}
      </Modal>}
    </section>
  );
}
