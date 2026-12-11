import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AdminStatus } from "./AdminStatus";
import type { Api } from "./api";
const start = "2026-12-10T00:00:00Z";
const snapshot = {
  available: true,
  observed_at: "2026-12-11T12:00:00Z",
  window_start: start,
  window_end: "2026-12-11T12:00:00Z",
  bucket_seconds: 86400,
  buckets: [
    {
      start,
      end: "2026-12-11T00:00:00Z",
      succeeded: 3,
      failed: 1,
      cancelled: 2,
      expired: 0,
    },
  ],
  totals: { succeeded: 3, failed: 1, cancelled: 2, expired: 0 },
  now: {
    queued: 2,
    running: 1,
    retry_wait: 0,
    oldest_wait_seconds: 90,
    lease_expired: 0,
  },
  attention: [],
  details: { items: [], total: 0, offset: 0, limit: 5 },
};
const capabilities = {
  operations: ["admin_learning_status", "admin_read_user_diagnostics"],
};
function props(api: Api) {
  return {
    api,
    capabilities,
    data: { admin_learning_status: snapshot },
    errors: {},
    loading: false,
    onHelp: vi.fn(),
    onHistory: vi.fn(),
  };
}
describe("learning timeline", () => {
  it("opens only the requests belonging to a recorded problem", async () => {
    const api = vi.fn(async () => snapshot);
    render(
      <AdminStatus
        {...props(api as Api)}
        data={{
          admin_learning_status: {
            ...snapshot,
            attention: [
              {
                error_code: "memory_disabled",
                count: 2,
                last_occurred_at: start,
                next_action: "Check settings.",
              },
            ],
          },
        }}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Review affected requests" }),
    );
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith(
        "/actions/admin_learning_status",
        { hours: 168, offset: 0, error_code: "memory_disabled", limit: 5 },
        expect.any(AbortSignal),
      ),
    );
  });

  it("opens a period's real requests and preserves owner and conversation in investigation", async () => {
    const api = vi.fn(async () => ({
      ...snapshot,
      details: {
        total: 1,
        offset: 0,
        limit: 5,
        items: [
          {
            job_id: "j",
            user_id: "alice",
            conversation_id: "chat-7",
            status: "succeeded",
            accepted_at: start,
            finished_at: start,
            result_count: 2,
          },
        ],
      },
    }));
    const p = props(api as Api);
    render(<AdminStatus {...p} />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: /3 completed, 1 failed, 2 cancelled/,
      }),
    );
    expect(await screen.findByText("Conversation chat-7")).toBeVisible();
    expect(api).toHaveBeenCalledWith(
      "/actions/admin_learning_status",
      { hours: 168, offset: 0, bucket_start: start, limit: 5 },
      expect.any(AbortSignal),
    );
    fireEvent.click(screen.getByRole("button", { name: "Check conversation" }));
    expect(p.onHelp).toHaveBeenCalledWith("alice", "chat-7");
  });
  it("queries current waiting work independently of finished history", async () => {
    const api = vi.fn(async () => snapshot);
    render(<AdminStatus {...props(api as Api)} />);
    fireEvent.click(
      within(
        await screen.findByRole("region", { name: "Current learning work" }),
      ).getByRole("button", { name: "Waiting 2" }),
    );
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith(
        "/actions/admin_learning_status",
        { hours: 168, offset: 0, state: "queued", limit: 5 },
        expect.any(AbortSignal),
      ),
    );
    expect(screen.getByText("Oldest wait: 1 min")).toBeVisible();
  });
  it("does not present missing telemetry as healthy zero counts", async () => {
    render(
      <AdminStatus
        {...props(vi.fn() as Api)}
        data={{
          admin_learning_status: {
            ...snapshot,
            available: false,
            now: null,
            totals: null,
            buckets: [],
          },
        }}
      />,
    );
    expect(
      await screen.findByText(
        "No learning history is available from this runtime.",
      ),
    ).toBeVisible();
    expect(
      screen.queryByRole("region", { name: "Current learning work" }),
    ).not.toBeInTheDocument();
  });
  it("does not relabel stale results when a different period fails to load", async () => {
    const api = vi.fn(async () => {
      throw new Error("offline");
    });
    render(<AdminStatus {...props(api as Api)} />);
    await screen.findByRole("region", { name: "Finished learning requests" });
    fireEvent.change(screen.getByLabelText("Timeline"), {
      target: { value: "24" },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "could not be loaded",
    );
    expect(
      screen.queryByRole("region", { name: "Finished learning requests" }),
    ).not.toBeInTheDocument();
  });
});
