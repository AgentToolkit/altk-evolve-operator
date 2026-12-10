import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  it("prioritizes application and personal settings ahead of historical missing results", async () => {
    const api = vi.fn(async (path: string) => path.endsWith("admin_list_users") ? { items: [] } : {
      ...detail, preferences: { instance_enabled: false, user_enabled: false, effective_enabled: false },
      findings: [
        { code: "user_memory_off", message: "", next_action: "" },
        { code: "application_memory_off", message: "", next_action: "" },
        { code: "results_missing", message: "", next_action: "" },
      ],
    });
    render(<UserDiagnostics api={api as Api} initialOwner="account-42" />);
    expect(await screen.findByText("First: Application memory is off.")).toBeVisible();
    expect(screen.getByText("Then: Personal memory is off.")).toBeVisible();
    expect(screen.getByRole("heading", { name: "What happened during processing" })).toBeVisible();
    expect(screen.getByText("Some reported memories are no longer in the current records.")).toBeVisible();
    expect(screen.getByText(/They can check removal history/)).toBeVisible();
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
    await screen.findByText("Processing failed");
    expect(api).toHaveBeenLastCalledWith("/actions/admin_read_user_diagnostics", { user_id: "account-42", conversation_id: "conversation-7", limit: 20 }, expect.any(AbortSignal));
    expect(screen.getByText("Showing conversation: conversation-7")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show latest activity" }));
    await waitFor(() => expect(api).toHaveBeenLastCalledWith("/actions/admin_read_user_diagnostics", { user_id: "account-42", limit: 20 }, expect.any(AbortSignal)));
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
    expect(await screen.findByText("Personal memory is off.")).toBeVisible();
    expect(screen.getByText("Ask the user to turn on Memory for me in their memory settings.")).toBeVisible();
    expect(screen.getByText("Processing failed")).toBeVisible();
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
    expect(await screen.findByText("Second account checked.")).toBeVisible();
    resolveFirst(detail);
    await waitFor(() => expect(screen.queryByText("Personal memory is off.")).not.toBeInTheDocument());
  });
});
