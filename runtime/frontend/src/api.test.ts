import { afterEach, describe, expect, it, vi } from "vitest";
import { makeApi } from "./api";
afterEach(() => vi.unstubAllGlobals());
describe("management error responses", () => {
  it("explains a backend legal hold", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 409,
        json: async () => ({ detail: "Memory is under legal hold" }),
      })),
    );
    await expect(
      makeApi("")("/actions/delete_memory", { entity_id: "a" }),
    ).rejects.toThrow("Memory is under legal hold");
  });
  it("does not display arbitrary server detail", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 409,
        json: async () => ({ detail: "sensitive database exception" }),
      })),
    );
    await expect(
      makeApi("")("/actions/delete_memory", { entity_id: "a" }),
    ).rejects.toThrow("Refresh and review");
  });
});
it("retries a busy read but never repeats a write", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, status: 503 })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ items: [] }),
    });
  vi.stubGlobal("fetch", fetch);
  await expect(makeApi("")("/actions/admin_list_users", {})).resolves.toEqual({
    items: [],
  });
  expect(fetch).toHaveBeenCalledTimes(2);
  fetch.mockReset().mockResolvedValue({ ok: false, status: 503 });
  await expect(makeApi("")("/actions/run_retention", {})).rejects.toThrow(
    "503",
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("uses only same-origin browser sessions and identifies UI requests", async () => {
  const fetch = vi.fn().mockResolvedValue({ok: true, json: async () => ({})});
  vi.stubGlobal("fetch", fetch);
  await makeApi("")("/actions/delete_memory", {entity_id: "a"});
  expect(fetch.mock.calls[0][1].credentials).toBe("same-origin");
  expect(fetch.mock.calls[0][1].headers["X-Evolve-UI"]).toBe("1");
  expect(fetch.mock.calls[0][1].headers.Authorization).toBeUndefined();
});

it.each(["https://evil.test/login", "//evil.test/login", "/\\evil", "/login?next=https://evil.test"])("rejects unsafe gateway login target %s", async (login) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ok:false, status:401, headers:new Headers({"X-Evolve-Login":login.trim()})}));
  try { await makeApi("")("/capabilities"); } catch (error) {
    expect((error as {loginPath?:string}).loginPath).toBeUndefined();
  }
});
