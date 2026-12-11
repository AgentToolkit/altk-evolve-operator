import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { UserDiagnostics } from "./UserDiagnostics";
import type { Api } from "./api";

const detail = {
  user_id: "account-42", memory_count: 0,
  preferences: { instance_enabled: true, user_enabled: false, effective_enabled: false },
  findings: [{ code: "personal_off", message: "Personal memory is off.", next_action: "Ask the user to turn on Memory for me in their memory settings." }],
  jobs: [{ job_id: "request-1", status: "failed", accepted_at: "2026-12-08T10:00:00Z", conversation_id: "conversation-7", result_count: 2, result_status: "pending_evidence", present_result_count: 1, missing_result_count: 1 }],
};
describe("user memory support", () => {
  it("opens the conversation selected from the learning timeline", async () => {
    const api = vi.fn(async (path: string) => path.endsWith("admin_list_users") ? { items: [] } : detail);
    render(<UserDiagnostics api={api as Api} initialOwner="account-42" initialConversation="conversation-7" />);
    await screen.findByRole("region", { name: "Evidence checkpoints" });
    expect(api).toHaveBeenCalledWith("/actions/admin_read_user_diagnostics", { user_id: "account-42", conversation_id: "conversation-7", limit: 20 }, expect.any(AbortSignal));
  });

  it("explains missing historical results without attributing them to current settings", async () => {
    const api = vi.fn(async (path: string) => path.endsWith("admin_list_users") ? { items: [] } : {
      ...detail, preferences: { instance_enabled: false, user_enabled: false, effective_enabled: false },
      findings: [
        { code: "user_memory_off", message: "", next_action: "" },
        { code: "application_memory_off", message: "", next_action: "" },
        { code: "results_missing", message: "", next_action: "" },
      ],
    });
    render(<UserDiagnostics api={api as Api} initialOwner="account-42" />);
    expect(await screen.findByRole("heading", { name: "Some reported memories are no longer in the current records." })).toBeVisible();
    expect(screen.getByText(/These are current settings, not proof/)).toBeVisible();
    expect(screen.getByText(/They can check removal history/)).toBeVisible();
    expect(screen.getByText("Application memory is off.")).not.toBeVisible();
    fireEvent.click(screen.getByText("Other findings (2)"));
    expect(screen.getByText("Application memory is off.")).toBeVisible();
    expect(screen.getByText("Personal memory is off.")).toBeVisible();
  });
  it("keeps a conversation search scoped and copies safe support references", async () => {
    const writeText = vi.fn(async (_value: string) => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const api = vi.fn(async (path: string, body: any) => path.endsWith("admin_list_users") ? { items: body.query ? [{ user_id: "account-42", memory_count: 0, learning_job_count: 1, matched_conversation_id: "conversation-7" }] : [] } : detail);
    render(<UserDiagnostics api={api as Api} />);
    await screen.findByText(/No accounts have been recorded/);
    fireEvent.change(screen.getByRole("textbox", { name: "Account ID or conversation reference" }), { target: { value: "http://localhost:18084/?conversation=conversation-7" } });
    fireEvent.click(screen.getByRole("button", { name: "Find user" }));
    await screen.findByRole("button", { name: "account-42" });
    expect(api).toHaveBeenCalledWith("/actions/admin_list_users", { query: "conversation-7", limit: 50 }, expect.any(AbortSignal));
    await screen.findByRole("region", { name: "Evidence checkpoints" });
    expect(api).toHaveBeenLastCalledWith("/actions/admin_read_user_diagnostics", { user_id: "account-42", conversation_id: "conversation-7", limit: 20 }, expect.any(AbortSignal));
    expect(screen.getByText("Showing conversation: conversation-7")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show latest activity" }));
    await waitFor(() => expect(api).toHaveBeenLastCalledWith("/actions/admin_read_user_diagnostics", { user_id: "account-42", limit: 20 }, expect.any(AbortSignal)));
    fireEvent.click(await screen.findByText("Browse recorded conversations (1)"));
    fireEvent.click(await screen.findByRole("button", { name: "Check this conversation: conversation-7" }));
    await waitFor(() => expect(api).toHaveBeenLastCalledWith("/actions/admin_read_user_diagnostics", { user_id: "account-42", conversation_id: "conversation-7", limit: 20 }, expect.any(AbortSignal)));
    fireEvent.click(await screen.findByRole("button", { name: "Copy support summary" }));
    expect(await screen.findByText(/Support summary copied/)).toBeVisible();
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("Processing reference: request-1; conversation: conversation-7"));
    const summary = writeText.mock.calls[0][0] as string;
    expect(summary).toContain("Checked at:");
    expect(summary).toContain("Activity: conversation conversation-7");
    expect(summary).toContain("results: 2; evidence: pending_evidence; present: 1; missing: 1");
    expect(summary).toContain("accepted: 2026-12-08T10:00:00Z");
    expect(summary).toContain("Personal memory is off.");
    fireEvent.click(screen.getByRole("button", { name: "View support details" }));
    expect(screen.getByRole("dialog", { name: "Support details" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Support details" })).not.toBeInTheDocument());
  });
  it("lets an administrator choose a zero-memory account and get a concrete next step without private content or mutations", async () => {
    const api = vi.fn(async (path: string) => path.endsWith("admin_list_users") ? { items: [{ user_id: "account-42", memory_count: 0, learning_job_count: 1 }] } : detail);
    render(<UserDiagnostics api={api as Api} />);
    fireEvent.click(await screen.findByRole("button", { name: "account-42" }));
    fireEvent.click(await screen.findByRole("button", { name: "Check learning" }));
    expect(await screen.findByText("Personal memory is off.")).toBeVisible();
    expect(screen.getByText("Ask the user to turn on Memory for me in their memory settings.")).toBeVisible();
    expect(within(screen.getByRole("region", { name: "Evidence checkpoints" })).getByText("Processing failed")).toBeVisible();
    expect(screen.getByText("Conversation: conversation-7")).not.toBeVisible();
    fireEvent.click(screen.getByText("Browse recorded conversations (1)"));
    expect(screen.getByText("Conversation: conversation-7")).toBeVisible();
    expect(api.mock.calls.map(([path]) => path)).toEqual(["/actions/admin_list_users", "/actions/admin_read_user_diagnostics"]);
  });
  it("searches by a conversation reference and gives useful guidance when there is no match", async () => {
    const api = vi.fn(async () => ({ items: [] }));
    render(<UserDiagnostics api={api as Api} />);
    await screen.findByText(/No accounts have been recorded/);
    fireEvent.change(screen.getByRole("textbox", { name: "Account ID or conversation reference" }), { target: { value: "conversation-unknown" } });
    fireEvent.click(screen.getByRole("button", { name: "Find user" }));
    expect(await screen.findByText(/No matching accounts/)).toBeVisible();
    expect(api).toHaveBeenLastCalledWith("/actions/admin_list_users", { query: "conversation-unknown", limit: 50 }, expect.any(AbortSignal));
  });
  it("clears old personal settings while another account loads and ignores a late response", async () => {
    let resolveFirst: (value: unknown) => void = () => {};
    const api = vi.fn(async (path: string, body: any) => {
      if (path.endsWith("admin_list_users")) return { items: ["first", "second"].map(user_id => ({ user_id, memory_count: 0, learning_job_count: 0 })) };
      if (body.user_id === "first") return new Promise(resolve => { resolveFirst = resolve; });
      return { ...detail, user_id: "second", findings: [{ code: "second", message: "Second account checked.", next_action: "Check the latest conversation." }] };
    });
    render(<UserDiagnostics api={api as Api} />);
    fireEvent.click(await screen.findByRole("button", { name: "first" }));
    fireEvent.click(screen.getByRole("button", { name: "second" }));
    fireEvent.click(await screen.findByRole("button", { name: "Check learning" }));
    expect(await screen.findByText("Second account checked.")).toBeVisible();
    resolveFirst(detail);
    await waitFor(() => expect(screen.queryByText("Personal memory is off.")).not.toBeInTheDocument());
  });
  it("dates old success without claiming current health and leaves missing evidence unknown", async () => {
    const api = vi.fn(async (path: string) => path.endsWith("admin_list_users") ? { items: [] } : {
      ...detail,
      preferences: { instance_enabled: true, user_enabled: true, effective_enabled: true },
      findings: [],
      jobs: [{ job_id: "old", status: "succeeded", accepted_at: "2020-01-01T10:00:00Z", result_count: 2 }],
    });
    render(<UserDiagnostics api={api as Api} initialOwner="account-42" />);
    expect(await screen.findByRole("heading", { name: "We cannot explain the missing memories yet." })).toBeVisible();
    expect(screen.getByText(/Past processing does not confirm that new conversations are working now/)).toBeVisible();
    expect(screen.getByText("Not known — current availability was not fully checked.")).toBeVisible();
    expect(screen.getByText(/These checks show what was learned, not what the agent used/)).toHaveTextContent("application maintainer for its memory-use trace");
    expect(within(screen.getByRole("region", { name: "Conclusion and next step" })).getByText(/2020/)).toBeVisible();
  });
  it("does not equate an empty processing history with no conversation or failed processing", async () => {
    const api = vi.fn(async (path: string) => path.endsWith("admin_list_users") ? { items: [] } : { ...detail, jobs: [], findings: [] });
    render(<UserDiagnostics api={api as Api} initialOwner="account-42" />);
    expect(await screen.findByText(/This does not prove that the user did not have a conversation/)).toBeVisible();
    expect(within(screen.getByRole("region", { name: "Evidence checkpoints" })).getAllByText("Not known — no processing record to check.")).toHaveLength(2);
  });

  it("loads older requests in batches, exposes full references, and resets the limit for another account", async () => {
    const jobs = Array.from({ length: 93 }, (_, index) => ({
      job_id: `request-${index}`, status: "succeeded", result_count: 1,
      accepted_at: "2026-01-01T10:00:00Z", finished_at: "2026-01-01T10:01:00Z",
      conversation_id: `conversation-shared-prefix-${index}`,
    }));
    const api = vi.fn(async (path: string, body: any) => path.endsWith("admin_list_users")
      ? { items: [{ user_id: "second", memory_count: 0, learning_job_count: 0 }] }
      : { ...detail, user_id: body.user_id, findings: [], jobs: body.user_id === "second" ? [] : jobs.slice(0, body.limit), truncated: body.user_id !== "second" && body.limit < jobs.length });
    render(<UserDiagnostics api={api as Api} initialOwner="account-42" />);
    fireEvent.click(await screen.findByText("Browse recorded conversations (20)"));
    expect(screen.getByText("Conversation: conversation-shared-prefix-19")).toBeVisible();
    expect(screen.queryByText("Conversation: conversation-shared-prefix-20")).not.toBeInTheDocument();
    for (const limit of [40, 60, 80, 100]) {
      fireEvent.click(await screen.findByRole("button", { name: "Load older processing records" }));
      await waitFor(() => expect(api).toHaveBeenLastCalledWith("/actions/admin_read_user_diagnostics", { user_id: "account-42", limit }, expect.any(AbortSignal)));
      await screen.findByText(`Browse recorded conversations (${Math.min(limit, 93)})`);
    }
    expect(screen.getByText("Conversation: conversation-shared-prefix-92")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Load older processing records" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "second" }));
    await waitFor(() => expect(api).toHaveBeenLastCalledWith("/actions/admin_read_user_diagnostics", { user_id: "second", limit: 20 }, expect.any(AbortSignal)));
    expect(screen.queryByText("Conversation: conversation-shared-prefix-92")).not.toBeInTheDocument();
  });
  it("explains the history cap without requesting more than 100 records", async () => {
    const api = vi.fn(async (path: string, body: any) => path.endsWith("admin_list_users") ? { items: [] } : {
      ...detail, findings: [], truncated: true,
      jobs: Array.from({ length: body.limit }, (_, index) => ({ job_id: `request-${index}`, status: "queued" })),
    });
    render(<UserDiagnostics api={api as Api} initialOwner="account-42" />);
    fireEvent.click(await screen.findByText("Browse recorded conversations (20)"));
    for (const limit of [40, 60, 80, 100]) {
      fireEvent.click(await screen.findByRole("button", { name: "Load older processing records" }));
      await screen.findByText(`Browse recorded conversations (${limit})`);
    }
    expect(screen.getByText(/Showing the latest 100 processing records/)).toBeVisible();
    expect(screen.getByText(/specific conversation link or complete reference above/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Load older processing records" })).not.toBeInTheDocument();
  });

  it("explains a memory-disabled cancellation before generic cancellation advice while preserving current-on settings", async () => {
    const api = vi.fn(async (path: string) => path.endsWith("admin_list_users") ? { items: [] } : {
      ...detail,
      preferences: { instance_enabled: true, user_enabled: true, effective_enabled: true },
      jobs: [{ job_id: "cancelled-request", status: "cancelled", error_code: "memory_disabled", accepted_at: "2026-01-01T10:00:00Z", conversation_id: "cancelled-conversation" }],
      findings: [
        { code: "cancelled", message: "", next_action: "" },
        { code: "submission_memory_disabled", message: "", next_action: "" },
      ],
    });
    render(<UserDiagnostics api={api as Api} initialOwner="account-42" />);
    expect(await screen.findByRole("heading", { name: "Memory was off when processing was attempted." })).toBeVisible();
    expect(screen.getByText(/Turning memory on now does not change the recorded outcome/)).toBeVisible();
    expect(screen.getByText("Application memory: On · Personal memory: On.")).toBeVisible();
    expect(screen.getByText(/Ask the person who maintains the application why the request was cancelled/)).not.toBeVisible();
    fireEvent.click(screen.getByText("Other findings (1)"));
    expect(screen.getByText(/Processing findings describe the latest recorded attempt/)).toHaveTextContent("Conversation: cancelled-conversation");
  });

});

 it("shows application totals independently of user search and keeps diagnosis out of the default overview", async () => {
   const api = vi.fn(async (path: string, body: any) => path.endsWith("admin_list_users")
     ? { total: body.query ? 1 : 85, next_cursor: "next", items: [{user_id:"account-42", memory_count:0, learning_job_count:1}] }
     : detail);
   render(<UserDiagnostics api={api as Api} inventory={{total:312}} />);
   expect(await screen.findByText("85")).toBeVisible();
   expect(screen.getByText("312")).toBeVisible();
   fireEvent.click(screen.getByRole("button", {name:"account-42"}));
   expect(await screen.findByRole("heading", {name:"Latest learning"})).toBeVisible();
   expect(screen.queryByRole("region", {name:"Conclusion and next step"})).not.toBeInTheDocument();
   fireEvent.change(screen.getByLabelText("Account ID or conversation reference"), {target:{value:"account-42"}});
   fireEvent.click(screen.getByRole("button", {name:"Find user"}));
   await waitFor(() => expect(api).toHaveBeenCalledWith("/actions/admin_list_users", {query:"account-42",limit:50}, expect.any(AbortSignal)));
   expect(screen.getByText("85")).toBeVisible();
 });
