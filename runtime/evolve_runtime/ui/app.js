import { installWorkspace } from "./workspace.js";
import { jobView, entityPath, errorText } from "./model.mjs";

const $ = (id) => document.getElementById(id);
const state = {
  token: "",
  controller: null,
  connected: false,
  capabilities: null,
  jobs: [],
  cursor: null,
  selected: null,
};
const el = (tag, className, content) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
};
const date = (value) =>
  value && !Number.isNaN(Date.parse(value))
    ? new Date(value).toLocaleString()
    : "Not reported";
function notice(message = "", error = false) {
  $("notice").textContent = message;
  $("notice").className = `notice${error ? " error" : ""}`;
  $("notice").hidden = !message;
}
async function api(path, controller = state.controller, options = {}) {
  controller ||= state.controller;
  const headers = { Accept: "application/json" };
  if (options.body) headers["Content-Type"] = "application/json";
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const response = await fetch(`/api/evolve${path}`, {
    headers,
    method: options.method || "GET",
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: controller.signal,
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) {
    // Do not display provider responses, arbitrary server error bodies or tokens.
    const error = new Error("request_failed");
    error.status = response.status;
    throw error;
  }
  return response.json();
}
function badge(status) {
  return el("span", `badge ${status}`, status.replaceAll("_", " "));
}
function fact(label, value) {
  const node = el("div");
  node.append(
    el("div", "fact-label", label),
    el("div", "fact-value", value ?? "Not reported"),
  );
  return node;
}
function capabilities(value) {
  const box = $("capabilities");
  box.replaceChildren();
  const cards = [
    [
      "History ownership",
      value.history_mode === "external"
        ? "Externally managed"
        : value.history_mode === "managed"
          ? "Evolve-managed"
          : "Not reported",
      value.history_mode === "external"
        ? "Your configured source remains authoritative."
        : value.history_mode === "managed"
          ? "Conversation retention is owned by Evolve."
          : "Check the service configuration.",
    ],
    [
      "Authentication",
      value.auth_mode === "Local"
        ? "Local · fixed identity"
        : value.auth_mode === "OIDC"
          ? "Authenticated · OIDC"
          : "Not reported",
      value.auth_mode === "Local"
        ? "Local mode does not isolate multiple users."
        : "The service derives your authorized scope.",
    ],
    [
      "Processing input",
      Number.isFinite(value.input_retention?.max_age_seconds)
        ? `Up to ${value.input_retention.max_age_seconds} seconds`
        : "Policy not reported",
      value.input_retention?.purges_payload === true
        ? "Temporary input is purged under the service policy."
        : "Input lifecycle depends on the service policy.",
    ],
  ];
  for (const [label, title, description] of cards) {
    const card = el("div", "cap-card");
    card.append(
      el("div", "cap-label", label),
      el("div", "cap-value", title),
      el("p", "", description),
    );
    box.append(card);
  }
  box.hidden = false;
}
function renderJobs() {
  $("jobs").replaceChildren();
  $("job-count").textContent =
    `${state.jobs.length} loaded · scoped to your access`;
  $("more-button").hidden = !state.cursor;
  if (!state.jobs.length)
    $("jobs").append(
      el(
        "div",
        "empty",
        "No accepted learning jobs are visible to your current identity.",
      ),
    );
  for (const job of state.jobs) {
    const button = el(
      "button",
      `job${state.selected === job.job_id ? " selected" : ""}`,
    );
    button.type = "button";
    button.setAttribute("aria-pressed", String(state.selected === job.job_id));
    const top = el("div", "job-top");
    top.append(
      el("span", "job-title", job.profile_id || "Learning job"),
      badge(job.status),
    );
    const meta = el("div", "job-meta");
    meta.append(
      el("span", "", date(job.accepted_at)),
      el("span", "", `${job.result_refs.length} results`),
    );
    button.append(top, el("div", "identifier", job.job_id), meta);
    button.addEventListener("click", () => select(job.job_id));
    $("jobs").append(button);
  }
}
function renderDetail(job) {
  const panel = el("div", "detail-content");
  const heading = el("div", "detail-heading");
  heading.append(el("h2", "", "Learning job"), badge(job.status));
  panel.append(heading, el("div", "identifier", job.job_id));
  const facts = el("div", "facts");
  facts.append(
    fact("Accepted", date(job.accepted_at)),
    fact(
      "Finished",
      job.finished_at
        ? date(job.finished_at)
        : ["succeeded", "failed", "cancelled", "expired"].includes(job.status)
          ? "Not reported"
          : "Not finished",
    ),
    fact("Processing profile", job.profile_id || "Not reported"),
    fact("Pinned profile revision", job.profile_revision),
    fact(
      "Attempts",
      job.attempts === null
        ? null
        : `${job.attempts}${job.max_attempts === null ? "" : ` / ${job.max_attempts}`}`,
    ),
    fact("Temporary input expires", date(job.input_expires_at)),
  );
  panel.append(el("h3", "", "Execution"), facts);
  if (job.error_code)
    panel.append(
      el(
        "div",
        "message failure",
        `Failure code: ${job.error_code}. Detailed provider errors and input are not exposed here.`,
      ),
    );
  panel.append(
    el("h3", "", "Processor checkpoints"),
    el(
      "p",
      "",
      job.completed_processors.length
        ? job.completed_processors.join(", ")
        : "No processor completion reported.",
    ),
  );
  panel.append(el("h3", "", "Processing results"));
  panel.append(
    el(
      "div",
      "message",
      job.result_status === "pending_evidence"
        ? "Awaiting evidence validation. Candidate results are not published to memory retrieval until their supporting evidence is validated."
        : "Job success reports processing completion. Result visibility and supporting evidence require separate authorization and validation.",
    ),
  );
  if (!job.result_refs.length)
    panel.append(
      el(
        "div",
        "message",
        job.status === "succeeded"
          ? "Completed with no memory results reported."
          : "No committed memory results reported yet.",
      ),
    );
  for (const result of job.result_refs) {
    const row = el("div", "result");
    const button = el("button", "", result.entity_id);
    button.type = "button";
    button.disabled =
      job.result_status === "pending_evidence" &&
      !state.capabilities?.operations?.includes("inspect_memory_evidence");
    const content = el(
      "p",
      "",
      result.processor_id
        ? `Processor: ${result.processor_id}`
        : "Result reported by the learning service.",
    );
    button.addEventListener("click", async () => {
      const controller = state.controller;
      button.disabled = true;
      try {
        const inspect = state.capabilities?.operations?.includes(
          "inspect_memory_evidence",
        );
        const memory = inspect
          ? await api("/actions/inspect_memory_evidence", controller, {
              method: "POST",
              body: { entity_id: result.entity_id },
            })
          : await api(entityPath(result.entity_id), controller);
        if (controller !== state.controller || state.selected !== job.job_id)
          return;
        content.textContent = memory.verification
          ? `Claim: ${typeof memory.content === "string" ? memory.content : "Not available"}. Evidence state: ${memory.verification}. ${memory.quotes?.map((q) => `${q.event_id}: ${q.quote}`).join(" · ") || "No currently authorized excerpts."}`
          : typeof memory.content === "string"
            ? memory.content
            : typeof memory.content_preview === "string"
              ? memory.content_preview
              : "This API response does not expose readable memory content.";
      } catch (error) {
        if (error.name !== "AbortError") content.textContent = errorText(error);
      } finally {
        button.disabled = false;
      }
    });
    row.append(button, content);
    panel.append(row);
  }
  panel.append(el("h3", "", "Source references"));
  const evidence = el("div", "evidence");
  for (const [label, value] of [
    ["Source", job.batch.source],
    ["Conversation", job.batch.conversation_id],
    ["Batch", job.batch.batch_id],
    ["Input revision", job.batch.revision],
  ]) {
    if (value) evidence.append(el("p", "", `${label}: ${value}`));
  }
  if (job.evidence) {
    evidence.append(el("h3", "", "Retained evidence reference"));
    for (const [label, value] of [
      ["Evidence source", job.evidence.source_id],
      ["Evidence conversation", job.evidence.conversation_id],
      ["Source revision", job.evidence.source_revision],
      ["Content digest", job.evidence.content_digest],
      ["Source reference", job.evidence.source_ref],
    ]) {
      if (value) evidence.append(el("p", "", `${label}: ${value}`));
    }
    for (const [label, ids] of [
      ["Contributing events", job.evidence.event_ids],
      ["Supporting context events", job.evidence.context_event_ids],
    ]) {
      const detail = el("details", "event-ids");
      detail.append(el("summary", "", `${label} (${ids.length})`));
      if (ids.length) {
        const list = el("ul");
        for (const id of ids) list.append(el("li", "identifier", id));
        detail.append(list);
      } else detail.append(el("p", "", "None recorded."));
      evidence.append(detail);
    }
    evidence.append(
      el(
        "p",
        "",
        "Retained references identify the submitted evidence; they are not verified supporting evidence for each claim. Source excerpts and current validity are not exposed by this response. The source reference is displayed as text only.",
      ),
    );
  } else {
    evidence.append(
      el(
        "p",
        "",
        "These are batch references, not verified supporting evidence. This service response does not expose an evidence reference, source excerpts, or validity state.",
      ),
    );
  }
  panel.append(evidence);
  for (const [operation, label] of [
    ["cancel_job", "Cancel job"],
    ["retry_job", "Retry job"],
  ]) {
    if (!state.capabilities?.operations?.includes(operation)) continue;
    const button = el("button", "secondary", label);
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await api(
          `/learning-jobs/${encodeURIComponent(job.job_id)}/${operation === "cancel_job" ? "cancel" : "retry"}`,
          null,
          { method: "POST", body: { expected_revision: job.revision } },
        );
        await select(job.job_id);
      } catch (error) {
        notice(errorText(error), true);
        button.disabled = false;
      }
    });
    panel.append(button);
  }
  $("detail").replaceChildren(panel);
}
async function select(id) {
  state.selected = id;
  renderJobs();
  const controller = state.controller;
  $("detail").replaceChildren(el("div", "empty", "Loading job…"));
  try {
    const job = jobView(
      await api(`/learning-jobs/${encodeURIComponent(id)}`, controller),
    );
    if (state.controller === controller && state.selected === id)
      renderDetail(job);
  } catch (error) {
    if (
      error.name !== "AbortError" &&
      state.controller === controller &&
      state.selected === id
    )
      $("detail").replaceChildren(el("div", "empty", errorText(error)));
  }
}
async function loadJobs(append = false) {
  const controller = state.controller;
  $("refresh-button").disabled = true;
  $("more-button").disabled = true;
  try {
    const result = await api(
      `/learning-jobs${append && state.cursor ? `?cursor=${encodeURIComponent(state.cursor)}` : ""}`,
      controller,
    );
    if (controller !== state.controller) return;
    if (!Array.isArray(result.items)) throw new Error("invalid_response");
    const items = result.items.map(jobView);
    state.jobs = [
      ...new Map(
        [...(append ? state.jobs : []), ...items].map((job) => [
          job.job_id,
          job,
        ]),
      ).values(),
    ];
    state.cursor =
      typeof result.next_cursor === "string" ? result.next_cursor : null;
    renderJobs();
    notice();
    if (state.selected) await select(state.selected);
  } catch (error) {
    if (error.name !== "AbortError" && controller === state.controller)
      notice(errorText(error), true);
  } finally {
    if (controller === state.controller) {
      $("refresh-button").disabled = false;
      $("more-button").disabled = false;
    }
  }
}
function disconnect() {
  state.controller?.abort();
  state.token = "";
  state.connected = false;
  state.capabilities = null;
  state.jobs = [];
  state.cursor = null;
  state.selected = null;
  $("token").value = "";
  $("connection-badge").className = "badge";
  $("connection-badge").textContent = "Disconnected";
  $("capabilities").hidden = true;
  $("management-workspace").replaceChildren();
  $("management-workspace").hidden = true;
  $("disconnect-button").hidden = true;
  $("refresh-button").disabled = true;
  $("more-button").hidden = true;
  $("jobs").replaceChildren(el("div", "empty", "Connect to view your work."));
  $("job-count").textContent = "Connect to view your work.";
  $("detail").replaceChildren(
    el(
      "div",
      "empty detail-empty",
      "Select a learning job to inspect its results.",
    ),
  );
  notice();
}
$("connect-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const token = $("token").value.trim();
  disconnect();
  state.token = token;
  state.controller = new AbortController();
  const controller = state.controller;
  $("connect-button").disabled = true;
  try {
    const result = await api("/capabilities", controller);
    if (controller !== state.controller) return;
    state.connected = true;
    state.capabilities = result;
    capabilities(result);
    const openapi = await api("/openapi.json", controller);
    if (controller !== state.controller) return;
    $("connection-badge").className = "badge connected";
    $("connection-badge").textContent = "Connected";
    $("disconnect-button").hidden = false;
    if (
      Array.isArray(result.operations) &&
      result.operations.includes("list_jobs")
    )
      await loadJobs();
    else {
      $("jobs").replaceChildren(
        el(
          "div",
          "empty",
          "Learning-job inspection is not advertised for this deployment.",
        ),
      );
      $("job-count").textContent = "Operation unavailable";
      notice(
        "Connected. This deployment does not advertise learning-job inspection.",
      );
    }
    if (controller !== state.controller) return;
    // Workspace mounting starts its initial memory read. Finish the job read
    // first so a deployment with one exclusive client can load both panels.
    installWorkspace({
      container: $("management-workspace"),
      api,
      capabilities: result,
      openapi,
    });
  } catch (error) {
    if (error.name !== "AbortError" && controller === state.controller) {
      disconnect();
      notice(errorText(error), true);
    }
  } finally {
    $("connect-button").disabled = false;
  }
});
$("disconnect-button").addEventListener("click", disconnect);
$("refresh-button").addEventListener("click", () => loadJobs());
$("more-button").addEventListener("click", () => loadJobs(true));
window.addEventListener("pagehide", disconnect);
