import { useEffect, useRef, useState } from "react";
import { Button, Column, Grid, TextArea, TextInput } from "@carbon/react";
import type { Api, Capabilities } from "./api";
import { Records } from "./App";
import { LearningActivity } from "./LearningActivity";
type Finding = { claim: string; evidence_ids: string[] };
type Proposal = {
  kind: string;
  target_ids: string[];
  clarification: string | null;
  reason: string;
  evidence_ids: string[];
};
type Answer = {
  answer: {
    status: string;
    summary: string;
    findings: Finding[];
    memory_assessments: {
      memory_id: string;
      assessment: string;
      reason: string;
      evidence_ids: string[];
    }[];
    hypotheses: unknown[];
    proposed_actions: Proposal[];
    clarifying_question: string | null;
    limitations: string[];
  };
  evidence: { id: string; kind: string; data: Record<string, unknown> }[];
  model: string;
};
export function Ask({
  api,
  capabilities,
  focus,
  focusLabel,
  clearFocus,
  onMemoryChanged,
}: {
  api: Api;
  capabilities: Capabilities;
  focus: string;
  focusLabel?: string;
  clearFocus: () => void;
  onMemoryChanged?: () => void;
}) {
  const [question, setQuestion] = useState(""),
    [conversation, setConversation] = useState(() => new URLSearchParams(location.search).get("conversation")?.slice(0, 256) || ""),
    [answeredQuestion, setAnsweredQuestion] = useState(""),
    [result, setResult] = useState<Answer | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [view, setView] = useState<"answer" | "evidence" | "learning">("answer"),
    [editing, setEditing] = useState(false),
    [showConversation, setShowConversation] = useState(() => Boolean(new URLSearchParams(location.search).get("conversation"))),
    [reviewed, setReviewed] = useState<number[]>([]),
    [evidenceId, setEvidenceId] = useState<string | null>(null),
    [showAudit, setShowAudit] = useState(false);
  const readingView = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (view === "answer") return;
    const target =
      evidenceId && view === "evidence"
        ? document.getElementById(`evidence-${encodeURIComponent(evidenceId)}`)
        : readingView.current;
    target?.focus();
    if (evidenceId && target) target.scrollIntoView?.({ block: "center" });
  }, [view, evidenceId]);
  function inspectEvidence(id?: string) {
    setEvidenceId(id || null);
    setShowAudit(false);
    setView("evidence");
  }
  const request = useRef<AbortController | null>(null);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
      request.current?.abort();
    },
    [],
  );
  useEffect(() => {
    generation.current++;
    request.current?.abort();
    setResult(null);
    setView("answer");
    setEditing(false);
    setReviewed([]);
    setShowAudit(false);
    setError("");
    setBusy(false);
  }, [focus, conversation, api]);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const current = ++generation.current;
    setBusy(true);
    setError("");
    setResult(null);
    setEditing(false);
    setReviewed([]);
    setShowAudit(false);
    try {
      const value = await api<Answer>(
        "/actions/ask_evolve",
        {
          question,
          entity_ids: focus ? [focus] : [],
          ...(conversation.trim()
            ? { conversation_id: conversation.trim() }
            : {}),
        },
        controller.signal,
      );
      if (current === generation.current) {
        setAnsweredQuestion(question);
        setResult(value);
      }
    } catch (e) {
      if (current === generation.current && !controller.signal.aborted)
        setError((e as Error).message);
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  const composer = (
    <form className="ask-form" onSubmit={submit}>
      {focus && (
        <div className="focus">
          <p className="ask-focus-preview" title={focusLabel || focus}>
            <strong>About this memory:</strong> {focusLabel || focus}
          </p>
          <Button type="button" kind="ghost" size="sm" onClick={clearFocus}>
            Clear focus
          </Button>
        </div>
      )}
      <TextArea
        id="question"
        labelText="What would you like to understand?"
        placeholder="What does Evolve remember about my preferences?"
        rows={2}
        maxLength={4000}
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
      />
      <Button
        type="button"
        kind="ghost"
        size="sm"
        aria-expanded={showConversation}
        onClick={() => setShowConversation(!showConversation)}
      >
        {showConversation
          ? "Hide conversation context"
          : "Add conversation context"}
      </Button>
      {showConversation && (
        <TextInput
          id="conversation"
          labelText="Conversation ID (optional)"
          value={conversation}
          onChange={(e) => setConversation(e.target.value)}
          maxLength={256}
        />
      )}
      <Button
        type="submit"
        disabled={
          busy ||
          !question.trim() ||
          !capabilities.operations.includes("ask_evolve")
        }
      >
        {busy ? "Investigating…" : "Ask Evolve"}
      </Button>
      {!capabilities.operations.includes("ask_evolve") && (
        <p>Ask Evolve is not available on this service.</p>
      )}
    </form>
  );
  const citedIds = new Set(
    result?.answer.findings?.flatMap((finding) => finding.evidence_ids) || [],
  );
  const seenQuotes = new Set<string>();
  const citedSources =
    result?.evidence.filter((item) => {
      if (
        item.kind !== "source" ||
        !citedIds.has(item.id) ||
        typeof item.data.quote !== "string"
      )
        return false;
      const quote = item.data.quote.replace(/\s+/g, " ").trim();
      if (seenQuotes.has(quote)) return false;
      seenQuotes.add(quote);
      return true;
    }) || [];
  return (
    <section aria-label="Ask Evolve workspace" className="ask-workspace">
      <Grid>
        <Column sm={4} md={8} lg={7}>
          <div hidden={view !== "answer"}>
            {(!result || editing) && composer}
            {result && editing && (
              <Button kind="ghost" size="sm" onClick={() => setEditing(false)}>
                Back to answer
              </Button>
            )}
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            {busy && (
              <p role="status">Reviewing available memories and evidence…</p>
            )}
            {result && (
              <article
                className="answer"
                aria-label="Evolve investigation"
                hidden={editing}
              >
                <p className="ask-question">{answeredQuestion}</p>
                <p className="answer-summary">{result.answer.summary}</p>
                {result.answer.clarifying_question && (
                  <p>{result.answer.clarifying_question}</p>
                )}
                {!!citedSources.length && (
                  <p className="answer-sources">
                    {citedSources.map((item, index) => (
                      <Citations
                        key={item.id}
                        ids={[item.id]}
                        label={`Source ${index + 1}`}
                        onNavigate={inspectEvidence}
                      />
                    ))}
                  </p>
                )}
                {result.answer.proposed_actions?.map((proposal, i) =>
                  proposal.kind === "no_change" ? null : (
                    <section className="proposal" key={i}>
                      <p>{proposal.reason}</p>
                      {proposal.kind === "submit_correction" ? (
                        <>
                          <Button
                            kind="tertiary"
                            size="sm"
                            aria-expanded={reviewed.includes(i)}
                            onClick={() =>
                              setReviewed((items) =>
                                items.includes(i)
                                  ? items.filter((id) => id !== i)
                                  : [...items, i],
                              )
                            }
                          >
                            {reviewed.includes(i)
                              ? "Close correction review"
                              : "Review correction"}
                          </Button>
                          <CorrectionReview
                            api={api}
                            capabilities={capabilities}
                            proposal={proposal}
                            evidence={result.evidence}
                            onMemoryChanged={onMemoryChanged}
                            open={reviewed.includes(i)}
                            onNavigate={inspectEvidence}
                          />
                        </>
                      ) : (
                        <Button
                          kind="ghost"
                          size="sm"
                          onClick={() =>
                            inspectEvidence(proposal.evidence_ids[0])
                          }
                        >
                          Inspect related evidence
                        </Button>
                      )}
                    </section>
                  ),
                )}
                <div className="ask-answer-actions">
                  <Button
                    kind="ghost"
                    size="sm"
                    onClick={() => inspectEvidence()}
                  >
                    Inspect evidence
                  </Button>
                  <Button
                    kind="ghost"
                    size="sm"
                    onClick={() => setEditing(true)}
                  >
                    Edit question
                  </Button>
                  {capabilities.operations.includes("list_jobs") && (
                    <Button
                      className="ask-learning-link"
                      kind="ghost"
                      size="sm"
                      onClick={() => {
                        setEvidenceId(null);
                        setView("learning");
                      }}
                    >
                      Recent learning activity
                    </Button>
                  )}
                </div>
              </article>
            )}

            {!result && (
              <>
                {" "}
                {capabilities.operations.includes("list_jobs") && (
                  <Button
                    className="ask-learning-link"
                    kind="ghost"
                    size="sm"
                    onClick={() => {
                      setEvidenceId(null);
                      setView("learning");
                    }}
                  >
                    Recent learning activity
                  </Button>
                )}
              </>
            )}
          </div>
          {view === "evidence" && result && (
            <section
              className="ask-evidence-view"
              aria-label="Investigation evidence"
              tabIndex={-1}
              ref={readingView}
            >
              <Button kind="ghost" size="sm" onClick={() => setView("answer")}>
                Back to answer
              </Button>
              {evidenceId && (
                <Button
                  kind="ghost"
                  size="sm"
                  onClick={() => inspectEvidence()}
                >
                  All evidence
                </Button>
              )}
              <h2>{evidenceId ? "Source" : "Evidence"}</h2>
              {result.evidence.length === 0 && <p>No evidence was returned.</p>}
              {result.evidence
                .filter((item) => evidenceId
                  ? item.id === evidenceId
                  : ["memory", "source", "interaction"].includes(item.kind))
                .map((item) => (
                  <section
                    id={`evidence-${encodeURIComponent(item.id)}`}
                    key={item.id}
                    tabIndex={-1}
                  >
                    <h3>
                      {item.kind === "source"
                        ? "Source excerpt"
                        : item.kind === "interaction"
                          ? "Conversation"
                          : item.kind === "memory"
                            ? "Memory"
                            : "Evidence record"}
                    </h3>
                    <EvidenceContent data={item.data} />
                  </section>
                ))}
              {!evidenceId && !!result.answer.limitations?.length && (
                <section>
                  <h3>What could not be checked</h3>
                  <ul>
                    {result.answer.limitations.map((limit, index) => (
                      <li key={index}>{limit}</li>
                    ))}
                  </ul>
                </section>
              )}
              {!evidenceId && result.evidence.length > 0 && !result.evidence.some(item => ["memory", "source", "interaction"].includes(item.kind)) && (
                <p>No readable memory or source excerpts were returned. Technical evidence is available in Full audit.</p>
              )}
              <Button
                kind="ghost"
                size="sm"
                aria-expanded={showAudit}
                onClick={() => setShowAudit(!showAudit)}
              >
                {evidenceId
                  ? showAudit
                    ? "Hide technical record"
                    : "Technical record"
                  : showAudit
                    ? "Hide full audit"
                    : "Full audit"}
              </Button>
              {showAudit && (
                <Records
                  value={
                    evidenceId
                      ? result.evidence.find((item) => item.id === evidenceId)
                      : result
                  }
                />
              )}
            </section>
          )}
          {view === "learning" && (
            <section
              aria-label="Recent learning activity"
              tabIndex={-1}
              ref={readingView}
            >
              <Button kind="ghost" size="sm" onClick={() => setView("answer")}>
                Back to answer
              </Button>
              <LearningActivity api={api} />
            </section>
          )}
        </Column>
      </Grid>
    </section>
  );
}

function CorrectionReview({
  open,
  onNavigate,
  ...props
}: Parameters<typeof Correction>[0] & {
  open: boolean;
  onNavigate: (id: string) => void;
}) {
  const [visited, setVisited] = useState(open);
  useEffect(() => {
    if (open) setVisited(true);
  }, [open]);
  if (!open && !visited) return null;
  return (
    <div hidden={!open}>
      <Citations ids={props.proposal.evidence_ids} onNavigate={onNavigate} />
      <Correction {...props} />
    </div>
  );
}

function EvidenceContent({ data }: { data: Record<string, unknown> }) {
  const messages = Array.isArray(data.events)
    ? data.events.flatMap((event: unknown) => {
        if (!event || typeof event !== "object" || !("message" in event))
          return [];
        const message = event.message;
        if (
          !message ||
          typeof message !== "object" ||
          !("role" in message) ||
          !("content" in message)
        )
          return [];
        if (
          typeof message.role !== "string" ||
          typeof message.content !== "string"
        )
          return [];
        return [{ role: message.role, content: message.content }];
      })
    : [];
  const content = typeof data.content === "string" ? data.content : null;
  const quote = typeof data.quote === "string" ? data.quote : null;
  if (content === null && quote === null && messages.length === 0)
    return <p>No readable excerpt was returned. Open the technical record or full audit to inspect the available evidence.</p>;
  return (
    <>
      {content !== null && <p>{content}</p>}
      {quote !== null && <blockquote>{quote}</blockquote>}
      {messages.map((message, i) => (
        <section key={i}>
          <p>
            <strong>{message.role}</strong>
          </p>
          <p>{message.content}</p>
        </section>
      ))}
    </>
  );
}

function Citations({
  ids,
  onNavigate,
  label,
}: {
  ids: string[];
  onNavigate: (id: string) => void;
  label?: string;
}) {
  return (
    <span className="citations">
      {ids?.map((id) => (
        <a
          key={id}
          href={`#evidence-${encodeURIComponent(id)}`}
          onClick={(e) => {
            e.preventDefault();
            onNavigate(id);
          }}
        >
          {label || id}
        </a>
      ))}
    </span>
  );
}

type LearningJob = {
  job_id: string;
  status: string;
  result_status?: string;
  result_refs?: { entity_id: string; processor_id?: string }[];
  error_code?: string;
};
function Correction({
  api,
  capabilities,
  proposal,
  evidence,
  onMemoryChanged,
}: {
  api: Api;
  capabilities: Capabilities;
  proposal: Proposal;
  evidence: Answer["evidence"];
  onMemoryChanged?: () => void;
}) {
  const [clarification, setClarification] = useState(
      proposal.clarification || "",
    ),
    [busy, setBusy] = useState(false),
    [job, setJob] = useState<LearningJob | null>(null),
    [error, setError] = useState(""),
    [attempted, setAttempted] = useState(false),
    [pollVersion, setPollVersion] = useState(0);
  const requestId = useRef(crypto.randomUUID());
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const entity =
    proposal.target_ids.length === 1
      ? evidence.find(
          (item) =>
            item.kind === "memory" && item.id === proposal.target_ids[0],
        )
      : undefined;
  const revision = entity?.data.revision;
  const terminal = job
    ? ["succeeded", "failed", "cancelled", "expired"].includes(job.status)
    : false;
  useEffect(() => {
    if (!job?.job_id || terminal) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let polls = 0;
    let live = true;
    async function poll() {
      try {
        const value = await api<LearningJob>(
          `/learning-jobs/${encodeURIComponent(job!.job_id)}`,
          undefined,
          abort.signal,
        );
        if (!live) return;
        setJob(value);
        if (
          ["succeeded", "failed", "cancelled", "expired"].includes(value.status)
        ) {
          onMemoryChanged?.();
          return;
        }
        if (++polls < 40) timer = setTimeout(poll, 3000);
        else
          setError(
            "The job is still running. Check its status again to continue watching.",
          );
      } catch (e) {
        if (live)
          setError(
            "Unable to check job status. The accepted job remains on the service.",
          );
      }
    }
    timer = setTimeout(poll, 1000);
    return () => {
      live = false;
      abort.abort();
      clearTimeout(timer);
    };
  }, [api, job?.job_id, terminal, pollVersion]);
  async function submit() {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setAttempted(true);
    setError("");
    try {
      const response = await api<{ job: LearningJob; message: string }>(
        "/actions/submit_memory_correction",
        {
          entity_id: entity?.data.entity_id,
          expected_revision: revision,
          clarification,
          request_id: requestId.current,
        },
        request.signal,
      );
      if (!request.signal.aborted) setJob(response.job);
    } catch (e) {
      if (!request.signal.aborted)
        setError(
          `${(e as Error).message} Submission may have been accepted. Retry uses the same request ID. If the revision has changed, inspect current Memory before submitting again. Check Recent learning activity to recover accepted jobs, and keep this request ID when checking with your service operator.`,
        );
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }
  return (
    <div>
      <p className="muted">
        Review before submitting. Your clarification is saved as source history,
        then a learning job resolves it against existing memories. Acceptance
        does not mean a memory has changed.
      </p>
      <TextArea
        id={`clarification-${proposal.target_ids.join("-")}`}
        labelText="Clarification to submit"
        value={clarification}
        disabled={attempted}
        onChange={(e) => setClarification(e.target.value)}
        maxLength={4000}
      />
      <Button
        kind="tertiary"
        disabled={
          busy ||
          !!job ||
          !clarification.trim() ||
          !revision ||
          entity?.data.correction_supported !== true ||
          !capabilities.operations.includes("submit_memory_correction")
        }
        onClick={submit}
      >
        {busy
          ? "Submitting clarification…"
          : attempted
            ? "Retry same submission"
            : "Submit clarification"}
      </Button>
      {!capabilities.operations.includes("submit_memory_correction") && (
        <p>This service does not support managed clarification learning.</p>
      )}
      {entity && entity.data.correction_supported !== true && (
        <p>
          {String(
            entity.data.correction_unavailable_reason ||
              "This memory cannot receive source-backed clarification through this service.",
          )}
        </p>
      )}
      {!revision && (
        <p>
          A single current memory revision is needed before a correction can be
          submitted.
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {attempted && <p className="muted">Request ID: {requestId.current}</p>}
      {job && (
        <section role="status">
          <h3>Clarification learning job</h3>
          <p>
            <strong>{job.status.replaceAll("_", " ")}</strong> · {job.job_id}
          </p>
          <p>
            {job.status === "succeeded"
              ? "Processing completed. Inspect current memory and its evidence to confirm the result."
              : terminal
                ? "This job did not complete successfully. No successful memory change is inferred."
                : "Accepted for processing. Memory changes are not confirmed yet."}
          </p>
          {job.result_status === "pending_evidence" && (
            <p>Candidate results are awaiting evidence validation.</p>
          )}
          {!!job.result_refs?.length && (
            <>
              <h3>Reported memory results</h3>
              <ul>
                {job.result_refs.map((ref) => (
                  <li key={ref.entity_id}>{ref.entity_id}</li>
                ))}
              </ul>
            </>
          )}
          {job.status === "succeeded" && !job.result_refs?.length && (
            <p>No memory results were reported.</p>
          )}
          {job.error_code && <p>Failure code: {job.error_code}</p>}
          {!terminal && (
            <Button
              kind="ghost"
              onClick={() => {
                setError("");
                setPollVersion((n) => n + 1);
              }}
            >
              Check job status
            </Button>
          )}
        </section>
      )}
    </div>
  );
}
