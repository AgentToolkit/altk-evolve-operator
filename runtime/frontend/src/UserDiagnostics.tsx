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
  value ? new Date(value).toLocaleString() : "Not recorded";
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
    "Check the memory settings above before starting a new conversation.",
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
  onConfigure,
}: {
  api: Api;
  initialOwner?: string;
  onConfigure?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState({ query: "", cursor: "", revision: 0 });
  const [directory, setDirectory] = useState<Directory>();
  const [listError, setListError] = useState("");
  const [listBusy, setListBusy] = useState(true);
  const [selected, setSelected] = useState(initialOwner);
  const [conversation, setConversation] = useState("");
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
  }, [api, search]);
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
        limit: 20,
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
  }, [api, selected, conversation, revision]);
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
      className={`user-diagnostics${selected ? " user-diagnostics-selected" : ""}`}
      aria-label="User memory support"
    >
      <Grid className="user-diagnostics-lookup">
        <Column sm={4} md={8} lg={16}>
          <h2>Find a user</h2>
          <p>
            Choose an account to check why new memories may be missing.
            Conversations and memory content stay private.
          </p>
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
              helperText="Search an account ID, paste a conversation link, or enter a complete conversation reference."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <Button type="submit" disabled={listBusy}>
              Find user
            </Button>
            <Button
              kind="ghost"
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
      </Grid>
      <Grid className="user-diagnostics-results">
        <Column sm={4} md={3} lg={5} className="user-diagnostics-directory">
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
        </Column>
        <Column sm={4} md={5} lg={11}>
          {!selected ? (
            <div className="user-diagnostics-empty">
              <h3>Check a user’s memory</h3>
              <p>
                Select an account to see memory settings, recent processing and
                what to do next.
              </p>
            </div>
          ) : (
            <section aria-label={`Memory checks for ${selected}`}>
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
                  Memory checks for {selected}
                </h3>
                <Button
                  kind="ghost"
                  disabled={detailBusy}
                  onClick={() => setRevision((value) => value + 1)}
                >
                  Refresh checks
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
                  Checking memory settings and recent processing…
                </p>
              )}
              {detailError && <p role="alert">{detailError}</p>}
              {diagnosis && (
                <>
                  <dl className="user-diagnostics-settings">
                    <div>
                      <dt>Application memory</dt>
                      <dd>
                        {diagnosis.preferences.instance_enabled ? "On" : "Off"}
                      </dd>
                    </div>
                    <div>
                      <dt>Personal memory</dt>
                      <dd>
                        {diagnosis.preferences.user_enabled ? "On" : "Off"}
                      </dd>
                    </div>
                    <div>
                      <dt>Saved memories</dt>
                      <dd>{diagnosis.memory_count}</dd>
                    </div>
                  </dl>
                  <div className="user-diagnostics-next">
                    <h4>What to do next</h4>
                    {preferenceFindings.length > 0 && (
                      <ol className="user-diagnostics-priorities">
                        {preferenceFindings.map((finding, index) => (
                          <li key={finding.code}>
                            <p>
                              <strong>
                                {index === 0 ? "First: " : "Then: "}
                                {guidance[finding.code][0]}
                              </strong>
                            </p>
                            <p>{guidance[finding.code][1]}</p>
                          </li>
                        ))}
                      </ol>
                    )}
                    {preferenceFindings.length > 0 &&
                      historyFindings.length > 0 && (
                        <h4>What happened during processing</h4>
                      )}
                    {historyFindings.map((finding) => (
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
                            guidance[finding.code]?.[1] || finding.next_action,
                          )}
                        </p>
                      </div>
                    ))}
                    {!diagnosis.findings.length && (
                      <p>
                        No explanation was reported. Ask the user for a recent
                        conversation link and paste it above.
                      </p>
                    )}
                    {!diagnosis.preferences.instance_enabled && onConfigure && (
                      <Button kind="tertiary" onClick={onConfigure}>
                        Review application settings
                      </Button>
                    )}
                  </div>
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
                  <h4>
                    {conversation
                      ? "Processing for this conversation"
                      : "Recent memory processing"}
                  </h4>
                  {diagnosis.jobs.length === 0 ? (
                    <p>No processing requests found for this account.</p>
                  ) : (
                    <ol className="user-diagnostics-history">
                      {diagnosis.jobs.map((job) => (
                        <li key={job.job_id}>
                          <p>
                            <strong>{outcome(job)}</strong>
                          </p>
                          <p>{when(job.finished_at || job.accepted_at)}</p>
                          {job.result_count != null && job.result_count > 0 && (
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
                              <p>
                                Conversation: {job.conversation_id.length > 20 ? `${job.conversation_id.slice(0, 12)}…` : job.conversation_id}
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
                  {diagnosis.truncated && (
                    <p>Only recent processing is shown.</p>
                  )}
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
