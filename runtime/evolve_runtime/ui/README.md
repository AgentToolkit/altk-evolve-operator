# Evolve memory workspace

The current Carbon React workspace is built from `runtime/frontend` and served by
the runtime at `/ui/`. The memory browser leads with the selected belief and a source excerpt; source browsing is separate from the technical record. Ask Evolve opens alongside it at full reading height on desktop, with a direct answer and source links. Full evidence and coverage limits have a separate reading view. The inspector selects the first available memory. It uses the
runtime's authenticated, user-scoped API; it does not mount the legacy global
namespace dashboard API. The previous static files in this directory remain a
source-development fallback when the built frontend is absent.

## Personal memory and administration

**My memory** in the header returns to the personal memory page. Its inline
switch controls whether agents can save and use that user's memories. Turning it
off also disables Ask Evolve and memory-writing actions; browsing, inspecting,
and deleting existing memories remain available. The application-wide setting
can override the personal preference.

Administration opens on application availability and reported records, with user
lookup and configuration as onward tasks. It does not treat an enabled switch,
record count, or retention success as evidence of learning or retrieval health.
Administrators can browse observed accounts, search an account ID, or paste a
conversation link containing a `conversation` query parameter. Accounts can be
found from preferences or processing history even when no memories were saved.
Read-only checks show effective preferences, scoped processing outcomes and the
current presence of reported results. Missing history does not prove a conversation
was never sent; a missing result does not establish why it disappeared. The UI
separates current settings from historical outcomes and offers a copyable support
summary. Contents, source payloads and arbitrary exception text are excluded.
Missing access timestamps remain “Not recorded.”

Retention presents a selected policy's consequences and automatic-run state,
then a non-mutating preview before applying the policy. Reports stay attached to
their policy; changing the selection cannot reuse another policy's preview.
Policy definitions are namespace-shared; schedules and execution are scoped to
the application. Enterprise provisioning and role assignment remain private hub
responsibilities.

## Build and serve

```sh
cd runtime/frontend
npm ci
npm run build
```

The build writes `runtime/evolve_runtime/ui/dist`, which is ignored by Git and
included in Python distributions through package data. The runtime Dockerfile
builds these assets in a Node stage before installing the Python runtime. No
frontend dependencies or source fixtures are loaded from a CDN at runtime.

Use the local Compose example for the configured runtime and database. Frontend
changes alone can be developed with the Vite proxy described in the frontend
package. The build and scoped API are the same for Local and OIDC deployments.
Identity is never selected by a memory-list request body. Empty results and
unavailable evidence are represented explicitly rather than fabricated.

## Historical static UI

The following documents the previous source-development fallback, not the new
Carbon implementation:

# Evolve learning workspace

This small static management view is served by the runtime at `/ui/`. It inspects
learning jobs and authorized result memories using the scoped `/api/evolve` API.
It does not mount the legacy global-client dashboard API, configure connectors,
submit work, or implement the full memory-management product.

The runtime host owns static mounting and Python package-data inclusion. Include
`evolve_runtime/ui/*` in the runtime distribution. Assets have no CDN requests,
external fonts, framework runtime, or build step. Keep API read models independent
of presentation so the upstream React UI can adopt them when the broader managed
experience is integrated.

## API contract

- `GET /api/evolve/capabilities`: `history_mode`, `auth_mode`, `operations`,
  `input_retention`. The UI fetches jobs only when `list_jobs` is advertised.
- `GET /api/evolve/learning-jobs[?cursor=...]`: `{items: JobView[], next_cursor}`.
  The count labels loaded rows, not a server total.
- `GET /api/evolve/learning-jobs/{id}`: job status, timestamps, pinned profile,
  attempts, processor checkpoints, result references and sanitized failure code.
- `GET /api/evolve/memory/entities/{id}`: authorized memory content on explicit
  selection. URLs are constructed from encoded IDs, not arbitrary returned URLs.

The evidence section shows batch references and, when provided, the retained
`job.evidence` reference: source/conversation IDs, source revision, content digest,
opaque source reference, contributing event IDs and supporting-context IDs. Source
references remain non-navigable text. Raw source payloads and arbitrary metadata
are excluded. These references do not establish verified claim-level support;
source excerpts and current validity still require a separate resolution API.
Do not infer evidence validity from job success or fabricate missing fields.

OIDC access tokens are entered into a password field, moved to page memory, and
immediately cleared from the field. They are never stored in web storage, URLs,
logs, cookies or generated source. Disconnect/pagehide abort pending requests and
clear credentials, job details and content. Local mode sends no credentials and
has a fixed identity. Failed authentication never retries in Local mode. The server
continues to enforce authorization independently of the UI capability gates.

All API text is rendered with DOM `textContent`; raw response bodies, arbitrary
metadata, source payloads and provider errors are not displayed. Result memory
content appears only after the server authorizes its dedicated read request.

## Checks

The projection tests use only Node built-ins:

```sh
node --test runtime/tests/ui/model.test.mjs
```

Browser checks use optional Playwright installed outside runtime dependencies:

```sh
npm install --prefix work/ui-browser --no-audit --no-fund playwright@1.58.2
# Install a Playwright browser, or set CHROME_EXECUTABLE to an installed Chrome.
work/ui-browser/node_modules/.bin/playwright install chromium
PLAYWRIGHT_MODULE="$PWD/work/ui-browser/node_modules/playwright/index.mjs" \
  node --test runtime/tests/ui/browser.test.mjs
```

The browser fixture uses only synthetic data and a randomly generated test token.
It checks authenticated requests, token-field clearing, no storage persistence,
Local behavior, no authentication fallback, capability gating, text-only rendering
of malicious strings, authorized result reads and disconnect clearing. A fixture
pass is UI integration evidence, not live durable-learning acceptance.

A `pending_evidence` result status is shown as an unpublished candidate, with
memory-content reads disabled. Processing success never asserts evidence validity
or publication to normal memory retrieval.

## Real-runtime acceptance (2026-12-08)

The Carbon app was exercised against the local managed runtime, including default
selection, real verified source quotes, search, resizing, credential clearing, and
mobile layout. A separate disposable namespace accepted a real user trajectory,
learned and verified a notebook preference, and answered a source-evidence question
using the configured `Azure/gpt-4.1` provider. A submitted clarification passed
through the existing managed-history worker and verified-publication conflict
resolution: the corrected green preference served, the blue-only fact was retired,
and the new user event supplied direct supporting evidence. The original source
was marked unsupported rather than silently rewritten.

Corrections currently require managed history, a learned memory, write permission,
and no legal hold. External-history and manually authored memory corrections are
not advertised as supported through this workflow. Investigations remain stateless
read-only requests; only actual clarification processing uses existing learning
jobs. UI job activity supports recovery after a lost response. Local acceptance
artifacts remain under ignored `work/ui-acceptance/`. This is development acceptance,
not production load/failover qualification.
