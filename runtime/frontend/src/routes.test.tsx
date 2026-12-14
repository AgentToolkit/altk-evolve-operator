import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { currentRoute, useWorkspaceRoute } from "./routes";

afterEach(() => window.history.replaceState(null, "", "/"));
it("restores direct admin links and preserves conversation context on navigation", () => {
  window.history.replaceState(null, "", "/ui/admin/memories?conversation=example");
  const { result } = renderHook(useWorkspaceRoute);
  expect(result.current.route).toBe("/ui/admin/memories");
  act(() => result.current.navigate("/ui/admin/retention"));
  expect(location.pathname).toBe("/ui/admin/retention");
  expect(location.search).toBe("?conversation=example");
  act(() => {
    window.history.replaceState(null, "", "/ui/admin/status");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(result.current.route).toBe("/ui/admin/status");
});
it("normalizes legacy links without dropping Ask Evolve or conversation context", () => {
  window.history.replaceState(null, "", "/ui/?conversation=example#ask");
  renderHook(useWorkspaceRoute);
  expect(location.pathname + location.search + location.hash).toBe("/ui/memory?conversation=example#ask");
});
it("recognizes legacy administration links", () => {
  window.history.replaceState(null, "", "/ui/#admin");
  expect(currentRoute()).toBe("/ui/admin/status");
});
