import { render, screen, fireEvent } from "@testing-library/react";
import { it, expect } from "vitest";
import { CleanupRecords } from "./CleanupRecords";
it("groups events under readable rule names and explains cross-rule removal", () => {
  render(
    <CleanupRecords
      policies={[{ policy_id: "p", name: "Old guidelines" }]}
      items={[1, 2].map((n) => ({
        entity_id: String(n),
        policy_id: "p",
        run_id: "r",
        outcome: "missing",
        occurred_at: "2026-12-11T00:00:00Z",
      }))}
    />,
  );
  expect(screen.getByText("Old guidelines")).toBeVisible();
  expect(screen.getByRole("cell", { name: "Already removed" })).toBeVisible();
  expect(screen.getByRole("cell", { name: "2" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "View records" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Record 1");
});
it("shows outstanding records without presenting deleted records as awaiting review", () => {
  render(
    <CleanupRecords
      candidates
      policies={[]}
      items={[
        { entity_id: "1", status: "review" },
        { entity_id: "2", status: "deleted" },
      ]}
    />,
  );
  expect(screen.getByRole("cell", { name: "Kept for review" })).toBeVisible();
  expect(
    screen.queryByRole("cell", { name: "Deleted" }),
  ).not.toBeInTheDocument();
  fireEvent.click(
    screen.getByRole("button", { name: "Include completed records" }),
  );
  expect(screen.getByRole("cell", { name: "Deleted" })).toBeVisible();
});
