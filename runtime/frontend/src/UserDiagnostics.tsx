import { useEffect, useState } from "react";
import { Button, Column, Grid, Modal, TextInput } from "@carbon/react";
import type { Api } from "./api";
import "./UserDiagnostics.css";

type Account = {
  user_id: string;
  memory_count: number;
  learning_job_count: number;
  matched_conversation_id?: string | null;
};
type Directory = {
  items: Account[];
  total?: number;
  next_cursor?: string | null;
  truncated?: boolean;
};
type Processing = {
  present_result_count?: number | null;
  missing_result_count?: number | null;
  pending_result_count?: number;
  withdrawn_result_count?: number;
  job_id: string;
  profile_id?: string;
  error_code?: string | null;
  status: string;
  accepted_at?: string;
  finished_at?: string;
  result_count?: number | null;
  result_status?: string | null;
  conversation_id?: string | null;
};
type Diagnosis = {
  user_id: string;
  preferences: {
    instance_enabled: boolean;
    user_enabled: boolean;
    effective_enabled: boolean;
  };
  memory_count: number;
  jobs: Processing[];
  findings: { code: string; message: string; next_action: string }[];
  truncated?: boolean;
};
const when = (value?: string) =>
  value
    ? new Date(value).toLocaleString(undefined, {
        timeZone: "UTC",
        timeZoneName: "short",
      })
    : "Not recorded";
const outcome = (job: Processing) => {
  if (job.status === "succeeded" || job.status === "completed")
    return job.result_count == null
      ? "Processing finished"
      : `${job.result_count} memory ${job.result_count === 1 ? "result" : "results"} reported`;
  return (
    (
      {
        retry_wait: "Waiting to try again",
        expired: "Processing request expired",
        queued: "Waiting to process",
        pending: "Waiting to process",
        running: "Processing",
        processing: "Processing",
        failed: "Processing failed",
        cancelled: "Processing cancelled",
        skipped: "Processing skipped",
        interrupted: "Processing interrupted",
      } as Record<string, string>
    )[job.status] || "Outcome not available"
  );
};
const guidance: Record<string, [string, string]> = {
  result_presence_unknown: [
    "Current memory availability could not be fully checked.",
    "Send the support summary to the person who maintains the application so they can check these results against all current records.",
  ],
  results_missing: [
    "Some reported memories are no longer in the current records.",
    "Send the support summary to the person who maintains the application. They can check removal history and why these results are no longer available.",
  ],
  results_pending_evidence: [
    "Some memory results still need evidence checks.",
    "Send the support summary to the person who maintains the application if the checks do not finish.",
  ],
  results_withdrawn: [
    "Some memory results have been withdrawn.",
    "Send the support summary to the person who maintains the application to review why they were withdrawn.",
  ],
  application_memory_off: [
    "Application memory is off.",
    "Review the application settings with its administrator. This setting describes now; earlier processing may have happened with a different setting.",
  ],
  user_memory_off: [
    "Personal memory is off.",
    "Ask the user to turn on Memory for me in their memory settings if they want new memories saved.",
  ],
  no_submissions: [
    "No processing requests found.",
    "Ask the user for a recent conversation link and paste it above. If it is still missing, send the support summary to the person who maintains the application so they can check that conversations are being sent.",
  ],
  queued: [
    "The latest conversation is waiting to process.",
    "Refresh these checks after a few minutes. If it is still waiting, send the support summary to the person who maintains the application.",
  ],
  processing: [
    "The latest conversation is being processed.",
    "Refresh these checks after a few minutes. If processing does not finish, send the support summary to the person who maintains the application.",
  ],
  retry_wait: [
    "Processing will try again automatically.",
    "Refresh these checks after a few minutes. If it is still waiting, send the support summary to the person who maintains the application.",
  ],
  failed: [
    "The latest conversation could not be processed.",
    "Copy the support summary and send it to the person who maintains the application. They can investigate the failed request before another attempt.",
  ],
  cancelled: [
    "The latest processing request was cancelled.",
    "Ask the person who maintains the application why the request was cancelled before submitting it again.",
  ],
  expired: [
    "The latest processing request expired.",
    "Send the support summary to the person who maintains the application so they can check why processing did not finish in time.",
  ],
  submission_memory_disabled: [
    "Memory was off when processing was attempted.",
    "Review the current memory settings below, then ask the user to start a new conversation. Turning memory on now does not change the recorded outcome of this attempt.",
  ],
  completed_with_results: [
    "The reported memories are still saved.",
    "Check the evidence status below. If it has been checked, ask the user to refresh their memory list and confirm they are using the same account and application.",
  ],
  completed_without_results: [
    "Processing finished without producing new memories.",
    "Not every conversation contains something to remember. If the conversation contained useful information, send the support summary to the person who maintains the application to review its memory settings.",
  ],
};
function lookupQuery(value: string): string {
  const query = value.trim();
  try {
    const url = new URL(query);
    if (url.protocol === "http:" || url.protocol === "https:") {
      const conversation = url.searchParams.get("conversation")?.trim();
      if (conversation) return conversation;
    }
  } catch {
    /* Account IDs and conversation references are plain text. */
  }
  return query;
}
export function UserDiagnostics({
  api,
  initialOwner = "",
  initialConversation = "",
  onConfigure,
  inventory,
  embedded = false,
}: {
  api: Api;
  embedded?: boolean;
  inventory?: { total: number; truncated?: boolean };
  initialOwner?: string;
  initialConversation?: string;
  onConfigure?: () => void;
}) {
  const [checking, setChecking] = useState(Boolean(initialConversation || (!embedded && initialOwner)));
  const [accountTotal, setAccountTotal] = useState<number>();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState({ query: "", cursor: "", revision: 0 });
  const [directory, setDirectory] = useState<Directory>();
  const [listError, setListError] = useState("");
  const [listBusy, setListBusy] = useState(true);
  const [selected, setSelected] = useState(initialOwner);
  const [conversation, setConversation] = useState(initialConversation);
  const historyScope = `${selected}:${conversation}`;
  const [historyWindow, setHistoryWindow] = useState({ scope: "", limit: 20 });
  const historyLimit =
    historyWindow.scope === historyScope ? historyWindow.limit : 20;
  const [openHistoryScope, setOpenHistoryScope] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState("");
  const [supportOpen, setSupportOpen] = useState(false);
  const [copyNotice, setCopyNotice] = useState("");
  const [diagnosis, setDiagnosis] = useState<Diagnosis>();
  const [detailError, setDetailError] = useState("");
  const [detailBusy, setDetailBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    setSelected(initialOwner);
  }, [initialOwner]);
  useEffect(() => {
    if (embedded) return;
    const controller = new AbortController();
    setListBusy(true);
    setListError("");
    setDirectory(undefined);
    void api<Directory>(
      "/actions/admin_list_users",
      {
        limit: 50,
        ...(search.query ? { query: search.query } : {}),
        ...(search.cursor ? { cursor: search.cursor } : {}),
      },
      controller.signal,
    )
      .then((value) => {
        if (controller.signal.aborted) return;
        setDirectory(value);
        if (!search.query && !search.cursor && !value.truncated) setAccountTotal(value.total);
        if (
          value.items.length === 1 &&
          value.items[0].matched_conversation_id
        ) {
          setSelected(value.items[0].user_id);
          setConversation(value.items[0].matched_conversation_id);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setListError(
            "Accounts could not be loaded. Try refreshing the list.",
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setListBusy(false);
      });
    return () => controller.abort();
  }, [api, search, embedded]);
  useEffect(() => {
    const controller = new AbortController();
    setDiagnosis(undefined);
    setDetailError("");
    setCopyNotice("");
    setSupportOpen(false);
    if (!selected) {
      setDetailBusy(false);
      return () => controller.abort();
    }
    setDetailBusy(true);
    void api<Diagnosis>(
      "/actions/admin_read_user_diagnostics",
      {
        user_id: selected,
        limit: historyLimit,
        ...(conversation ? { conversation_id: conversation } : {}),
      },
      controller.signal,
    )
      .then((value) => {
        if (!controller.signal.aborted) {
          setDiagnosis(value);
          setCheckedAt(new Date().toISOString());
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setDetailError(
            "Memory checks could not be loaded. Refresh the checks to try again.",
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailBusy(false);
      });
    return () => controller.abort();
  }, [api, selected, conversation, revision, historyLimit]);
  const scopedText = (value: string) =>
    conversation
      ? value
          .replace(/The latest conversation/g, "This conversation")
          .replace(
            /The latest processing request/g,
            "This conversation’s processing request",
          )
          .replace(/The latest submission/g, "This conversation’s submission")
      : value;
  const preferenceFindings =
    diagnosis?.findings
      .filter((finding) =>
        ["application_memory_off", "user_memory_off"].includes(finding.code),
      )
      .sort((a) => (a.code === "application_memory_off" ? -1 : 1)) || [];
  const historyFindings =
    diagnosis?.findings.filter(
      (finding) =>
        !["application_memory_off", "user_memory_off"].includes(finding.code),
    ) || [];
  const latestJob = diagnosis?.jobs[0];
  // Historical failures explain a reported conversation; present settings cannot
  // establish what was enabled when that conversation was submitted.
  const historicalProblem =
    historyFindings.find(
      (finding) => finding.code === "submission_memory_disabled",
    ) ||
    historyFindings.find((finding) =>
      [
        "failed",
        "cancelled",
        "expired",
        "submission_memory_disabled",
        "results_missing",
        "results_withdrawn",
        "results_pending_evidence",
        "result_presence_unknown",
      ].includes(finding.code),
    );
  const leadingFinding =
    historicalProblem || preferenceFindings[0] || historyFindings[0];
  const otherFindings =
    diagnosis?.findings.filter((finding) => finding !== leadingFinding) || [];
  const checkpointResults = !latestJob
    ? "Not known — no processing record to check."
    : latestJob.result_count === 0
      ? "No new memories were reported."
      : latestJob.present_result_count == null
        ? "Not known — current availability was not fully checked."
        : `${latestJob.present_result_count} currently present · ${latestJob.missing_result_count ?? "Unknown"} missing. Evidence: ${
            (
              {
                verified: "checked",
                pending_evidence: "still being checked",
                withdrawn: "withdrawn",
                mixed: "some results need review",
              } as Record<string, string>
            )[latestJob.result_status || ""] || "not reported"
          }.`;
  const supportSummary = diagnosis
    ? [
        `Checked at: ${checkedAt}`,
        `Account: ${diagnosis.user_id}`,
        `Activity: ${conversation ? `conversation ${conversation}` : "latest recorded for this account"}`,
        `Memory: application ${diagnosis.preferences.instance_enabled ? "on" : "off"}; personal ${diagnosis.preferences.user_enabled ? "on" : "off"}; current count ${diagnosis.memory_count}`,
        ...[...preferenceFindings, ...historyFindings].map(
          (finding) =>
            `${scopedText(guidance[finding.code]?.[0] || finding.message)} ${scopedText(guidance[finding.code]?.[1] || finding.next_action)}`,
        ),
        ...diagnosis.jobs
          .slice(0, 3)
          .map(
            (job) =>
              `Processing reference: ${job.job_id}; conversation: ${job.conversation_id || "not recorded"}; profile: ${job.profile_id || "not recorded"}; status: ${job.status}; error: ${job.error_code || "none reported"}; accepted: ${job.accepted_at || "not recorded"}; finished: ${job.finished_at || "not recorded"}; results: ${job.result_count ?? "unknown"}; evidence: ${job.result_status || "unknown"}; present: ${job.present_result_count ?? "unknown"}; missing: ${job.missing_result_count ?? "unknown"}; pending: ${job.pending_result_count ?? "unknown"}; withdrawn: ${job.withdrawn_result_count ?? "unknown"}`,
          ),
      ].join("\n")
    : "";
  useEffect(() => {
    if (selected && window.matchMedia?.("(max-width: 671px)").matches) {
      document.getElementById("user-check-heading")?.focus();
    }
  }, [selected]);
  return (
    <section
      className={`user-diagnostics${selected ? " user-diagnostics-selected" : ""}${embedded ? " user-diagnostics-embedded" : ""}`}
      aria-label="Memory dashboard"
    >
      {!embedded && <Grid className="user-diagnostics-lookup">
        <Column sm={4} md={8} lg={16}>
          <h2>Memories</h2>
          <p>
            Stored memories and learning activity across this application.
          </p>
          <dl className="memory-dashboard-totals">
            <div><dt>Saved memories</dt><dd>{inventory ? `${inventory.total}${inventory.truncated ? "+" : ""}` : "Unavailable"}</dd></div>
            <div><dt>Accounts</dt><dd>{accountTotal ?? "Unavailable"}</dd></div>
          </dl>
          <form
            className="user-diagnostics-search"
            onSubmit={(event) => {
              event.preventDefault();
              setSelected("");
              setConversation("");
              setSearch({
                query: lookupQuery(query),
                cursor: "",
                revision: search.revision + 1,
              });
            }}
          >
            <TextInput
              id="user-lookup"
              labelText="Account ID or conversation reference"
              helperText="Paste the conversation link or reference. You can also search by account ID."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <Button size="md" type="submit" disabled={listBusy}>
              Find user
            </Button>
            <Button
              kind="ghost"
              size="md"
              type="button"
              disabled={listBusy}
              onClick={() => {
                setQuery("");
                setSearch({
                  query: "",
                  cursor: "",
                  revision: search.revision + 1,
                });
              }}
            >
              Show all accounts
            </Button>
          </form>
        </Column>
      </Grid>}
      <Grid className="user-diagnostics-results">
        {!embedded && <Column sm={4} md={3} lg={5} className="user-diagnostics-directory">
          <h3>Known accounts</h3>
          {listBusy && <p role="status">Loading accounts…</p>}
          {listError && (
            <>
              <p role="alert">{listError}</p>
              <Button
                kind="tertiary"
                onClick={() =>
                  setSearch({ ...search, revision: search.revision + 1 })
                }
              >
                Refresh list
              </Button>
            </>
          )}
          {directory && (
            <>
              {directory.items.length === 0 ? (
                <p>
                  {search.query
                    ? "No matching accounts. Check the account ID or ask the user for a conversation link. Names and email addresses work only if used as the account ID."
                    : "No accounts have been recorded yet. Ask the user to start a conversation in the application, then refresh this list."}
                </p>
              ) : (
                <ul className="user-diagnostics-accounts">
                  {directory.items.map((account) => (
                    <li key={account.user_id}>
                      <Button
                        kind={
                          selected === account.user_id ? "secondary" : "ghost"
                        }
                        aria-pressed={selected === account.user_id}
                        onClick={() => {
                          setChecking(Boolean(account.matched_conversation_id));
                          setSelected(account.user_id);
                          setConversation(
                            account.matched_conversation_id || "",
                          );
                        }}
                      >
                        {account.user_id}
                      </Button>
                      <p>
                        {account.memory_count} saved{" "}
                        {account.memory_count === 1 ? "memory" : "memories"} ·{" "}
                        {account.learning_job_count} processing{" "}
                        {account.learning_job_count === 1
                          ? "request"
                          : "requests"}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
              {directory.items.length === 0 && search.query && (
                <>
                  <p>
                    If this is the complete account ID, you can check for
                    settings and processing records directly.
                  </p>
                  <Button
                    kind="tertiary"
                    onClick={() => {
                      setSelected(search.query);
                      setConversation("");
                    }}
                  >
                    Check this exact account ID
                  </Button>
                </>
              )}
              {directory.truncated && (
                <p>
                  The account list is incomplete. Narrow your search to find an
                  account.
                </p>
              )}
              {directory.next_cursor && (
                <Button
                  kind="tertiary"
                  onClick={() =>
                    setSearch({ ...search, cursor: directory.next_cursor! })
                  }
                >
                  More accounts
                </Button>
              )}
            </>
          )}
        </Column>}
        <Column sm={4} md={embedded ? 8 : 5} lg={embedded ? 16 : 11}>
          {!selected ? (
            <div className="user-diagnostics-empty">
              <h3>Memory by user</h3>
              <p>
                Select an account to see saved memories, settings and learning activity.
              </p>
            </div>
          ) : (
            <section aria-label={`Memory for ${selected}`}>
              <Button
                className="user-diagnostics-change-account"
                kind="ghost"
                onClick={() => {
                  setSelected("");
                  setConversation("");
                }}
              >
                Change account
              </Button>
              <div className="user-diagnostics-heading">
                <h3 id="user-check-heading" tabIndex={-1}>
                  {selected}
                </h3>
                <Button
                  kind="ghost"
                  disabled={detailBusy}
                  onClick={() => setRevision((value) => value + 1)}
                >
                  Refresh
                </Button>
              </div>
              {conversation ? (
                <div className="user-diagnostics-context">
                  <p>Showing conversation: {conversation}</p>
                  <Button kind="ghost" onClick={() => setConversation("")}>
                    Show latest activity
                  </Button>
                </div>
              ) : (
                <p>Showing latest recorded activity for this account.</p>
              )}
              {detailBusy && (
                <p role="status">
                  Loading memory activity…
                </p>
              )}
              {detailError && <p role="alert">{detailError}</p>}
              {diagnosis && (
                <>
                  <dl className="user-diagnostics-settings">
                    <div><dt>Saved memories</dt><dd>{diagnosis.memory_count}</dd></div>
                    <div><dt>Personal memory</dt><dd>{diagnosis.preferences.user_enabled ? "On" : "Off"}</dd></div>
                    <div><dt>Application memory</dt><dd>{diagnosis.preferences.instance_enabled ? "On" : "Off"}</dd></div>
                  </dl>
                  {!checking && !conversation && (
                    <section className="user-memory-activity">
                      <h4>Latest learning</h4>
                      <p>{latestJob ? outcome(latestJob) : "No learning requests recorded."}</p>
                      {latestJob && <p className="user-diagnostics-evidence-scope">{when(latestJob.finished_at || latestJob.accepted_at)}</p>}
                    </section>
                  )}
                  <Button kind="ghost" onClick={() => { setChecking(!(checking || Boolean(conversation))); if (conversation) setConversation(""); }}>
                    {checking || conversation ? "Back to overview" : "Check learning"}
                  </Button>
                  {(checking || conversation) && <>
                  <section
                    className="user-diagnostics-next"
                    aria-label="Conclusion and next step"
                  >
                    <h4>
                      {leadingFinding
                        ? scopedText(
                            guidance[leadingFinding.code]?.[0] ||
                              leadingFinding.message,
                          )
                        : "We cannot explain the missing memories yet."}
                    </h4>
                    <p className="user-diagnostics-evidence-scope">
                      {conversation
                        ? "This conversation’s recorded processing"
                        : "Latest recorded processing for this account"}
                      {latestJob
                        ? ` · ${when(latestJob.finished_at || latestJob.accepted_at)}`
                        : " · No processing record found"}
                      . Past processing does not confirm that new conversations
                      are working now.
                    </p>
                    <p>
                      <strong>Next step</strong>
                    </p>
                    <p>
                      {leadingFinding
                        ? scopedText(
                            guidance[leadingFinding.code]?.[1] ||
                              leadingFinding.next_action,
                          )
                        : "Ask the user for the conversation link and check it here. If it is still unexplained, copy the support summary for the person who maintains the application."}
                    </p>
                    {!diagnosis.preferences.instance_enabled && onConfigure && (
                      <Button kind="tertiary" onClick={onConfigure}>
                        Review application settings
                      </Button>
                    )}
                  </section>
                  <section
                    aria-label="Evidence checkpoints"
                    className="user-diagnostics-checkpoints"
                  >
                    <h4>What we checked</h4>
                    <p className="user-diagnostics-evidence-scope">
                      These checks show what was learned, not what the agent
                      used. For an incorrect answer, ask the user for the
                      conversation link and the application maintainer for its
                      memory-use trace.
                    </p>
                    <ol>
                      <li>
                        <strong>Memory allowed now</strong>
                        <p>
                          Application memory:{" "}
                          {diagnosis.preferences.instance_enabled
                            ? "On"
                            : "Off"}{" "}
                          · Personal memory:{" "}
                          {diagnosis.preferences.user_enabled ? "On" : "Off"}.
                        </p>
                        <p className="user-diagnostics-evidence-scope">
                          These are current settings, not proof of settings when
                          the conversation happened.
                        </p>
                      </li>
                      <li>
                        <strong>Conversation received</strong>
                        <p>
                          {latestJob
                            ? `A processing request was recorded${latestJob.accepted_at ? ` on ${when(latestJob.accepted_at)}` : "; its received time was not recorded"}.`
                            : "Not found in the returned processing records. This does not prove that the user did not have a conversation."}
                        </p>
                      </li>
                      <li>
                        <strong>Processing finished</strong>
                        <p>
                          {latestJob
                            ? outcome(latestJob)
                            : "Not known — no processing record to check."}
                        </p>
                      </li>
                      <li>
                        <strong>Results still saved</strong>
                        <p>{checkpointResults}</p>
                        <p className="user-diagnostics-evidence-scope">
                          {diagnosis.memory_count} saved memories across this
                          account. This total does not establish what happened
                          in a particular conversation.
                        </p>
                      </li>
                    </ol>
                  </section>
                  {otherFindings.length > 0 && (
                    <details className="user-diagnostics-disclosure">
                      <summary>Other findings ({otherFindings.length})</summary>
                      <p>
                        Processing findings describe the latest recorded attempt
                        {latestJob
                          ? ` · ${when(latestJob.finished_at || latestJob.accepted_at)}`
                          : ""}
                        {latestJob?.conversation_id
                          ? ` · Conversation: ${latestJob.conversation_id}`
                          : ""}
                        . Memory settings describe now.
                      </p>
                      {otherFindings.map((finding) => (
                        <div key={finding.code}>
                          <p>
                            <strong>
                              {scopedText(
                                guidance[finding.code]?.[0] || finding.message,
                              )}
                            </strong>
                          </p>
                          <p>
                            {scopedText(
                              guidance[finding.code]?.[1] ||
                                finding.next_action,
                            )}
                          </p>
                        </div>
                      ))}
                    </details>
                  )}
                  <div className="user-diagnostics-support-actions">
                    <Button
                      kind="tertiary"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(supportSummary);
                          setCopyNotice(
                            "Support summary copied. Share it with the person who maintains the application.",
                          );
                        } catch {
                          setCopyNotice(
                            "Copy is unavailable. Choose View support details to select the references.",
                          );
                        }
                      }}
                    >
                      Copy support summary
                    </Button>
                    {copyNotice && <p role="status">{copyNotice}</p>}
                    <Button kind="ghost" onClick={() => setSupportOpen(true)}>
                      View support details
                    </Button>
                  </div>
                  </>}
                  <details
                    className="user-diagnostics-disclosure"
                    key={historyScope}
                    open={openHistoryScope === historyScope}
                    onToggle={(event) =>
                      setOpenHistoryScope(
                        event.currentTarget.open ? historyScope : null,
                      )
                    }
                  >
                    <summary>
                      {conversation
                        ? "Processing history for this conversation"
                        : "Browse recorded conversations"}{" "}
                      ({diagnosis.jobs.length})
                    </summary>
                    {diagnosis.jobs.length === 0 ? (
                      <p>No processing requests found in this check.</p>
                    ) : (
                      <ol className="user-diagnostics-history">
                        {diagnosis.jobs.map((job) => (
                          <li key={job.job_id} className="user-processing-row">
                            <p className="user-processing-outcome">
                              <strong>{outcome(job)}</strong>
                            </p>
                            <p className="user-processing-date">
                              Received: {when(job.accepted_at)} · Finished:{" "}
                              {when(job.finished_at)}
                            </p>
                            {job.result_count != null &&
                              job.result_count > 0 && (
                                <p>
                                  {(
                                    {
                                      verified: "Evidence checked",
                                      pending_evidence:
                                        "Evidence still being checked",
                                      withdrawn: "Results withdrawn",
                                      mixed: "Some results still need review",
                                    } as Record<string, string>
                                  )[job.result_status || ""] ||
                                    "Evidence status not reported"}
                                </p>
                              )}
                            {job.present_result_count != null && (
                              <p>
                                {job.present_result_count} currently present ·{" "}
                                {job.missing_result_count ?? "Unknown"} missing
                              </p>
                            )}
                            {job.conversation_id && (
                              <>
                                <p className="user-processing-reference">
                                  Conversation: {job.conversation_id}
                                </p>
                                {!conversation && (
                                  <Button
                                    kind="ghost"
                                    aria-label={`Check this conversation: ${job.conversation_id}`}
                                    onClick={() =>
                                      setConversation(job.conversation_id!)
                                    }
                                  >
                                    Check this conversation
                                  </Button>
                                )}
                              </>
                            )}
                          </li>
                        ))}
                      </ol>
                    )}
                    {diagnosis.truncated &&
                      diagnosis.jobs.length >= historyLimit &&
                      (historyLimit < 100 ? (
                        <Button
                          kind="tertiary"
                          disabled={detailBusy}
                          onClick={() => {
                            setOpenHistoryScope(historyScope);
                            setHistoryWindow({
                              scope: historyScope,
                              limit: Math.min(historyLimit + 20, 100),
                            });
                          }}
                        >
                          Load older processing records
                        </Button>
                      ) : (
                        <p>
                          Showing the latest 100 processing records. To
                          investigate an older request, search for its specific
                          conversation link or complete reference above.
                        </p>
                      ))}
                    {diagnosis.truncated && (
                      <p>
                        Some processing history or evidence checks may be
                        incomplete.
                      </p>
                    )}
                  </details>
                </>
              )}
            </section>
          )}
        </Column>
      </Grid>
      {diagnosis && supportOpen && (
        <Modal
          open={supportOpen}
          modalHeading="Support details"
          primaryButtonText="Done"
          onRequestClose={() => setSupportOpen(false)}
          onRequestSubmit={() => setSupportOpen(false)}
        >
          <div className="user-diagnostics-support">
            <p>
              Select and copy these references to share with the person who
              maintains the application.
            </p>
            <p className="user-diagnostics-support-text">{supportSummary}</p>
          </div>
        </Modal>
      )}
    </section>
  );
}
