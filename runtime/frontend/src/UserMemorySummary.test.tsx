import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { UserMemorySummary } from "./UserMemorySummary";
import type { Api } from "./api";
const jobs = Array.from({ length: 4 }, (_, i) => ({
  job_id: `job-${i}`,
  conversation_id: `private-reference-${i}`,
  status: i === 0 ? "failed" : "succeeded",
  error_code: i === 0 ? "processing_failed" : null,
  result_count: i === 0 ? null : 2,
  present_result_count: i === 0 ? null : 2,
  accepted_at: `2026-12-0${8 - i}T10:00:00Z`,
}));
const activity = {
  preferences: {
    instance_enabled: true,
    user_enabled: true,
    effective_enabled: true,
  },
  jobs,
};
it("keeps the row short and opens only the chosen attempt for investigation", async () => {
  const api = vi.fn(async () => activity);
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  render(
    <UserMemorySummary api={api as Api} owner="alice" onConfigure={() => {}} />,
  );
  await screen.findByText("Enabled for this user.");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  expect(screen.queryByText(/private-reference/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Learning failed/ }));
  const dialog = screen.getByRole("dialog");
  expect(
    within(dialog).getByRole("region", { name: "Selected learning attempt" }),
  ).toHaveTextContent("why this attempt did not finish");
  fireEvent.click(
    within(dialog).getAllByRole("button", {
      name: /Completed · 2 memory results/,
    })[0],
  );
  expect(
    within(dialog).getByRole("region", { name: "Selected learning attempt" }),
  ).not.toHaveTextContent("did not finish");
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Copy technical details" }),
  );
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining('"job_id": "job-1"'),
    ),
  );
});
it("distinguishes current settings from the cause of an earlier failure", async () => {
  const onConfigure = vi.fn();
  const api = vi.fn(async () => ({
    ...activity,
    preferences: {
      instance_enabled: false,
      user_enabled: true,
      effective_enabled: false,
    },
  }));
  render(
    <UserMemorySummary
      api={api as Api}
      owner="alice"
      onConfigure={onConfigure}
    />,
  );
  await screen.findByText("Off for this application.");
  fireEvent.click(screen.getByRole("button", { name: "Application settings" }));
  expect(onConfigure).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: /Learning failed/ }));
  expect(
    screen.getByRole("region", { name: "Selected learning attempt" }),
  ).not.toHaveTextContent("Memory was off when");
});
it("retains conversation-scoped entry and recovers from a read failure", async () => {
  const api = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(activity);
  render(
    <UserMemorySummary
      api={api as Api}
      owner="alice"
      conversation="conv-7"
      onConfigure={() => {}}
    />,
  );
  await screen.findByRole("button", { name: "Retry" });
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByRole("region", { name: "Selected learning attempt" });
  expect(api).toHaveBeenLastCalledWith(
    "/actions/admin_read_user_diagnostics",
    { user_id: "alice", conversation_id: "conv-7", limit: 20 },
    expect.any(AbortSignal),
  );
});
