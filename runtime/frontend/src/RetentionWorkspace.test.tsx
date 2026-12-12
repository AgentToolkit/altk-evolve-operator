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
describe("persisted cleanup rule switches", () => {
  const editableProps = () => {
    const props = workspaceProps();
    return { ...props, capabilities: { operations: [...props.capabilities.operations, "write_retention_policy"] } };
  };
  it("preserves every rule and description and waits for persisted state without changing selection", () => {
    const props = editableProps();
    const second = { ...policy, policy_id: "second", name: "Second", description: "Keep this description", policy: { rules: [{ action: "delete", entity_type: "fact", max_unused_days: 90, cascade_derived: true, on_missing_access_signal: "skip" }, { action: "flag", entity_type: "guideline", max_age_days: 30 }] } };
    const onSelect = vi.fn();
    const { rerender } = render(<RetentionWorkspace {...props} policies={[policy, second]} onSelect={onSelect} />);
    const toggle = screen.getByRole("switch", { name: /Delete facts unused/ });
    fireEvent.click(toggle);
    expect(props.onAction).toHaveBeenLastCalledWith("write_retention_policy", { policy_id: second.policy_id, name: second.name, description: second.description, policy: second.policy, enabled: false });
    expect(toggle).toBeChecked();
    expect(onSelect).not.toHaveBeenCalled();
    expect(props.onConfirm).not.toHaveBeenCalled();
    rerender(<RetentionWorkspace {...props} policies={[policy, { ...second, enabled: false }]} onSelect={onSelect} />);
    expect(toggle).not.toBeChecked();
  });
  it("requires confirmation before enabling a rule used by an active destructive schedule", () => {
    const props = editableProps();
    const off = { ...policy, enabled: false, policy: { rules: [{ action: "delete", entity_type: "fact", max_unused_days: 90 }] } };
    render(<RetentionWorkspace {...props} policies={[off]} schedules={[{ schedule_id: "daily", definition: { policy_id: off.policy_id, dry_run: false, spec: { suspend: false } } }]} />);
    fireEvent.click(screen.getByRole("switch"));
    expect(props.onAction).not.toHaveBeenCalled();
    expect(props.onConfirm).toHaveBeenCalledWith(expect.objectContaining({ op: "write_retention_policy", body: expect.objectContaining({ policy: off.policy, enabled: true }) }));
    expect(screen.getByRole("switch")).not.toBeChecked();
  });
  it("enables unscheduled rules directly and describes no automatic schedule clearly", () => {
    const props = editableProps();
    render(<RetentionWorkspace {...props} policies={[{ ...policy, enabled: false }]} />);
    expect(screen.getByRole("heading", { name: "Automatically runs" })).toBeVisible();
    expect(screen.getByText("Does not automatically run")).toBeVisible();
    fireEvent.click(screen.getByRole("switch"));
    expect(props.onAction).toHaveBeenCalledWith("write_retention_policy", expect.objectContaining({ enabled: true }));
    expect(props.onConfirm).not.toHaveBeenCalled();
  });
  it("disables switches without write access, while loading or busy, and for unknown state", () => {
    const props = workspaceProps();
    const { rerender } = render(<RetentionWorkspace {...props} />);
    expect(screen.getByRole("switch")).toBeDisabled();
    const editable = editableProps();
    rerender(<RetentionWorkspace {...editable} busy />);
    expect(screen.getByRole("switch")).toBeDisabled();
    rerender(<RetentionWorkspace {...editable} loading />);
    expect(screen.getByRole("switch")).toBeDisabled();
    rerender(<RetentionWorkspace {...editable} policies={[{ ...policy, enabled: undefined }]} />);
    expect(screen.getByRole("switch")).toBeDisabled();
    expect(screen.getByText("State unknown")).toBeVisible();
  });
});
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
    expect(screen.getByText("1 memory will be flagged for review")).toBeVisible();
    expect(screen.queryByText("Alice")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Review affected users" }));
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
    expect(screen.getByRole("alert")).toHaveTextContent("Try refreshing the preview.");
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
    expect(ruleDescription({ policy: { rules: ["fact", "guideline"].map(entity_type => ({ name: entity_type, entity_type, action: "delete", max_unused_days: 90 })) } })).toBe("Delete facts and guidelines unused for 90 days");
  });
  it("groups private records by owner without exposing IDs or contents", () => {
    const props = workspaceProps();
    const { rerender } = render(<RetentionWorkspace {...props} />);
    const result = {...previewReport, flagged:[{entity_id:"g1",entity_type:"guideline"},{entity_id:"g2",entity_type:"guideline"}]};
    rerender(<RetentionWorkspace {...props} report={result} reportPolicyId="review" reportFingerprint={JSON.stringify(policy)} memories={[{id:"g1",owner:"Alice",content:"Private"},{id:"g2",owner:"Alice"}]} />);
    fireEvent.click(screen.getByRole("button", { name: "Review affected users" }));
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
    expect(screen.queryByText("More conditions")).not.toBeInTheDocument();
  });

});

 it("uses play for manual cleanup, requires confirmation, and never changes the schedule", () => {
  const props = workspaceProps();
  const schedules = [{ schedule_id: "daily", revision: 3, definition: { policy_id: "review", spec: { suspend: false, schedule: "0 3 * * *" } } }];
  const { rerender } = render(<RetentionWorkspace {...props} schedules={schedules} />);
  rerender(<RetentionWorkspace {...props} schedules={schedules} report={previewReport} reportPolicyId="review" reportFingerprint={JSON.stringify(policy)} />);
  expect(screen.queryByRole("button", { name: "Pause automatic runs" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Run cleanup now" }));
  expect(props.onConfirm).toHaveBeenCalledWith(expect.objectContaining({ op: "run_retention", body: { policy_id: "review", dry_run: false } }));
  expect(props.onAction).toHaveBeenCalledExactlyOnceWith("run_retention", { policy_id: "review", dry_run: true });
 });
