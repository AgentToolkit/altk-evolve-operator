import { useEffect, useRef, useState } from "react";
import { Button, Column, Grid, Select, SelectItem } from "@carbon/react";
import { Preferences } from "./AdminExtras";
import { ApiError, type Api, type Capabilities } from "./api";
type Row = Record<string, any>;
type Outcome = "succeeded" | "failed" | "cancelled" | "expired";
const outcomes: Outcome[] = ["succeeded", "failed", "cancelled", "expired"];
const names: Record<string, string> = {
  succeeded: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  expired: "Expired",
  queued: "Waiting",
  running: "Processing",
  retry_wait: "Waiting to retry",
};
const count = (bucket: Row) =>
  outcomes.reduce((sum, key) => sum + bucket[key], 0);
const stamp = (value: string) =>
  new Date(value).toLocaleString(undefined, {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }) + " UTC";
const waitTime = (seconds: number) =>
  seconds < 60
    ? "less than a minute"
    : seconds < 3600
      ? `${Math.floor(seconds / 60)} min`
      : `${Math.floor(seconds / 3600)} hr ${Math.floor((seconds % 3600) / 60)} min`;
const errorLabel: Record<string, string> = {
  memory_disabled: "Memory was switched off",
  transient_failure: "Processing needs another attempt",
  processing_failed: "Processing failed",
  attempts_exhausted: "Retry limit reached",
  input_expired: "Input expired",
  unclassified: "Reason not reported",
};

type Query = {
  hours: number;
  offset: number;
  state?: string;
  error_code?: string;
  bucket_start?: string;
};
export function AdminStatus({
  api,
  capabilities,
  data,
  errors,
  loading,
  onHelp,
  onHistory,
}: {
  api: Api;
  capabilities: Capabilities;
  data: Record<string, Row>;
  errors: Record<string, string>;
  loading: boolean;
  onHelp: (owner?: string, conversation?: string) => void;
  onHistory: () => void;
}) {
  const initial = data.admin_learning_status;
  const [query, setQuery] = useState<Query>({ hours: 168, offset: 0 });
  const [activity, setActivity] = useState<Row>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showDetails, setShowDetails] = useState(false);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const canRead = capabilities.operations.includes("admin_learning_status");
  useEffect(() => {
    if (loading || !canRead) return;
    if (
      query.hours === 168 &&
      !query.state &&
      !query.error_code &&
      !query.bucket_start &&
      !query.offset
    ) {
      setActivity(initial);
      setBusy(false);
      setError(errors.admin_learning_status || "");
      return;
    }
    const controller = new AbortController();
    setBusy(true);
    setError("");
    void (async () => {
      try {
        let result: Row | undefined;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            result = await api<Row>(
              "/actions/admin_learning_status",
              { ...query, limit: 5 },
              controller.signal,
            );
            break;
          } catch (err) {
            if (
              !(err instanceof ApiError) ||
              err.status !== 503 ||
              attempt === 2 ||
              controller.signal.aborted
            )
              throw err;
            await new Promise((resolve) =>
              setTimeout(resolve, 300 * (attempt + 1)),
            );
            controller.signal.throwIfAborted();
          }
        }
        if (!controller.signal.aborted) setActivity(result);
      } catch (err) {
        if (!controller.signal.aborted) {
          setActivity(undefined);
          setError(
            "Learning activity could not be loaded. Use Refresh to try again.",
          );
        }
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    })();
    return () => controller.abort();
  }, [api, initial, loading, canRead, query, errors.admin_learning_status]);
  useEffect(() => {
    if (showDetails && !busy && activity) {
      detailHeading.current?.focus({ preventScroll: true });
      detailHeading.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [activity, busy, showDetails]);
  const choose = (selection: Partial<Query>) => {
    setShowDetails(true);
    setQuery({ hours: query.hours, offset: 0, ...selection });
  };
  const pending = busy || loading;
  const buckets: Row[] = activity?.buckets || [];
  const maximum = Math.max(1, ...buckets.map(count));
  const cleanup = (data.list_retention_jobs?.items || []).filter((j: Row) =>
    ["failed", "interrupted"].includes(j.status),
  );
  const details = activity?.details;
  const detailsTitle = query.bucket_start
    ? stamp(query.bucket_start)
    : query.state
      ? names[query.state] + " requests"
      : query.error_code
        ? errorLabel[query.error_code]
        : "Recent finished requests";
  return (
    <Grid className="admin-task-home learning-status">
      <Column sm={4} md={8} lg={16}>
        <div className="learning-heading">
          <div>
            <h2>Learning activity</h2>
            <p>Finished learning requests and work in progress.</p>
          </div>
          <Select
            id="learning-period"
            labelText="Timeline"
            value={String(query.hours)}
            disabled={pending || !canRead}
            onChange={(e) => {
              setShowDetails(false);
              setActivity(undefined);
              setQuery({ hours: Number(e.target.value), offset: 0 });
            }}
          >
            <SelectItem value="168" text="7 days, including today" />
            <SelectItem value="24" text="24 hours, including this hour" />
          </Select>
        </div>
        {pending && <p role="status">Updating learning activity…</p>}
        {error && <p role="alert">{error}</p>}
        {!canRead && (
          <p>
            Learning activity is not available with this runtime or your access.
          </p>
        )}
        {activity && !activity.available && (
          <p>No learning history is available from this runtime.</p>
        )}
      </Column>
      {activity?.available && (
        <>
          <Column sm={4} md={8} lg={12}>
            <section
              className="learning-timeline"
              aria-label="Finished learning requests"
            >
              <div className="learning-totals">
                {outcomes.map((key) => (
                  <button
                    key={key}
                    type="button"
                    disabled={pending}
                    onClick={() => choose({ state: key })}
                    className={`learning-total ${key}`}
                  >
                    <strong>{activity.totals[key]}</strong>
                    <span>{names[key]}</span>
                  </button>
                ))}
              </div>
              <p className="learning-chart-hint">
                Select a bar or count to see its requests.
              </p>
              <div className="learning-chart-caption">
                <span>
                  Requests per {query.hours === 24 ? "hour" : "day"} · UTC
                </span>
                <span>
                  Current {query.hours === 24 ? "hour" : "day"} is still in
                  progress
                </span>
              </div>
              <div className="learning-chart-frame">
                <div className="learning-y-axis" aria-hidden="true">
                  <span>{maximum}</span>
                  <span>0</span>
                </div>
                <div
                  className="learning-plot"
                  style={{
                    gridTemplateColumns: `repeat(${buckets.length}, minmax(0, 1fr))`,
                  }}
                >
                  {buckets.map((bucket) => (
                    <button
                      key={bucket.start}
                      type="button"
                      className="learning-bar"
                      disabled={pending}
                      aria-pressed={query.bucket_start === bucket.start}
                      aria-label={`${stamp(bucket.start)}: ${outcomes.map((key) => `${bucket[key]} ${names[key].toLowerCase()}`).join(", ")}`}
                      title={`${stamp(bucket.start)} · ${count(bucket)} finished requests`}
                      onClick={() => choose({ bucket_start: bucket.start })}
                    >
                      {count(bucket) > 0 && (
                        <span
                          className="learning-bar-value"
                          aria-hidden="true"
                          style={{
                            bottom: `calc(${(count(bucket) / maximum) * 100}% + 4px)`,
                          }}
                        >
                          {count(bucket)}
                        </span>
                      )}
                      <span
                        className="learning-bar-stack"
                        aria-hidden="true"
                        style={{
                          height: `${(count(bucket) / maximum) * 100}%`,
                        }}
                      >
                        {outcomes.map(
                          (key) =>
                            bucket[key] > 0 && (
                              <span
                                key={key}
                                className={`learning-segment ${key}`}
                                style={{ flex: bucket[key] }}
                              />
                            ),
                        )}
                      </span>
                      {count(bucket) === 0 && (
                        <span className="learning-zero" aria-hidden="true" />
                      )}
                    </button>
                  ))}
                </div>
              </div>
              <div
                className="learning-x-axis"
                aria-hidden="true"
                style={{
                  gridTemplateColumns: `repeat(${buckets.length}, minmax(0, 1fr))`,
                }}
              >
                {buckets.map((b, i) => (
                  <span key={b.start}>
                    {query.hours !== 24
                      ? new Date(b.start).toLocaleDateString(undefined, {
                          timeZone: "UTC",
                          month: "short",
                          day: "numeric",
                        })
                      : i % 6 === 0 || i === buckets.length - 1
                        ? new Date(b.start).toLocaleTimeString(undefined, {
                            timeZone: "UTC",
                            hour: "2-digit",
                            hour12: false,
                          })
                        : ""}
                  </span>
                ))}
              </div>
              <div className="learning-legend">
                {outcomes.map((key) => (
                  <span key={key}>
                    <i className={`learning-segment ${key}`} />
                    {names[key]}
                  </span>
                ))}
              </div>
              {!buckets.some((b) => count(b) > 0) && (
                <p className="learning-empty">
                  No requests finished in this period.
                </p>
              )}
              <p className="learning-range">
                {stamp(activity.window_start)} – {stamp(activity.window_end)}
              </p>
            </section>
          </Column>
          <Column sm={4} md={8} lg={4}>
            <section
              className="learning-now"
              aria-label="Current learning work"
            >
              <h3>Now</h3>
              {(["running", "queued", "retry_wait"] as const).map((state) => (
                <button
                  type="button"
                  key={state}
                  disabled={pending}
                  onClick={() => choose({ state })}
                >
                  <span>{names[state]}</span>
                  <strong>{activity.now[state]}</strong>
                </button>
              ))}
              {activity.now.oldest_wait_seconds != null ? (
                <p>Oldest wait: {waitTime(activity.now.oldest_wait_seconds)}</p>
              ) : (
                <p>No requests waiting.</p>
              )}
              <p className="learning-range">
                Checked {stamp(activity.observed_at)}
              </p>
            </section>
          </Column>
          {showDetails && (
            <Column sm={4} md={8} lg={16}>
              <section
                className="learning-request-list"
                aria-label="Selected learning requests"
                aria-busy={pending}
              >
                <div className="learning-heading">
                  <h3 tabIndex={-1} ref={detailHeading}>
                    {detailsTitle}
                  </h3>
                  <Button
                    kind="ghost"
                    size="sm"
                    onClick={() => setShowDetails(false)}
                  >
                    Close list
                  </Button>
                </div>
                {!pending && details?.total === 0 && (
                  <p>No requests match this selection.</p>
                )}
                {details && !pending && (
                  <>
                    <p className="learning-range">
                      {details.total} requests · Memory results can include
                      existing memories; these records do not distinguish
                      additions from corrections.
                    </p>
                    <ul>
                      {details.items.map((job: Row) => (
                        <li key={job.job_id}>
                          <div>
                            <strong>{names[job.status] || job.status}</strong>
                            <span>
                              {job.finished_at
                                ? stamp(job.finished_at)
                                : `Received ${stamp(job.accepted_at)}`}
                            </span>
                          </div>
                          <div>
                            <span>{job.user_id || "Account not recorded"}</span>
                            <span>
                              {job.result_count} memory results
                              {job.error_code
                                ? ` · ${errorLabel[job.error_code] || "Reason not reported"}`
                                : ""}
                            </span>
                          </div>
                          <div className="learning-request-reference">
                            <span>
                              {job.conversation_id
                                ? `Conversation ${job.conversation_id}`
                                : `Request ${job.job_id}`}
                            </span>
                            {job.user_id &&
                              capabilities.operations.includes(
                                "admin_read_user_diagnostics",
                              ) && (
                                <Button
                                  kind="ghost"
                                  size="sm"
                                  onClick={() =>
                                    onHelp(job.user_id, job.conversation_id)
                                  }
                                >
                                  {job.conversation_id
                                    ? "Check conversation"
                                    : "Check user"}
                                </Button>
                              )}
                          </div>
                        </li>
                      ))}
                    </ul>
                    {details.total > details.limit && (
                      <div className="admin-actions">
                        <Button
                          kind="tertiary"
                          size="sm"
                          disabled={pending || query.offset === 0}
                          onClick={() =>
                            setQuery((q) => ({
                              ...q,
                              offset: Math.max(0, q.offset - 5),
                            }))
                          }
                        >
                          Previous
                        </Button>
                        <span>
                          {query.offset + 1}–
                          {Math.min(
                            query.offset + details.limit,
                            details.total,
                          )}{" "}
                          of {details.total}
                        </span>
                        <Button
                          kind="tertiary"
                          size="sm"
                          disabled={
                            pending ||
                            query.offset + details.limit >= details.total
                          }
                          onClick={() =>
                            setQuery((q) => ({ ...q, offset: q.offset + 5 }))
                          }
                        >
                          Next
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </section>
            </Column>
          )}
        </>
      )}
      {(activity?.now?.lease_expired > 0 ||
        cleanup.length > 0 ||
        errors.list_retention_jobs) && (
        <Column sm={4} md={8} lg={16}>
          <section className="learning-attention">
            <h3>Needs attention</h3>
            {activity?.now?.lease_expired > 0 && (
              <p>
                {activity?.now?.lease_expired} processing requests need a recovery check.
                Ask the application maintainer to check the processing workers before retrying.
              </p>
            )}
            {cleanup.length > 0 && (
              <>
                <p>
                  {cleanup.length} failed or interrupted cleanup runs reported.
                </p>
                <Button kind="tertiary" size="sm" onClick={onHistory}>
                  Review failed cleanup
                </Button>
              </>
            )}
            {errors.list_retention_jobs && (
              <p>Cleanup status could not be checked. Refresh to try again.</p>
            )}
          </section>
        </Column>
      )}
      {!!activity?.attention?.length && (
        <Column sm={4} md={8} lg={16}>
          <section className="learning-problems">
            <h3>Recorded problems</h3>
            <p className="learning-range">
              In the selected period. Past failures do not establish whether a
              problem is still happening.
            </p>
            <ul>
              {activity.attention.map((issue: Row) => (
                <li key={issue.error_code}>
                  <div>
                    <strong>
                      {errorLabel[issue.error_code] || "Reason not reported"}
                    </strong>
                    <span>
                      {issue.count} requests · Last recorded{" "}
                      {stamp(issue.last_occurred_at)}
                    </span>
                  </div>
                  <p>{issue.next_action}</p>
                  <Button
                    kind="ghost"
                    size="sm"
                    disabled={pending}
                    onClick={() => choose({ error_code: issue.error_code })}
                  >
                    Review affected requests
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        </Column>
      )}
      <Column sm={4} md={8} lg={16}>
        <div className="learning-settings">
          {!loading && (
            <Preferences api={api} capabilities={capabilities} admin />
          )}
          {data.admin_list_memories && (
            <p>
              {data.admin_list_memories.total} saved{" "}
              {data.admin_list_memories.total === 1 ? "memory" : "memories"}
              {data.admin_list_memories.truncated
                ? " reported in a limited scan"
                : " reported"}
              .
            </p>
          )}
        </div>
      </Column>
    </Grid>
  );
}
