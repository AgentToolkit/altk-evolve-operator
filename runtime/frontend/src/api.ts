export type Memory = {
  id: string;
  type: string;
  content?: unknown;
  content_preview?: string;
  created_at?: string;
  metadata: Record<string, unknown>;
};
export type Capabilities = { operations: string[]; auth_mode?: string };
export type Api = <T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
) => Promise<T>;
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public loginPath?: string,
  ) {
    super(message);
  }
}
// A gateway may advertise its same-origin login route, never an arbitrary URL.
export function safeLoginPath(value: string | null | undefined): string | undefined {
  return value && /^\/[A-Za-z0-9][A-Za-z0-9/_-]*$/.test(value) ? value : undefined;
}
export function makeApi(token: string, onAuthenticationRequired?: (loginPath?: string) => void): Api {
  return async (path, body, signal) => {
    // Only known read requests may be retried after transient client-pool pressure.
    const readOnly =
      body === undefined ||
      /^\/actions\/(?:read_|list_|admin_read_|admin_list_)/.test(path);
    let response: Response;
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      response = await fetch(`/api/evolve${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Accept: "application/json",
          "X-Evolve-UI": "1",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
        credentials: "same-origin",
        cache: "no-store",
        referrerPolicy: "no-referrer",
      });
      if (response.status !== 503 || !readOnly || attempt >= 2) break;
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer);
          reject(signal?.reason);
        };
        const timer = setTimeout(
          () => {
            signal?.removeEventListener("abort", abort);
            resolve();
          },
          250 * (attempt + 1),
        );
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
      });
    }
    if (!response.ok) {
      if (response.status === 401) {
        onAuthenticationRequired?.(safeLoginPath(response.headers?.get("X-Evolve-Login")));
      }
      if (response.status === 409) {
        const problem = await response.json().catch(() => null);
        const safeMessages = new Set([
          "Memory is under legal hold",
          "Schedule revision conflict",
          "Learning lifecycle is disabled",
        ]);
        if (safeMessages.has(problem?.detail)) throw new Error(problem.detail);
        throw new Error(
          "The record changed or the operation is blocked. Refresh and review before retrying.",
        );
      }
      throw new ApiError(
        response.status === 401 || response.status === 403
          ? "Access denied. Check your session credentials."
          : `Request failed (${response.status}). Please retry.`,
        response.status,
        response.status === 401
          ? safeLoginPath(response.headers?.get("X-Evolve-Login"))
          : undefined,
      );
    }
    return response.json();
  };
}
export const contentText = (value: unknown): string =>
  typeof value === "string"
    ? value
    : value == null
      ? ""
      : JSON.stringify(value, null, 2);
export const title = (memory: Memory) =>
  String(
    memory.metadata?.title ||
      contentText(memory.content) ||
      memory.content_preview ||
      memory.id,
  );
