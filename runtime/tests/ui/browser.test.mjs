// Optional browser integration check: PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs
// CHROME_EXECUTABLE=/path/to/chrome node --test runtime/tests/ui/browser.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const assetRoot = new URL("../../evolve_runtime/ui/", import.meta.url);

test("scoped management UI handles authentication, result access, capability gates and disconnect", async () => {
  const token = randomBytes(24).toString("hex");
  const requests = [];
  let mode = "OIDC";
  let enabled = true;
  let deny = false;
  let activeInitialReads = 0;
  let overlappingInitialReads = 0;
  const job = {
    job_id: "job-1",
    status: "succeeded",
    accepted_at: "2026-01-01T12:00:00Z",
    profile_id: "<img src=x onerror=alert(1)>",
    profile_revision: 1,
    attempts: 1,
    max_attempts: 3,
    completed_processors: ["facts"],
    result_refs: [
      {
        entity_id: "memory-1",
        processor_id: "facts",
        url: "https://untrusted.invalid",
      },
    ],
    batch: {
      source: "synthetic fixture",
      conversation_id: "conversation-1",
      batch_id: "turn-1",
      revision: "digest-1",
    },
    error_message: "DO NOT DISPLAY PROVIDER DETAIL",
    trajectory: { messages: ["DO NOT DISPLAY INPUT"] },
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/api/evolve")) {
      requests.push({ path: url.pathname, auth: req.headers.authorization });
      res.setHeader("Content-Type", "application/json");
      if (
        deny ||
        (mode === "OIDC" && req.headers.authorization !== `Bearer ${token}`)
      ) {
        res.statusCode = 403;
        res.end(JSON.stringify({ detail: "DO NOT DISPLAY PROVIDER DETAIL" }));
        return;
      }
      if (["/api/evolve/learning-jobs", "/api/evolve/actions/list_memories"].includes(url.pathname)) {
        if (activeInitialReads) overlappingInitialReads++;
        activeInitialReads++;
        res.once("finish", () => activeInitialReads--);
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      let data;
      if (url.pathname.endsWith("/capabilities"))
        data = {
          history_mode: "external",
          auth_mode: mode,
          operations: enabled
            ? [
                "list_jobs",
                "read_job",
                "read_processing_profile",
                ...(mode === "Local"
                  ? [
                      "list_memories",
                      "inspect_memory_evidence",
                      "edit_memory_content",
                      "delete_memory",
                    ]
                  : []),
              ]
            : [],
          input_retention: { max_age_seconds: 3600, purges_payload: true },
        };
      else if (url.pathname.endsWith("/openapi.json")) {
        const operation = (properties, required = Object.keys(properties)) => ({
          post: {
            requestBody: {
              content: {
                "application/json": {
                  schema: { type: "object", properties, required },
                },
              },
            },
          },
        });
        data = {
          paths: {
            "/api/evolve/actions/read_processing_profile": operation({
              profile_id: { type: "string" },
            }),
            "/api/evolve/actions/list_memories": operation({}),
            "/api/evolve/actions/inspect_memory_evidence": operation({
              entity_id: { type: "string" },
            }),
            "/api/evolve/actions/edit_memory_content": operation({
              entity_id: { type: "string" },
              content: { type: "string" },
              expected_revision: { type: "string" },
            }),
            "/api/evolve/actions/delete_memory": operation({
              entity_id: { type: "string" },
            }),
          },
        };
      } else if (url.pathname.endsWith("/actions/list_memories"))
        data = {
          items: [
            {
              id: "memory-1",
              type: "fact",
              content: "Manage this memory",
              metadata: { title: "My preference" },
            },
          ],
        };
      else if (url.pathname.endsWith("/actions/inspect_memory_evidence"))
        data = {
          entity_id: "memory-1",
          content: "Manage this memory",
          revision: "current-record-revision",
          verification: "verified",
          quotes: [{ event_id: "event-1", quote: "Exact supporting text" }],
        };
      else if (url.pathname.endsWith("/actions/edit_memory_content")) {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw);
        requests.at(-1).body = body;
        data = { entity_id: body.entity_id, verification: "pending" };
      } else if (url.pathname.endsWith("/actions/read_processing_profile"))
        data = { profile_id: "mine", revision: 2 };
      else if (url.pathname.endsWith("/learning-jobs"))
        data = { items: [job], next_cursor: null };
      else if (url.pathname.endsWith("/learning-jobs/job-1")) data = job;
      else if (url.pathname.endsWith("/memory/entities/memory-1"))
        data = { id: "memory-1", content: "Synthetic derived memory." };
      else {
        res.statusCode = 404;
        data = { detail: "missing" };
      }
      res.end(JSON.stringify(data));
      return;
    }
    const name =
      url.pathname === "/ui/" ? "index.html" : url.pathname.split("/").at(-1);
    if (
      ![
        "index.html",
        "app.css",
        "app.js",
        "model.mjs",
        "workspace.js",
      ].includes(name)
    ) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader(
      "Content-Type",
      name.endsWith(".html")
        ? "text/html"
        : name.endsWith(".css")
          ? "text/css"
          : "application/javascript",
    );
    res.end(await readFile(new URL(name, assetRoot)));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROME_EXECUTABLE || undefined,
  });
  const page = await browser.newPage({
    viewport: { width: 1400, height: 1000 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/ui/`);
    await page.getByLabel("Access token", { exact: true }).fill(token);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await page.getByRole("button", { name: /<img src=x/ }).waitFor();
    assert.equal(
      await page.getByLabel("Access token", { exact: true }).inputValue(),
      "",
    );
    assert.equal(await page.locator("#jobs img").count(), 0);
    await page.getByRole("button", { name: /<img src=x/ }).click();
    await page.getByRole("button", { name: "memory-1", exact: true }).click();
    await page
      .getByText("Synthetic derived memory.", { exact: true })
      .waitFor();
    assert.match(
      await page.locator("#detail").innerText(),
      /not verified supporting evidence/,
    );
    assert.doesNotMatch(
      await page.locator("body").innerText(),
      /DO NOT DISPLAY/,
    );
    assert.deepEqual(
      await page.evaluate(() => ({
        local: localStorage.length,
        session: sessionStorage.length,
      })),
      { local: 0, session: 0 },
    );
    assert(requests.every((request) => request.auth === `Bearer ${token}`));
    job.result_status = "pending_evidence";
    job.evidence = {
      source_id: "source-1",
      conversation_id: "conversation-1",
      event_ids: ["new-event-1"],
      context_event_ids: ["context-event-1"],
      source_revision: "revision-2",
      content_digest: "a".repeat(64),
      source_ref: "javascript:alert(1)",
      raw_payload: "DO NOT DISPLAY INPUT",
    };
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await page.getByText(/Awaiting evidence validation/).waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "memory-1", exact: true })
        .isDisabled(),
      true,
    );
    await page
      .getByText("Retained evidence reference", { exact: true })
      .waitFor();
    assert.match(
      await page.locator("#detail").innerText(),
      /Source revision: revision-2/,
    );
    assert.equal(
      await page.locator("#detail a").count(),
      0,
      "opaque source references must not become links",
    );
    await page
      .locator("summary")
      .filter({ hasText: "Contributing events (1)" })
      .click();
    await page.getByText("new-event-1", { exact: true }).waitFor();
    assert.doesNotMatch(
      await page.locator("#detail").innerText(),
      /DO NOT DISPLAY INPUT/,
    );
    if (process.env.UI_SCREENSHOT)
      await page.screenshot({
        path: process.env.UI_SCREENSHOT,
        fullPage: true,
      });
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    assert.doesNotMatch(
      await page.locator("body").innerText(),
      /Synthetic derived memory|conversation-1/,
    );
    mode = "Local";
    requests.length = 0;
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await page.getByText("Local · fixed identity", { exact: true }).waitFor();
    assert(requests.every((request) => request.auth === undefined));
    await page.getByRole("button", { name: "Memories", exact: true }).click();
    await page
      .getByRole("heading", { name: "My preference", exact: true })
      .waitFor();
    await page.getByRole("button", { name: "Evidence", exact: true }).click();
    await page.getByText("Exact supporting text", { exact: true }).waitFor();
    await page
      .getByRole("button", { name: "Edit this memory", exact: true })
      .click();
    assert.equal(
      await page.getByLabel("Entity id", { exact: true }).inputValue(),
      "memory-1",
    );
    assert.equal(
      await page.getByLabel("Expected revision", { exact: true }).inputValue(),
      "current-record-revision",
    );
    await page.getByLabel("Content", { exact: true }).fill("Updated statement");
    await page
      .getByRole("button", { name: "Edit content and revalidate", exact: true })
      .click();
    await page.getByText("pending", { exact: true }).waitFor();
    const edited = requests.find((request) =>
      request.path.endsWith("/actions/edit_memory_content"),
    );
    assert.equal(edited.body.content, "Updated statement");
    await page
      .getByLabel("Memory workflow", { exact: true })
      .selectOption("read_processing_profile");
    await page.getByLabel("Profile id", { exact: true }).fill("mine");
    await page
      .getByRole("button", { name: "Read profile", exact: true })
      .click();
    await page.getByText("Revision:", { exact: true }).waitFor();
    assert.match(
      await page.locator("#management-workspace").innerText(),
      /mine/,
    );
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    enabled = false;
    requests.length = 0;
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await page.getByText("Operation unavailable", { exact: true }).waitFor();
    assert.equal(
      requests.filter((request) => request.path.endsWith("/learning-jobs"))
        .length,
      0,
    );
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    deny = true;
    requests.length = 0;
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await page.getByText(/Access denied\. Check the token/).waitFor();
    assert.equal(
      requests.length,
      1,
      "failed authentication must not retry without credentials",
    );
    assert.equal(overlappingInitialReads, 0, "initial jobs and memory reads must fit a single-client pool");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
