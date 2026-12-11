import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { LearningActivity } from "./LearningActivity";
import type { Api } from "./api";
it("recovers actual job details from the read-only activity list", async () => {
  const api = vi.fn(async (path: string) =>
    path === "/learning-jobs"
      ? {
          items: [{ job_id: "job-recovered", status: "running" }],
          next_cursor: null,
        }
      : {
          job_id: "job-recovered",
          status: "succeeded",
          result_refs: [{ entity_id: "new-memory" }],
        },
  ) as Api;
  render(<LearningActivity api={api} />);

  await screen.findByRole("button", { name: "job-recovered" });
  fireEvent.click(screen.getByText("running", { exact: true }));
  expect(await screen.findByText("new-memory")).toBeVisible();
  expect(screen.queryByRole("button", { name: "job-recovered" })).not.toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Learning job details" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Back to activity" }));
  expect(await screen.findByRole("button", { name: "job-recovered" })).toBeVisible();
  expect(api).toHaveBeenCalledWith(
    "/learning-jobs/job-recovered",
    undefined,
    expect.any(AbortSignal),
  );
});
