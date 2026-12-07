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
      let data;
      if (url.pathname.endsWith("/capabilities"))
        data = {
          history_mode: "external",
          auth_mode: mode,
          operations: enabled ? ["list_jobs", "read_job"] : [],
          input_retention: { max_age_seconds: 3600, purges_payload: true },
        };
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
    if (!["index.html", "app.css", "app.js", "model.mjs"].includes(name)) {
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
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
