import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { Admin, hasAdminPanel } from "./Admin";
import { MemoryWorkspace } from "./App";
import { ApiError, type Api, type Memory } from "./api";

const memory: Memory = {
  id: "a",
  type: "fact",
  content: "Preference",
  metadata: {},
};
function memoryApi(remove: () => Promise<unknown>, held = false) {
  let removed = false;
  return vi.fn(async (path: string) => {
    if (path.endsWith("list_memories"))
      return { items: removed ? [] : [memory] };
    if (path.endsWith("read_memory"))
      return { ...memory, metadata: { legal_hold: held } };
    const result = await remove();
    removed = (result as { deleted: boolean }).deleted;
    return result;
  }) as unknown as Api;
}
const memoryCaps = {
  operations: ["list_memories", "read_memory", "delete_memory"],
};
describe("memory deletion integration", () => {
  it("requires confirmation and refreshes only after a matching deletion receipt", async () => {
    const remove = vi.fn(async () => ({ deleted: true, entity_id: "a" }));
    render(
      <MemoryWorkspace
        api={memoryApi(remove)}
        capabilities={memoryCaps}
        onAsk={() => {}}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete memory" }),
    );
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
    expect(await screen.findByText("Memory deleted.")).toBeVisible();
    expect(await screen.findByText("No memories yet")).toBeVisible();
  });
  it("keeps the memory and confirmation on backend legal-hold failure", async () => {
    render(
      <MemoryWorkspace
        api={memoryApi(async () => {
          throw new Error("Memory is under legal hold");
        })}
        capabilities={memoryCaps}
        onAsk={() => {}}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete memory" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("legal hold");
    expect(screen.queryByText("Memory deleted.")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Preference" }),
    ).toBeInTheDocument();
  });
  it("disables deletion on a known legal hold", async () => {
    render(
      <MemoryWorkspace
        api={memoryApi(vi.fn(), true)}
        capabilities={memoryCaps}
        onAsk={() => {}}
      />,
    );
    expect(
      await screen.findByRole("button", { name: "Delete memory" }),
    ).toBeDisabled();
  });
  it("does not expose deletion without capability", async () => {
    render(
      <MemoryWorkspace
        api={memoryApi(vi.fn())}
        capabilities={{ operations: ["list_memories", "read_memory"] }}
        onAsk={() => {}}
      />,
    );
    await screen.findByRole("button", { name: "Inspect record" });
    expect(
      screen.queryByRole("button", { name: "Delete memory" }),
    ).not.toBeInTheDocument();
  });
});
function openConfiguration(learning = false) {
  fireEvent.click(screen.getByRole("tab", { name: learning ? "Status" : "Keep & remove memories" }));
}

const policy = {
  policy_id: "old",
  name: "Old memories",
  enabled: true,
  policy: { rules: [{ name: "age", max_age_days: 90, action: "delete" }] },
};
describe("administration integration", () => {
  it("starts with application evidence and investigates one user without requesting private content", async () => {
    const api = vi.fn(async (_path, body) => ({
      items: (body as { owner?: string }).owner
        ? [
            {
              id: "record-a",
              owner: "alice",
              type: "fact",
              state: "pending",
              created_at: "2026-01-01T00:00:00Z",
              last_accessed: null,
            },
          ]
        : [],
      total: 1,
    })) as Api;
    render(
      <Admin
        api={api}
        capabilities={{ operations: ["admin_list_memories"] }}
        onMemoryChanged={() => {}}
      />,
    );
    expect(screen.getByRole("tab", { name: "Status" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/memory reported/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Memories" }));
    expect(screen.getByRole("button", { name: "Find user" })).toBeDisabled();
    expect(api).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("User ID"), {
      target: { value: " alice " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Find user" }));
    expect(
      await screen.findByRole("heading", { name: "Records for alice" }),
    ).toBeVisible();
    expect(api).toHaveBeenLastCalledWith("/actions/admin_list_memories", {
      limit: 50,
      owner: "alice",
    });
    expect(screen.getByRole("cell", { name: "pending" })).toBeVisible();
    expect(
      screen.getByRole("columnheader", { name: "Last recorded access" }),
    ).toBeVisible();
    expect(screen.getByRole("cell", { name: "Not recorded" })).toBeVisible();
    expect(
      vi
        .mocked(api)
        .mock.calls.every(([path]) => path === "/actions/admin_list_memories"),
    ).toBe(true);
  });
  it("gates reads and controls by capability", async () => {
    const api = vi.fn(async () => ({ items: [] })) as Api;
    render(
      <Admin
        api={api}
        capabilities={{ operations: ["list_processing_profiles"] }}
        onMemoryChanged={() => {}}
      />,
    );
    openConfiguration(true);
    await screen.findByText("No learning configurations available.");
    expect(api).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("heading", { name: "Retention policies" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Create cleanup rule" }),
    ).not.toBeInTheDocument();
  });
  it("previews without applying, then requires explicit confirmation for execution", async () => {
    const changed = vi.fn();
    const api = vi.fn(async (path, body) =>
      path.endsWith("list_retention_policies")
        ? { items: [policy] }
        : {
            dry_run: (body as { dry_run: boolean }).dry_run,
            deleted: [{entity_id:"m1",entity_type:"fact"}],
            flagged: [],
            skipped: [],
          },
    ) as Api;
    render(
      <Admin
        api={api}
        capabilities={{
          operations: ["list_retention_policies", "run_retention"],
        }}
        onMemoryChanged={changed}
      />,
    );
    openConfiguration();
    await screen.findByRole("button", { name: "Delete 1 memory…" });
    expect(api).toHaveBeenCalledWith("/actions/run_retention", {
      policy_id: "old",
      dry_run: true,
    });
    expect(changed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete 1 memory…" }));
    expect(api).not.toHaveBeenCalledWith("/actions/run_retention", {
      policy_id: "old",
      dry_run: false,
    });
    expect(screen.getByRole("dialog")).toHaveTextContent("1 memory");
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(api).toHaveBeenCalledWith("/actions/run_retention", {
      policy_id: "old",
      dry_run: false,
    });
  });
  it("does not apply a different policy using the previous policy's preview", async () => {
    const api = vi.fn(async (path, body) =>
      path.endsWith("list_retention_policies")
        ? {
            items: [
              policy,
              { ...policy, policy_id: "other", name: "Other memories", policy: {rules:[{action:"delete",max_age_days:30}]} },
            ],
          }
        : {
            dry_run: (body as { dry_run: boolean }).dry_run,
            deleted: [{entity_id: "m1"}],
            flagged: [],
            skipped: [],
          },
    ) as Api;
    render(
      <Admin
        api={api}
        capabilities={{
          operations: ["list_retention_policies", "run_retention"],
        }}
        onMemoryChanged={() => {}}
      />,
    );
    openConfiguration();
    await screen.findByRole("button", { name: "Delete 1 memory…" });
    expect(screen.getByRole("button", { name: "Delete 1 memory…" })).toBeEnabled();
    fireEvent.click(
      screen.getByRole("button", { name: /Delete memories older than 30 days/ }),
    );
    expect(
      screen.queryByRole("button", { name: "Delete 1 memory…" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", {name:/1 memory matches/})).not.toBeInTheDocument();
    expect(
      vi
        .mocked(api)
        .mock.calls.filter(
          ([path, body]) =>
            path === "/actions/run_retention" &&
            (body as { dry_run: boolean }).dry_run === false,
        ),
    ).toHaveLength(0);
  });
  it("uses observed schedule revision and shows conflict without false success", async () => {
    const api = vi.fn(async (path) => {
      if (path.endsWith("list_retention_schedules"))
        return {
          items: [
            {
              schedule_id: "daily",
              revision: 4,
              definition: {
                policy_id: "old",
                dry_run: false,
                spec: { suspend: true, schedule: "0 2 * * *" },
              },
            },
          ],
        };
      throw new Error("Schedule revision conflict");
    }) as Api;
    render(
      <Admin
        api={api}
        capabilities={{
          operations: ["list_retention_schedules", "change_retention_schedule"],
        }}
        onMemoryChanged={() => {}}
      />,
    );
    openConfiguration();
    fireEvent.click(
      await screen.findByRole("button", { name: "Remove schedule" }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Delete automatic cleanup",
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Schedule revision conflict",
    );
    expect(api).toHaveBeenCalledWith("/actions/change_retention_schedule", {
      schedule_id: "daily",
      expected_revision: 4,
      action: "delete",
    });
    expect(screen.queryByText("Schedule started.")).not.toBeInTheDocument();
  });
  it("explicitly enables schedules and defaults to preview-only", async () => {
    const api = vi.fn(async (path, body) =>
      path.endsWith("list_retention_policies")
        ? { items: [policy] }
        : {
            schedule_id: (body as { schedule_id: string }).schedule_id,
            revision: 1,
          },
    ) as Api;
    render(
      <Admin
        api={api}
        capabilities={{
          operations: ["list_retention_policies", "list_retention_schedules", "write_retention_schedule"],
        }}
        onMemoryChanged={() => {}}
      />,
    );
    openConfiguration();
    await screen.findByRole("button", {name:/Delete memories older than 90 days/});
    fireEvent.click(
      screen.getByRole("button", { name: "Set up automatic runs" }),
    );
    expect(screen.queryByLabelText("Schedule ID")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Cleanup rule")).toHaveValue("old");
    fireEvent.click(screen.getByRole("button", { name: "Save schedule" }));
    expect(
      await screen.findByText(
        "Schedule saved. It runs automatically while the rule is on.",
      ),
    ).toBeVisible();
    expect(api).toHaveBeenCalledWith("/actions/write_retention_schedule", {
      schedule_id: expect.stringMatching(/^schedule-[0-9a-f-]{36}$/),
      policy_id: "old",
      expected_revision: 0,
      dry_run: true,
      spec: {
        schedule: "0 2 * * *",
        timeZone: "Etc/UTC",
        suspend: false,
        concurrencyPolicy: "Forbid",
      },
    });
  });
});

describe("deletion receipts", () => {
  it("rejects an unconfirmed response and retains the confirmation", async () => {
    render(
      <MemoryWorkspace
        api={memoryApi(async () => ({ deleted: false, entity_id: "a" }))}
        capabilities={memoryCaps}
        onAsk={() => {}}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete memory" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Deletion was not confirmed",
    );
    expect(screen.queryByText("Memory deleted.")).not.toBeInTheDocument();
  });
});

describe("administration navigation capability", () => {
  it("hides administration for personal read and profile-write capabilities", () => {
    expect(
      hasAdminPanel({
        operations: [
          "list_processing_profiles",
          "read_processing_profile",
          "write_processing_profile",
          "protection_status",
        ],
      }),
    ).toBe(false);
    expect(hasAdminPanel({ operations: ["list_retention_policies"] })).toBe(
      true,
    );
  });
});

describe("administration client capacity", () => {
  it("loads one section at a time and keeps actions disabled until the batch completes", async () => {
    let profiles!: (value: unknown) => void;
    let protections!: (value: unknown) => void;
    const api = vi.fn(
      (path: string) =>
        new Promise((resolve) => {
          if (path.endsWith("list_processing_profiles")) profiles = resolve;
          else protections = resolve;
        }),
    ) as unknown as Api;
    render(
      <Admin
        api={api}
        capabilities={{
          operations: [
            "list_processing_profiles",
            "read_processing_profile",
            "protection_status",
          ],
        }}
        onMemoryChanged={() => {}}
      />,
    );
    openConfiguration(true);
    expect(api).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", { name: "Refresh administration" }),
    ).toBeDisabled();
    await act(async () =>
      profiles({ items: [{ profile_id: "standard", revision: 1 }] }),
    );
    expect(api).toHaveBeenCalledTimes(2);
    expect(api).not.toHaveBeenCalledWith("/actions/read_processing_profile", expect.anything(), expect.anything());
    expect(
      screen.getByRole("button", { name: "Refresh administration" }),
    ).toBeDisabled();
    await act(async () => protections({ plugins: [] }));
    expect(
      screen.getByRole("button", { name: "Refresh administration" }),
    ).toBeEnabled();
    await waitFor(() => expect(api).toHaveBeenCalledWith("/actions/read_processing_profile", {profile_id: "standard", revision: 1}, expect.any(AbortSignal)));
  });
  it("does not continue an obsolete read batch after capabilities change", async () => {
    let finish!: (value: unknown) => void;
    const oldApi = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    ) as unknown as Api;
    const freshApi = vi.fn(async () => ({ items: [] })) as Api;
    const view = render(
      <Admin
        api={oldApi}
        capabilities={{
          operations: ["list_processing_profiles", "protection_status"],
        }}
        onMemoryChanged={() => {}}
      />,
    );
    const signal = vi.mocked(oldApi).mock.calls[0][2];
    view.rerender(
      <Admin
        api={freshApi}
        capabilities={{ operations: ["list_retention_policies"] }}
        onMemoryChanged={() => {}}
      />,
    );
    openConfiguration();
    await screen.findByText(
      "No cleanup rules yet.",
    );
    await act(async () =>
      finish({ items: [{ profile_id: "obsolete", revision: 1 }] }),
    );
    expect(signal?.aborted).toBe(true);
    expect(oldApi).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("obsolete")).not.toBeInTheDocument();
  });
  it("bounds capacity retries on reads and continues loading later sections", async () => {
    const api = vi.fn(async (path: string) => {
      if (path.endsWith("list_processing_profiles"))
        throw new ApiError("Pool busy", 503);
      return { plugins: [] };
    }) as Api;
    render(
      <Admin
        api={api}
        capabilities={{
          operations: ["list_processing_profiles", "protection_status"],
        }}
        onMemoryChanged={() => {}}
      />,
    );
    openConfiguration(true);
    await waitFor(() => expect(api).toHaveBeenCalledTimes(4), {
      timeout: 2500,
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Pool busy");
    await waitFor(() => expect(api).toHaveBeenCalledWith("/actions/protection_status", {}, expect.any(AbortSignal)));
    expect(screen.queryByText("No additional safeguards configured.")).not.toBeInTheDocument();
    expect(api).toHaveBeenCalledTimes(4);
    expect(
      screen.getByRole("button", { name: "Refresh administration" }),
    ).toBeEnabled();
  });
  it("never retries a retention execution after a capacity error", async () => {
    const api = vi.fn(async (path: string, body: unknown) => {
      if (path.endsWith("list_retention_policies")) return { items: [policy] };
      if ((body as { dry_run?: boolean }).dry_run)
        return { dry_run: true, deleted: [{entity_id:"m1"}], flagged: [], skipped: [] };
      throw new ApiError("Pool busy", 503);
    }) as Api;
    render(
      <Admin
        api={api}
        capabilities={{
          operations: ["list_retention_policies", "run_retention"],
        }}
        onMemoryChanged={() => {}}
      />,
    );
    openConfiguration();
    await screen.findByRole("button", { name: "Delete 1 memory…" });
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete 1 memory…" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Pool busy");
    expect(api).toHaveBeenCalledTimes(3);
    expect(
      vi
        .mocked(api)
        .mock.calls.filter(
          ([path, body]) =>
            path === "/actions/run_retention" &&
            (body as { dry_run: boolean }).dry_run === false,
        ),
    ).toHaveLength(1);
  });
});

it("does not expose maintainer recovery operations in the administrator workspace", async () => {
  const api = vi.fn(async (path: string) =>
    path.endsWith("list_retention_policies")
      ? { items: [policy] }
      : path.endsWith("list_retention_candidates")
        ? {
            items: [
              {
                policy_id: "old",
                entity_id: "m",
                status: "marked",
                reason: "age",
              },
            ],
          }
        : { items: [] },
  ) as unknown as Api;
  render(
    <Admin
      api={api}
      capabilities={{
        operations: [
          "list_retention_policies",
          "list_retention_candidates",
          "sweep_retention",
        ],
      }}
      onMemoryChanged={() => {}}
    />,
  );
  openConfiguration();
  await screen.findByRole("button", {name: /Delete memories older than 90 days/});
  expect(screen.queryByRole("button",{name:"Interrupted cleanup tools"})).not.toBeInTheDocument();
  expect(screen.queryByRole("button",{name:"Finish pending deletions…"})).not.toBeInTheDocument();
  expect(api).not.toHaveBeenCalledWith("/actions/sweep_retention",expect.anything());
});

it("does not offer apply after a preview with no changes",async()=>{
 const api=vi.fn(async(path:string)=>path.endsWith("list_retention_policies")?{items:[policy]}:{dry_run:true,deleted:[],flagged:[],skipped:[]}) as Api;
 render(<Admin api={api} capabilities={{operations:["list_retention_policies","run_retention"]}} onMemoryChanged={()=>{}}/>);
 openConfiguration();
 expect(await screen.findByText(/No memories match this rule/)).toBeVisible();
 expect(screen.queryByRole("button",{name:"Delete 1 memory…"})).not.toBeInTheDocument();
});
it("refreshes recorded outcomes after an uncertain cleanup result without retrying deletion",async()=>{
 const changed=vi.fn();
 const api=vi.fn(async(path:string,body:any)=>{
  if(path.endsWith("list_retention_policies"))return {items:[policy]};
  if(path.endsWith("retention_audit"))return {items:[{entity_id:"m1",policy_id:"old",outcome:"deleted",run_id:"partial"}]};
  if(body.dry_run)return {dry_run:true,deleted:[{entity_id:"m1"}],flagged:[],skipped:[]};
  throw new ApiError("Server error",500);
 }) as Api;
 render(<Admin api={api} capabilities={{operations:["list_retention_policies","run_retention","retention_audit"]}} onMemoryChanged={changed}/>);
 openConfiguration();
 fireEvent.click(await screen.findByRole("button",{name:"Delete 1 memory…"}));fireEvent.click(screen.getByRole("button",{name:"Confirm"}));
 expect(await screen.findByRole("alert")).toHaveTextContent("Some memories may already have changed");
 await waitFor(()=>expect(changed).toHaveBeenCalledOnce());
 expect(screen.getByRole("button",{name:"Cleanup history"})).toHaveAttribute("aria-pressed","true");
 expect(vi.mocked(api).mock.calls.filter(([path,body])=>path.endsWith("run_retention")&&(body as any)?.dry_run===false)).toHaveLength(1);
 expect(await screen.findByRole("cell",{name:"Deleted"})).toBeVisible();
});


it("keeps learning settings in Status with navigation visible and a direct edit action", async () => {
 const api=vi.fn(async(path: string) => path.endsWith("read_processing_profile") ? {profile_id:"standard",revision:1,editable:true,manifest:{processors:[{id:"facts"},{id:"guidelines"}]}} : {items:[{profile_id:"standard",revision:1,editable:true}]}) as Api;
 render(<Admin api={api} capabilities={{operations:["list_processing_profiles","read_processing_profile","write_processing_profile"]}} onMemoryChanged={()=>{}}/>);
 expect(await screen.findByText("Facts and preferences · Guidelines for future tasks")).toBeVisible();
 expect(screen.getByRole("heading",{name:"Learning settings"})).toBeVisible();
 expect(screen.getByRole("tab",{name:"Keep & remove memories"})).toBeVisible();
 expect(screen.queryByRole("button",{name:"Technical settings"})).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole("button",{name:"Edit learning settings"}));
 const editor = screen.getByRole("dialog", {name:"Edit standard"});
 expect(editor).toBeVisible();
 fireEvent.click(within(editor).getByRole("button",{name:"Cancel"}));
 fireEvent.click(screen.getByRole("tab",{name:"Keep & remove memories"}));
 expect(screen.queryByRole("heading",{name:"Learning settings"})).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole("tab",{name:"Status"}));
 expect(await screen.findByText("Facts and preferences · Guidelines for future tasks")).toBeVisible();
});

it("opens schedule editing with persisted values and saves against its revision", async () => {
  const schedule = { schedule_id: "daily", revision: 7, definition: { policy_id: "unused", dry_run: false, spec: { schedule: "15 3 * * *", timeZone: "Etc/UTC", suspend: false, concurrencyPolicy: "Forbid", startingDeadlineSeconds: 600 } } };
  const api = vi.fn(async (path: string) => {
    if (path.endsWith("list_retention_policies")) return { items: [{ policy_id: "unused", name: "Unused memories", enabled: true, policy: { rules: [{ entity_type: "fact", action: "delete", max_unused_days: 90 }] } }] };
    if (path.endsWith("list_retention_schedules")) return { items: [schedule] };
    if (path.endsWith("write_retention_schedule")) return { schedule_id: "daily" };
    return { items: [] };
  }) as unknown as Api;
  render(<Admin api={api} capabilities={{ operations: ["list_retention_policies", "list_retention_schedules", "change_retention_schedule", "write_retention_schedule"] }} onMemoryChanged={() => {}} />);
  openConfiguration();
  fireEvent.click(await screen.findByRole("button", { name: "Edit schedule" }));
  expect(screen.getByLabelText("Time (UTC)")).toHaveValue("03:15");
  fireEvent.change(screen.getByLabelText("Time (UTC)"), { target: { value: "04:30" } });
  fireEvent.click(screen.getByRole("button", { name: "Save schedule" }));
  await waitFor(() => expect(api).toHaveBeenCalledWith("/actions/write_retention_schedule", { schedule_id: "daily", policy_id: "unused", expected_revision: 7, dry_run: false, spec: { ...schedule.definition.spec, schedule: "30 4 * * *", suspend: false } }));
});

it("does not preview cleanup in the background while viewing Status", async () => {
 const api = vi.fn(async (path: string) => path.endsWith("list_retention_policies") ? {items:[policy]} : {items:[]}) as Api;
 render(<Admin api={api} capabilities={{operations:["list_retention_policies","run_retention"]}} onMemoryChanged={()=>{}}/>);
 await waitFor(()=>expect(screen.getByRole("button",{name:"Refresh administration"})).toBeEnabled());
 expect(vi.mocked(api).mock.calls.some(([path])=>path.endsWith("run_retention"))).toBe(false);
 openConfiguration();
 await waitFor(()=>expect(vi.mocked(api).mock.calls.some(([path])=>path.endsWith("run_retention"))).toBe(true));
});
