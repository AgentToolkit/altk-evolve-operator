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
