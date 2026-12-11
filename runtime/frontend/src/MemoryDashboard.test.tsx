import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { MemoryDashboard } from "./MemoryDashboard";
import type { Api } from "./api";
it("uses aggregate metrics and only fetches private-free details after expanding a user", async () => {
  const api = vi.fn(async (path: string) =>
    path.endsWith("admin_list_users")
      ? {
          total: 81,
          items: [{ user_id: "alice", memory_count: 9, learning_job_count: 2 }],
          next_cursor: "page2",
        }
      : {
          user_id: "alice",
          memory_count: 9,
          preferences: {
            instance_enabled: true,
            user_enabled: true,
            effective_enabled: true,
          },
          jobs: [],
          findings: [],
        },
  );
  const day = new Date().toISOString().slice(0, 10);
  render(
    <MemoryDashboard
      api={api as Api}
      inventory={{
        total: 123,
        summary: {
          by_type: { fact: 123 },
          by_state: { verified: 120 },
          created_by_day: { [day]: 12 },
        },
      }}
      onConfigure={() => {}}
    />,
  );
  expect(
    await screen.findByRole("button", { name: "Expand alice" }),
  ).toBeVisible();
  expect(screen.getAllByText("123")[0]).toBeVisible();
  expect(screen.getByText("81")).toBeVisible();
  expect(screen.getByText("12 still stored from this period")).toBeVisible();
  expect(screen.queryByText("Evidence verified")).not.toBeInTheDocument();
  expect(api).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Expand alice" }));
  expect(
    await screen.findByRole("heading", { name: "Recent learning" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("region", { name: "Conclusion and next step" }),
  ).not.toBeInTheDocument();
  expect(api).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "Collapse alice" }));
  expect(
    screen.queryByRole("heading", { name: "Recent learning" }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  await waitFor(() =>
    expect(api).toHaveBeenLastCalledWith(
      "/actions/admin_list_users",
      { limit: 50, cursor: "page2" },
      expect.any(AbortSignal),
    ),
  );
  expect(screen.getByText("81")).toBeVisible();
});
it("does not turn unavailable metrics into zero", async () => {
  const api = vi.fn(async () => ({ total: 0, items: [] }));
  render(<MemoryDashboard api={api as Api} onConfigure={() => {}} />);
  await screen.findByText("No users recorded yet.");
  expect(screen.getAllByText("Metrics unavailable")).toHaveLength(2);
});
