import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { Preferences, ProfileEditor, PolicyEditor } from "./AdminExtras";
import type { Api } from "./api";
it("does not optimistically enable memory after a revision conflict", async () => {
  const api = vi.fn(async (path: string) => {
    if (path.includes("write_")) throw Error("Revision conflict");
    return {
      instance_enabled: true,
      user_enabled: false,
      effective_enabled: false,
      user_revision: 4,
    };
  }) as unknown as Api;
  render(
    <Preferences
      api={api}
      capabilities={{
        operations: ["read_memory_preferences", "write_memory_preferences"],
      }}
    />,
  );
  const toggle = await screen.findByRole("switch");
  fireEvent.click(toggle);
  await screen.findByRole("alert");
  expect(toggle).not.toBeChecked();
  expect(api).toHaveBeenCalledWith("/actions/write_memory_preferences", {
    enabled: true,
    expected_revision: 4,
  });
});
it("profile save pins the observed revision and preserves processor configuration", async () => {
  const api = vi.fn(async () => ({ revision: 8 })) as unknown as Api;
  render(
    <ProfileEditor
      record={{
        profile_id: "standard",
        revision: 7,
        manifest: {
          processors: [
            {
              id: "facts",
              plugin: "evolve.facts",
              config: { model: "existing", custom_setting: "preserved" },
            },
          ],
        },
      }}
      api={api}
      onClose={() => {}}
      onSaved={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith("/actions/write_processing_profile", {
      profile_id: "standard",
      expected_revision: 7,
      definition: {
        schema_version: 1,
        processors: [
          {
            id: "facts",
            plugin: "evolve.facts",
            config: { model: "existing", custom_setting: "preserved" },
          },
        ],
      },
    }),
  );
});
it("policy editing preserves source-deletion and missing-usage safeguards", async () => {
  const api = vi.fn(async () => ({})) as unknown as Api;
  const rule = {
    name: "cleanup",
    action: "delete",
    source_deleted: true,
    min_source_deleted_days: 30,
    on_missing_access_signal: "skip",
    cascade_derived: false,
  };
  render(
    <PolicyEditor
      record={{
        policy_id: "p",
        name: "Policy",
        enabled: true,
        policy: { rules: [rule] },
      }}
      api={api}
      onClose={() => {}}
      onSaved={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Save cleanup rule" }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith("/actions/write_retention_policy", {
      policy_id: "p",
      name: "Policy",
      enabled: true,
      policy: { rules: [rule] },
    }),
  );
});
it("shows relevant optional cleanup settings without discarding hidden safeguards", async () => {
  const api = vi.fn(async () => ({})) as unknown as Api;
  const rule = {
    name: "older facts",
    action: "flag",
    entity_type: "fact",
    max_age_days: 90,
    on_missing_access_signal: "flag",
    cascade_derived: false,
  };
  render(
    <PolicyEditor
      record={{
        policy_id: "p",
        name: "Cleanup",
        enabled: true,
        policy: { rules: [rule] },
      }}
      api={api}
      onClose={() => {}}
      onSaved={() => {}}
    />,
  );
  expect(
    screen.queryByLabelText("If usage was never recorded"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByLabelText("Wait after confirmed source deletion (days)"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByLabelText(
      "When deleting conversation records, also delete memories derived from them",
    ),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Save cleanup rule" }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith("/actions/write_retention_policy", {
      policy_id: "p",
      name: "Cleanup",
      enabled: true,
      policy: { rules: [rule] },
    }),
  );
});
it("reveals usage safeguards for deletion and clears source wait when its requirement is removed", async () => {
  const api = vi.fn(async () => ({})) as unknown as Api;
  render(
    <PolicyEditor
      record={{
        policy_id: "p",
        name: "Cleanup",
        enabled: true,
        policy: {
          rules: [
            {
              name: "old",
              action: "delete",
              max_age_days: 90,
              source_deleted: true,
              min_source_deleted_days: 30,
            },
          ],
        },
      }}
      api={api}
      onClose={() => {}}
      onSaved={() => {}}
    />,
  );
  fireEvent.click(
    screen.getByLabelText(
      "Also match memories that have not been used recently",
    ),
  );
  expect(screen.getByLabelText("If usage was never recorded")).toHaveValue(
    "skip",
  );
  expect(
    screen.getByText(
      /Memories matching the age condition can still be deleted/,
    ),
  ).toBeInTheDocument();
  fireEvent.click(
    screen.getByLabelText(
      "Only match memories whose source was confirmed deleted",
    ),
  );
  expect(
    screen.queryByLabelText("Wait after confirmed source deletion (days)"),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Save cleanup rule" }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      "/actions/write_retention_policy",
      expect.objectContaining({
        policy: {
          rules: [
            expect.objectContaining({
              source_deleted: false,
              min_source_deleted_days: null,
              max_unused_days: 90,
            }),
          ],
        },
      }),
    ),
  );
});

it("edits an age-only rule as a sentence and preserves saved metadata", async () => {
  const api = vi.fn(async () => ({})) as unknown as Api;
  const rule = { name: "internal-name", action: "flag", entity_type: "guideline", max_age_days: 1, on_missing_access_signal: "skip", cascade_derived: false };
  render(<PolicyEditor record={{ policy_id: "p", name: "Old guidelines", enabled: true, policy: { rules: [rule], schema_version: 1 } }} api={api} onClose={() => {}} onSaved={() => {}} />);
  expect(screen.queryByLabelText("Condition name")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Add condition" })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Action"), { target: { value: "delete" } });
  fireEvent.change(screen.getByLabelText("Memory type"), { target: { value: "fact" } });
  fireEvent.change(screen.getByLabelText("Age in days"), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("switch"));
  fireEvent.click(screen.getByRole("button", { name: "Save cleanup rule" }));
  await waitFor(() => expect(api).toHaveBeenCalledWith("/actions/write_retention_policy", {
    policy_id: "p", name: "Old guidelines", enabled: false,
    policy: { schema_version: 1, rules: [{ ...rule, action: "delete", entity_type: "fact", max_age_days: 2 }] },
  }));
});

it("prevents saving a missing or negative age without switching editors", () => {
  render(<PolicyEditor record={{ name: "Rule", enabled: true, policy: { rules: [{ name: "age", action: "flag", max_age_days: 1 }] } }} api={vi.fn() as unknown as Api} onClose={() => {}} onSaved={() => {}} />);
  const age = screen.getByLabelText("Age in days");
  for (const value of ["", "-1"]) {
    fireEvent.change(age, { target: { value } });
    expect(screen.getByRole("button", { name: "Save cleanup rule" })).toBeDisabled();
    expect(screen.queryByLabelText("Condition name")).not.toBeInTheDocument();
  }
  fireEvent.change(age, { target: { value: "0" } });
  expect(screen.getByRole("button", { name: "Save cleanup rule" })).toBeEnabled();
});

it.each([
  { entity_type: "trajectory" }, { entity_type: "custom" },
  { max_unused_days: 30 }, { source_deleted: true },
  { cascade_derived: true }, { future_condition: "keep" },
])("retains the advanced editor and complete payload for complex rules: %j", async (extra) => {
  const api = vi.fn(async () => ({})) as unknown as Api;
  const rule = { name: "complex", action: "delete", max_age_days: 10, ...extra };
  render(<PolicyEditor record={{ policy_id: "p", name: "Rule", enabled: true, policy: { rules: [rule] } }} api={api} onClose={() => {}} onSaved={() => {}} />);
  expect(screen.getByLabelText("Condition name")).toBeInTheDocument();
  expect(screen.queryByLabelText("Age in days")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Save cleanup rule" }));
  await waitFor(() => expect(api).toHaveBeenCalledWith("/actions/write_retention_policy", expect.objectContaining({ policy: { rules: [rule] } })));
});

it("edits matching fact and guideline cleanup as one unused-memory rule", async () => {
  const api = vi.fn(async () => ({})) as unknown as Api;
  const rules = ["fact", "guideline"].map(entity_type => ({ name: entity_type, entity_type, action: "delete", max_unused_days: 90, on_missing_access_signal: "skip" }));
  render(<PolicyEditor record={{ policy_id: "unused", name: "Unused memories", enabled: true, policy: { rules } }} api={api} onClose={() => {}} onSaved={() => {}} />);
  expect(screen.queryByLabelText("Condition name")).not.toBeInTheDocument();
  expect(screen.queryByText("Conversation records")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Days since last use"), { target: { value: "120" } });
  fireEvent.click(screen.getByRole("button", { name: "Save cleanup rule" }));
  await waitFor(() => expect(api).toHaveBeenCalledWith("/actions/write_retention_policy", expect.objectContaining({ policy: { rules: rules.map(rule => ({ ...rule, max_unused_days: 120 })) } })));
});
