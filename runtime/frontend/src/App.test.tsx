import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import App, { MemoryWorkspace } from "./App";
import type { Api, Memory } from "./api";
const memories: Memory[] = [
  { id: "a", type: "fact", content: "Alpha preference", metadata: {} },
  { id: "b", type: "fact", content: "Beta preference", metadata: {} },
];
const caps = {
  operations: ["list_memories", "read_memory", "ask_evolve"],
  auth_mode: "Local",
};
const apiFor = (read?: (id: string) => Promise<Memory>): Api =>
  vi.fn(async (path, body) =>
    path.endsWith("list_memories")
      ? { items: memories, next_cursor: null }
      : read
        ? read((body as { entity_id: string }).entity_id)
        : memories.find(
            (item) => item.id === (body as { entity_id: string }).entity_id,
          ),
  ) as Api;
describe("memory workspace integration", () => {
  it("selects first loaded memory and replaces selection after search", async () => {
    render(
      <MemoryWorkspace api={apiFor()} capabilities={caps} onAsk={() => {}} />,
    );
    const first = await screen.findByRole("button", {
      name: /Alpha preference/,
    });
    expect(first).toHaveAttribute("aria-pressed", "true");
    await waitFor(() =>
      expect(
        within(screen.getByRole("complementary")).getByText("Alpha preference"),
      ).toBeVisible(),
    );
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "Beta" },
    });
    expect(
      await screen.findByRole("button", { name: /Beta preference/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await waitFor(() =>
      expect(
        within(screen.getByRole("complementary")).getByText("Beta preference"),
      ).toBeVisible(),
    );
  });
  it("selects from the topic and type cells as well as the memory button", async () => {
    render(<MemoryWorkspace api={apiFor()} capabilities={caps} onAsk={() => {}} />);
    const alpha = await screen.findByRole("button", { name: "Alpha preference" });
    const beta = screen.getByRole("button", { name: "Beta preference" });
    fireEvent.click(within(beta.closest("tr")!).getAllByRole("cell")[1]);
    expect(beta).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(alpha.closest("tr")!).getAllByRole("cell")[2]);
    expect(alpha).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(beta);
    expect(beta).toHaveAttribute("aria-pressed", "true");
  });
  it("keeps no-match state honest", async () => {
    render(
      <MemoryWorkspace api={apiFor()} capabilities={caps} onAsk={() => {}} />,
    );
    await screen.findByRole("button", { name: /Alpha preference/ });
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "not present" },
    });
    expect(screen.getByText("No matching memories")).toBeVisible();
    expect(
      screen.queryByRole("button", { pressed: true }),
    ).not.toBeInTheDocument();
  });
  it("displays request errors without invented records", async () => {
    const failing = vi
      .fn()
      .mockRejectedValue(
        new Error("Request failed (503). Please retry."),
      ) as Api;
    render(
      <MemoryWorkspace api={failing} capabilities={caps} onAsk={() => {}} />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("503");
    expect(screen.queryByText("No memories yet")).not.toBeInTheDocument();
  });
  it("ignores late detail reads after selection changes", async () => {
    let resolveAlpha!: (m: Memory) => void;
    const delayed = new Promise<Memory>((resolve) => {
      resolveAlpha = resolve;
    });
    render(
      <MemoryWorkspace
        api={apiFor((id) =>
          id === "a" ? delayed : Promise.resolve(memories[1]),
        )}
        capabilities={caps}
        onAsk={() => {}}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Beta preference/ }),
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("complementary")).getByText("Beta preference"),
      ).toBeVisible(),
    );
    await act(async () => resolveAlpha(memories[0]));
    expect(
      within(screen.getByRole("complementary")).queryByText("Alpha preference"),
    ).not.toBeInTheDocument();
  });
  it("opens Ask on the same page, keeping Memory and its filters visible", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => ({
        ok: true,
        json: async () =>
          url.endsWith("capabilities")
            ? caps
            : url.endsWith("list_memories")
              ? { items: memories }
              : memories[1],
      })),
    );
    location.hash = "#memory";
    render(<App />);
    await screen.findByRole("button", { name: /Alpha preference/ });
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "Beta" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Expand Ask Evolve" }));
    expect(
      screen.getByRole("region", { name: "Ask Evolve workspace" }),
    ).toBeVisible();
    expect(
      screen.getByRole("complementary", { name: "Memory inspector" }),
    ).toBeVisible();
    expect(screen.getByRole("searchbox")).toHaveValue("Beta");
    fireEvent.change(
      screen.getByLabelText("What would you like to understand?"),
      { target: { value: "Keep this question" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Collapse Ask Evolve" }),
    );
    expect(screen.getByRole("searchbox")).toHaveValue("Beta");
    expect(
      screen.queryByRole("region", { name: "Ask Evolve workspace" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Expand Ask Evolve" }));
    expect(
      screen.getByLabelText("What would you like to understand?"),
    ).toHaveValue("Keep this question");
    vi.unstubAllGlobals();
  });
});

it("navigates to personal memory and disables assistance while preserving inspection and deletion", async () => {
  let enabled = true;
  const preferences = () => ({
    instance_enabled: true,
    user_enabled: enabled,
    effective_enabled: enabled,
    user_revision: 0,
    instance_revision: 0,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("write_memory_preferences")) enabled = false;
      return {
        ok: true,
        json: async () =>
          url.endsWith("capabilities")
            ? {
                operations: [
                  ...caps.operations,
                  "delete_memory",
                  "read_memory_preferences",
                  "write_memory_preferences",
                  "write_instance_memory_preferences",
                ],
              }
            : url.includes("memory_preferences")
              ? preferences()
              : url.endsWith("list_memories")
                ? { items: memories }
                : memories[0],
      };
    }),
  );
  try {
    render(<App />);
    await screen.findByRole("button", { name: "Alpha preference" });
    fireEvent.click(screen.getByRole("button", { name: "Administration" }));
    expect(await screen.findByRole("tab", { name: "Overview" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "My memory" }));
    expect(
      await screen.findByRole("heading", { name: "My memory" }),
    ).toBeVisible();
    expect(screen.queryByRole("dialog", {name: "My memory"})).not.toBeInTheDocument();
    const toggle = await screen.findByRole("switch");
    await waitFor(() => expect(toggle).toBeEnabled());
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Expand Ask Evolve" }),
      ).toBeDisabled(),
    );
    expect(screen.getByRole("button", { name: "Delete memory" })).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Inspect record" }),
    ).toBeEnabled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([503, 500, 403, 0])("does not request a token for failure %s and can reconnect locally", async (status) => {
  let healthy = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (!healthy) {
      if (!status) throw new TypeError("Failed to fetch");
      return { ok: false, status };
    }
    return { ok: true, json: async () => url.endsWith("capabilities") ? caps : url.endsWith("list_memories") ? {items: memories} : memories[0] };
  }));
  try {
    render(<App />);
    await screen.findByRole("button", {name: "Try again"}, {timeout: 3000});
    expect(screen.queryByLabelText(/Bearer token/)).not.toBeInTheDocument();
    healthy = true;
    fireEvent.click(screen.getByRole("button", {name: "Try again"}));
    await screen.findByRole("button", {name: "Alpha preference"});
    expect(screen.queryByLabelText(/Bearer token/)).not.toBeInTheDocument();
  } finally { vi.unstubAllGlobals(); }
});

it("keeps credential entry for an actual authentication challenge", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ok: false, status: 401})));
  try {
    render(<App />);
    expect(await screen.findByLabelText(/Bearer token/)).toBeVisible();
  } finally { vi.unstubAllGlobals(); }
});

it("reconnects a local workspace restored from the browser cache", async () => {
  const fetcher = vi.fn(async (url: string) => ({ok: true, json: async () => url.endsWith("capabilities") ? caps : url.endsWith("list_memories") ? {items: memories} : memories[0]}));
  vi.stubGlobal("fetch", fetcher);
  try {
    render(<App />);
    await screen.findByRole("button", {name: "Alpha preference"});
    act(() => window.dispatchEvent(new Event("pagehide")));
    await screen.findByRole("button", {name: "Connect"});
    const restored = new Event("pageshow");
    Object.defineProperty(restored, "persisted", {value: true});
    act(() => window.dispatchEvent(restored));
    await screen.findByRole("button", {name: "Alpha preference"});
    expect(screen.queryByLabelText(/Bearer token/)).not.toBeInTheDocument();
  } finally { vi.unstubAllGlobals(); }
});

it("offers gateway sign-in instead of token entry after session expiry", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ok:false, status:401, headers:new Headers({"X-Evolve-Login":"/auth/login"})})));
  try {
    render(<App />);
    expect(await screen.findByRole("link", {name:"Sign in"})).toHaveAttribute("href", "/auth/login");
    expect(screen.queryByLabelText(/Bearer token/)).not.toBeInTheDocument();
  } finally { vi.unstubAllGlobals(); }
});

it("offers sign-in when the session expires after workspace initialization", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("capabilities")
    ? {ok:true, json:async () => caps}
    : {ok:false, status:401, headers:new Headers({"X-Evolve-Login":"/auth/login"})}));
  try {
    render(<App />);
    expect(await screen.findByRole("link", {name:"Sign in"})).toHaveAttribute("href", "/auth/login");
    expect(screen.getByRole("alert")).toHaveTextContent("session has expired");
    expect(screen.queryByLabelText(/Bearer token/)).not.toBeInTheDocument();
  } finally { vi.unstubAllGlobals(); }
});
