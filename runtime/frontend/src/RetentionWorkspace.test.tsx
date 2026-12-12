import { describe, it, expect } from "vitest";
import { cadence } from "./RetentionWorkspace";
describe("schedule descriptions for nontechnical readers", () => {
  it("describes daily and weekly times without requiring cron knowledge", () => {
    expect(cadence({ schedule: "0 2 * * *", timeZone: "Etc/UTC" })).toBe(
      "Every day at 2:00 AM (UTC)",
    );
    expect(cadence({ schedule: "30 14 * * 1", timeZone: "Etc/UTC" })).toBe(
      "Every Monday at 2:30 PM (UTC)",
    );
    expect(cadence({ schedule: "0 0 * * 7", timeZone: "Etc/UTC" })).toBe(
      "Every Sunday at 12:00 AM (UTC)",
    );
  });
  it("does not expose unsupported cron expressions or invent their meaning", () => {
    expect(
      cadence({ schedule: "*/15 9-17 * * 1-5", timeZone: "Etc/UTC" }),
    ).toBe("Custom schedule (UTC)");
    expect(cadence({})).toBe("Schedule time not provided");
  });
});

import { fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import { RetentionWorkspace, ruleDescription } from "./RetentionWorkspace";
const policy = { policy_id: "review", name: "raw-review-rule", enabled: true, policy: { rules: [{ action: "flag", entity_type: "guideline", max_age_days: 90 }] } };
const previewReport = { dry_run: true, deleted: [], flagged: [{ entity_id: "g1", entity_type: "guideline" }], skipped: [] };
function workspaceProps() {
  return { policies: [policy], schedules: [], capabilities: { operations: ["run_retention", "list_retention_policies", "list_retention_schedules"] }, busy: false, loading: false, onAction: vi.fn(), onConfirm: vi.fn(), onEdit: vi.fn(), report: null as Record<string, any> | null, reportPolicyId: null as string | null, reportFingerprint: undefined as string | undefined };
}
describe("compact retention workspace", () => {
  it("previews selection once through parent busy and loading cycles", () => {
    const props = workspaceProps();
    const { rerender } = render(<RetentionWorkspace {...props} />);
    expect(props.onAction).toHaveBeenCalledExactlyOnceWith("run_retention", { policy_id: "review", dry_run: true });
    rerender(<RetentionWorkspace {...props} busy />);
    rerender(<RetentionWorkspace {...props} loading />);
    rerender(<RetentionWorkspace {...props} policies={[structuredClone(policy)]} />);
    expect(props.onAction).toHaveBeenCalledTimes(1);
  });
  it("shows affected metadata immediately and keeps the action behind confirmation", () => {
    const props = workspaceProps();
    const { rerender } = render(<RetentionWorkspace {...props} />);
    rerender(<RetentionWorkspace {...props} report={previewReport} reportPolicyId="review" reportFingerprint={JSON.stringify(policy)} memories={[{ id: "g1", owner: "Alice" }]} />);
    expect(screen.getByText("1 guideline matches. Nothing will be deleted.")).toBeVisible();
    expect(screen.getByText("Alice")).toBeVisible();
    expect(screen.queryByText("raw-review-rule")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Flag 1 for review" }));
    expect(props.onConfirm).toHaveBeenCalledWith(expect.objectContaining({ op: "run_retention", body: { policy_id: "review", dry_run: false } }));
    expect(props.onConfirm.mock.calls[0][0].description).not.toContain("Deletion");
    expect(props.onAction).toHaveBeenCalledTimes(1);
  });
  it("rejects a stale response after the same rule is edited", () => {
    const props = workspaceProps();
    const { rerender } = render(<RetentionWorkspace {...props} />);
    const edited = { ...policy, policy: { rules: [{ action: "delete", max_age_days: 30 }] } };
    rerender(<RetentionWorkspace {...props} policies={[edited]} report={previewReport} reportPolicyId="review" reportFingerprint={JSON.stringify(policy)} />);
    expect(screen.queryByRole("button", { name: /Flag 1|Delete 1/ })).not.toBeInTheDocument();
    expect(props.onAction).toHaveBeenCalledTimes(2);
  });
  it("refreshes on another selection without showing the prior rule result", () => {
    const props = workspaceProps();
    const second = { ...policy, policy_id: "second", policy: { rules: [{ action: "delete", entity_type: "fact", max_age_days: 30 }] } };
    const { rerender } = render(<RetentionWorkspace {...props} policies={[policy, second]} />);
    rerender(<RetentionWorkspace {...props} policies={[policy, second]} report={previewReport} reportPolicyId="review" reportFingerprint={JSON.stringify(policy)} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete facts older than 30 days" }));
    expect(props.onAction).toHaveBeenLastCalledWith("run_retention", { policy_id: "second", dry_run: true });
    expect(screen.queryByRole("button", { name: "Flag 1 for review" })).not.toBeInTheDocument();
  });
  it("blocks apply on partial previews and does not silently retry", () => {
    const props = workspaceProps();
    const { rerender } = render(<RetentionWorkspace {...props} />);
    const failed = { ...previewReport, error_count: 1 };
    rerender(<RetentionWorkspace {...props} report={failed} reportPolicyId="review" reportFingerprint={JSON.stringify(policy)} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Results may be incomplete");
    expect(screen.queryByRole("button", { name: "Flag 1 for review" })).not.toBeInTheDocument();
    expect(props.onAction).toHaveBeenCalledTimes(1);
  });
  it("does not preview disabled rules or without run capability", () => {
    const props = workspaceProps();
    const { rerender } = render(<RetentionWorkspace {...props} policies={[{ ...policy, enabled: false }]} />);
    rerender(<RetentionWorkspace {...props} capabilities={{ operations: [] }} />);
    expect(props.onAction).not.toHaveBeenCalled();
  });
  it("describes actual conditions instead of internal names", () => {
    expect(ruleDescription(policy)).toBe("Review guidelines older than 90 days");
    expect(ruleDescription({ policy: { rules: [{ action: "delete", entity_type: "trajectory", max_age_days: 1 }] } })).toBe("Delete trajectories older than 1 day");
  });
  it("groups private records by owner without exposing IDs or contents", () => {
    const props = workspaceProps();
    const { rerender } = render(<RetentionWorkspace {...props} />);
    const result = {...previewReport, flagged:[{entity_id:"g1",entity_type:"guideline"},{entity_id:"g2",entity_type:"guideline"}]};
    rerender(<RetentionWorkspace {...props} report={result} reportPolicyId="review" reportFingerprint={JSON.stringify(policy)} memories={[{id:"g1",owner:"Alice",content:"Private"},{id:"g2",owner:"Alice"}]} />);
    expect(screen.getByRole("cell",{name:"2 guidelines"})).toBeVisible();
    expect(screen.getAllByRole("cell",{name:"Alice"})).toHaveLength(1);
    expect(screen.queryByText("g1")).not.toBeInTheDocument();
    expect(screen.queryByText("Private")).not.toBeInTheDocument();
  });
  it("does not disclose default backend fields as extra conditions", () => {
    const props = workspaceProps();
    const defaults = {...policy,policy:{rules:[{...policy.policy.rules[0],cascade_derived:false,min_source_deleted_days:null,on_missing_access_signal:"skip"}]}};
    const {rerender}=render(<RetentionWorkspace {...props} policies={[defaults]} />);
    expect(screen.queryByText("More conditions")).not.toBeInTheDocument();
    rerender(<RetentionWorkspace {...props} policies={[{...defaults,policy:{rules:[{...defaults.policy.rules[0],cascade_derived:true}]}}]} />);
    expect(screen.getByText("More conditions")).toBeInTheDocument();
  });

});
