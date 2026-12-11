import { useEffect, useRef, useState } from "react";
import { Button } from "@carbon/react";
import type { Api } from "./api";
type Job = {
  job_id: string;
  status: string;
  accepted_at?: string;
  result_status?: string;
  error_code?: string;
  result_refs?: { entity_id: string }[];
  batch?: { conversation_id?: string };
};
export function LearningActivity({ api }: { api: Api }) {
  const [jobs, setJobs] = useState<Job[] | null>(null),
    [selected, setSelected] = useState<Job | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [next, setNext] = useState<string | null>(null);
  const root = useRef<HTMLElement>(null);
  const request = useRef<AbortController | null>(null);
  const version = useRef(0);
  useEffect(
    () => () => {
      version.current++;
      request.current?.abort();
    },
    [],
  );
  async function load(cursor?: string) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const current = ++version.current;
    setBusy(true);
    setError("");
    setSelected(null);
    try {
      const page = await api<{ items: Job[]; next_cursor?: string }>(
        `/learning-jobs${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
        undefined,
        controller.signal,
      );
      if (current === version.current) {
        setJobs(page.items);
        setNext(page.next_cursor || null);
      }
    } catch (e) {
      if (current === version.current) setError((e as Error).message);
    } finally {
      if (current === version.current) setBusy(false);
    }
  }
  useEffect(() => { void load(); }, [api]);
  useEffect(() => {
    if (selected) root.current?.querySelector<HTMLElement>('[aria-label="Learning job details"]')?.focus();
  }, [selected]);
  function backToActivity() {
    const id = selected?.job_id;
    setSelected(null);
    requestAnimationFrame(() => {
      const button = [...(root.current?.querySelectorAll<HTMLButtonElement>('[data-job-id]') || [])].find(el => el.dataset.jobId === id);
      button?.focus();
    });
  }
  async function inspect(id: string) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const current = ++version.current;
    setBusy(true);
    setError("");
    setSelected(null);
    try {
      const job = await api<Job>(
        `/learning-jobs/${encodeURIComponent(id)}`,
        undefined,
        controller.signal,
      );
      if (current === version.current) setSelected(job);
    } catch (e) {
      if (current === version.current) setError((e as Error).message);
    } finally {
      if (current === version.current) setBusy(false);
    }
  }
  return (
    <section ref={root} className="activity" aria-label="Recent learning activity">
      <h2>Recent learning activity</h2>
      <p>
        Check accepted learning jobs, including clarification submissions whose
        response was interrupted. Investigations themselves do not create jobs.
      </p>
      <Button kind="tertiary" size="sm" disabled={busy} onClick={() => load()}>
        Refresh learning activity
      </Button>
      {busy && <p role="status">Loading learning activity…</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {jobs?.length === 0 && <p>No learning jobs are available.</p>}
      {!selected && jobs?.map((job) => (
        <div className="record activity-job" key={job.job_id} onClick={() => { if (!busy) void inspect(job.job_id); }}>
          <Button
            kind="ghost"
            size="sm"
            disabled={busy}
            data-job-id={job.job_id}
          >
            {job.job_id}
          </Button>
          <p>
            {job.status.replaceAll("_", " ")}
            {job.accepted_at
              ? ` · ${new Date(job.accepted_at).toLocaleString()}`
              : ""}
          </p>
        </div>
      ))}
      {!selected && next && (
        <Button
          kind="ghost"
          size="sm"
          disabled={busy}
          onClick={() => load(next)}
        >
          Next activity page
        </Button>
      )}
      {selected && (
        <section aria-label="Learning job details" tabIndex={-1}>
          <Button kind="ghost" size="sm" onClick={backToActivity}>Back to activity</Button>
          <h3>{selected.job_id}</h3>
          <p>Status: {selected.status.replaceAll("_", " ")}</p>
          {selected.batch?.conversation_id && (
            <p className="muted">
              Source conversation: {selected.batch.conversation_id}
            </p>
          )}
          {selected.result_status === "pending_evidence" && (
            <p>Candidate results await evidence validation.</p>
          )}
          {selected.error_code && <p>Failure code: {selected.error_code}</p>}
          <h3>Reported memory results</h3>
          {selected.result_refs?.length ? (
            <ul>
              {selected.result_refs.map((item) => (
                <li key={item.entity_id}>{item.entity_id}</li>
              ))}
            </ul>
          ) : (
            <p>No memory results reported.</p>
          )}
          <p className="muted">
            Processing completion does not establish that a response improved.
            Inspect current memory and supporting evidence.
          </p>
          <Button
            kind="ghost"
            size="sm"
            disabled={busy}
            onClick={() => inspect(selected.job_id)}
          >
            Refresh job status
          </Button>
        </section>
      )}
    </section>
  );
}
