import test from "node:test";
import assert from "node:assert/strict";
import {
  jobView,
  entityPath,
  errorText,
} from "../../evolve_runtime/ui/model.mjs";

test("job projection excludes input, provider failures and server supplied URLs", () => {
  const receipt = jobView({
    job_id: "opaque-id",
    status: "succeeded",
    profile_revision: 2,
    trajectory: { messages: ["private text"] },
    error_message: "provider detail",
    access_token: "secret",
    status_url: "https://untrusted.example",
    batch: { source: "fixture", secret: "secret" },
    result_refs: [
      {
        entity_id: "memory-1",
        processor_id: "facts",
        url: "javascript:alert(1)",
      },
    ],
  });
  assert.equal(receipt.profile_revision, 2);
  assert.deepEqual(receipt.result_refs, [
    { entity_id: "memory-1", processor_id: "facts" },
  ]);
  assert.equal(JSON.stringify(receipt).includes("secret"), false);
  assert.equal(JSON.stringify(receipt).includes("provider detail"), false);
  assert.equal(JSON.stringify(receipt).includes("untrusted"), false);
});

test("result links always remain under scoped memory API", () => {
  assert.equal(
    entityPath("https://evil.example/../x?token=y"),
    "/memory/entities/https%3A%2F%2Fevil.example%2F..%2Fx%3Ftoken%3Dy",
  );
  assert.throws(() => entityPath(""));
});

test("unrecognized or incomplete status is not presented as successful", () => {
  const view = jobView({ job_id: "x", status: "<script>", attempts: -1 });
  assert.equal(view.status, "unknown");
  assert.equal(view.attempts, null);
  assert.deepEqual(view.result_refs, []);
  assert.throws(() => jobView({ status: "succeeded" }));
});

test("HTTP error presentation never includes an arbitrary backend message", () => {
  assert.match(errorText({ status: 403, message: "secret" }), /Access denied/);
  assert.equal(
    errorText({ status: 500, message: "secret" }).includes("secret"),
    false,
  );
});

test("evidence preserves contributing/context identities but excludes raw payload and validity assertions", () => {
  const evidence = jobView({
    job_id: "job-1",
    evidence: {
      source_id: "source-1",
      conversation_id: "conversation-1",
      event_ids: ["event-1"],
      context_event_ids: ["context-1"],
      source_revision: "revision-2",
      content_digest: "a".repeat(64),
      source_ref: "javascript:alert(1)",
      raw_payload: "private input",
      verified: true,
    },
  }).evidence;
  assert.deepEqual(evidence.event_ids, ["event-1"]);
  assert.deepEqual(evidence.context_event_ids, ["context-1"]);
  assert.equal(evidence.source_ref, "javascript:alert(1)");
  assert.equal(evidence.content_digest, "a".repeat(64));
  assert.equal("raw_payload" in evidence, false);
  assert.equal("verified" in evidence, false);
  assert.equal(jobView({ job_id: "job-1" }).evidence, null);
});
