import { useEffect, useState } from "react";

export const adminPaths = ["/ui/admin/status", "/ui/admin/memories", "/ui/admin/retention"] as const;
export function currentRoute() {
  const path = window.location.pathname.replace(/\/$/, "");
  if (adminPaths.includes(path as typeof adminPaths[number])) return path;
  if (path === "/ui/admin" || window.location.hash === "#admin") return adminPaths[0];
  return "/ui/memory";
}
export function useWorkspaceRoute() {
  const [route, setRoute] = useState(currentRoute);
  useEffect(() => {
    const sync = () => setRoute(currentRoute());
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
    };
  }, []);
  useEffect(() => {
    // Normalize old hash links without losing conversation/interaction context.
    if (window.location.pathname !== route) {
      const hash = window.location.hash === "#ask" ? "#ask" : "";
      window.history.replaceState(null, "", route + window.location.search + hash);
    }
  }, [route]);
  function navigate(path: string) {
    if (path !== currentRoute() || window.location.hash) {
      window.history.pushState(null, "", path + window.location.search);
    }
    setRoute(path);
  }
  return { route, navigate };
}
