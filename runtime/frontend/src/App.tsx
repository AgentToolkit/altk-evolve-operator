import { useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Column,
  Grid,
  Modal,
  Search,
  Select,
  SelectItem,
  TextInput,
} from "@carbon/react";
import {
  makeApi,
  ApiError,
  contentText,
  title,
  type Api,
  type Capabilities,
  type Memory,
} from "./api";
import { Ask } from "./Ask";
import { Admin, hasAdminPanel } from "./Admin";
import { Preferences } from "./AdminExtras";
import { EvidenceView } from "./Evidence";
import { MemoryRecord } from "./MemoryRecord";
import { adminPaths, useWorkspaceRoute } from "./routes";
export function Records({ value }: { value: unknown }) {
  if (value == null) return <p>Not reported</p>;
  if (Array.isArray(value))
    return value.length ? (
      <div>
        {value.map((item, index) => (
          <div className="record" key={index}>
            <Records value={item} />
          </div>
        ))}
      </div>
    ) : (
      <p>No records reported.</p>
    );
  if (typeof value === "object")
    return (
      <dl className="facts">
        {Object.entries(value).map(([key, item]) => (
          <div key={key}>
            <dt>{key.replaceAll("_", " ")}</dt>
            <dd>
              {typeof item === "object" ? (
                <Records value={item} />
              ) : (
                String(item ?? "Not reported")
              )}
            </dd>
          </div>
        ))}
      </dl>
    );
  return <p className="preserve">{String(value)}</p>;
}
export function MemoryWorkspace({
  api,
  capabilities,
  onAsk,
  revision = 0,
  compact = false,
  memoryEnabled = true,
  onPreferencesChanged,
}: {
  api: Api;
  capabilities: Capabilities;
  onAsk: (id: string, label: string) => void;
  revision?: number;
  compact?: boolean;
  memoryEnabled?: boolean;
  onPreferencesChanged?: (value: Record<string, any>) => void;
}) {
  const [items, setItems] = useState<Memory[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [next, setNext] = useState<string | null>(null),
    [history, setHistory] = useState<(string | null)[]>([]),
    [query, setQuery] = useState(""),
    [category, setCategory] = useState(""),
    [sort, setSort] = useState("title"),
    [selected, setSelected] = useState<string | null>(null),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(""),
    [reload, setReload] = useState(0),
    [detail, setDetail] = useState<{
      memory: Memory;
      evidence: unknown;
    } | null>(null),
    [detailError, setDetailError] = useState(""),
    [recordOpen, setRecordOpen] = useState(false),
    [columns, setColumns] = useState(6);
  const [deleteTarget, setDeleteTarget] = useState<Memory | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [deleteNotice, setDeleteNotice] = useState("");
  const split = useRef<HTMLDivElement>(null);
  const inspector = useRef<HTMLElement>(null);
  function selectMemory(id: string) {
    setSelected(id);
    if (window.matchMedia("(max-width: 1055px)").matches) {
      requestAnimationFrame(() => {
        inspector.current?.focus({ preventScroll: true });
        inspector.current?.scrollIntoView({ block: "start" });
      });
    }
  }
  function backToMemories() {
    split.current?.querySelector<HTMLButtonElement>('tr[data-selected="true"] button')?.focus();
  }
  async function deleteMemory() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError("");
    try {
      const receipt = await api<{ deleted: boolean; entity_id: string }>(
        "/actions/delete_memory",
        { entity_id: deleteTarget.id },
      );
      if (receipt.deleted !== true || receipt.entity_id !== deleteTarget.id)
        throw new Error("Deletion was not confirmed. Refresh before retrying.");
      setDeleteTarget(null);
      setDetail(null);
      setSelected(null);
      setDeleteNotice("Memory deleted.");
      setReload((n) => n + 1);
      requestAnimationFrame(() =>
        split.current
          ?.querySelector<HTMLElement>('[aria-label="Memory list"]')
          ?.focus(),
      );
    } catch (error) {
      setDeleteError((error as Error).message);
    } finally {
      setDeleting(false);
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    let live = true;
    setBusy(true);
    setError("");
    setItems([]);
    setDetail(null);
    api<{ items: Memory[]; next_cursor?: string }>(
      "/actions/list_memories",
      { limit: 50, cursor },
      controller.signal,
    )
      .then((value) => {
        if (live) {
          setItems(value.items);
          setNext(value.next_cursor || null);
        }
      })
      .catch((e) => {
        if (live) setError(e.message);
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [api, cursor, reload, revision]);
  const visible = useMemo(
    () =>
      items
        .filter(
          (item) =>
            (!category ||
              String(item.metadata.category || item.type) === category) &&
            [
              title(item),
              item.id,
              contentText(item.content),
              contentText(item.metadata),
            ]
              .join(" ")
              .toLowerCase()
              .includes(query.trim().toLowerCase()),
        )
        .sort((a, b) =>
          sort === "newest"
            ? String(b.created_at || "").localeCompare(
                String(a.created_at || ""),
              ) || a.id.localeCompare(b.id)
            : title(a).localeCompare(title(b)),
        ),
    [items, query, category, sort],
  );
  const active =
    visible.find((item) => item.id === selected)?.id || visible[0]?.id || null;
  useEffect(() => {
    setSelected((current) =>
      visible.some((item) => item.id === current)
        ? current
        : visible[0]?.id || null,
    );
  }, [visible]);
  useEffect(() => {
    setDetail(null);
    setDetailError("");
    setRecordOpen(false);
    if (!active) return;
    const controller = new AbortController();
    let live = true;
    (async () => {
      const memory = await api<Memory>(
        "/actions/read_memory",
        { entity_id: active },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const evidence = capabilities.operations.includes(
        "inspect_memory_evidence",
      )
        ? await api(
            "/actions/inspect_memory_evidence",
            { entity_id: active },
            controller.signal,
          )
        : null;
      return { memory, evidence };
    })()
      .then((value) => {
        if (live && value) setDetail(value);
      })
      .catch((e) => {
        if (live) setDetailError(e.message);
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [active, api, capabilities, reload, revision]);
  return (
    <section aria-label="Memory workspace">
      <Grid className="page-heading">
        <Column sm={4} md={8} lg={compact ? 9 : 16}>
          <h1>My memory</h1>
        </Column>
      </Grid>
      <Preferences
        api={api}
        capabilities={capabilities}
        onChange={onPreferencesChanged}
      />
      <Grid className="toolbar">
        <Column sm={4} md={4} lg={compact ? 9 : 8}>
          <Search
            id="memory-search"
            labelText="Search loaded memories"
            placeholder="Search loaded memories"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            closeButtonLabelText="Clear search"
          />
        </Column>
        <Column sm={2} md={2} lg={4}>
          <Select
            id="category"
            labelText="Topic"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            <SelectItem value="" text="All topics" />
            {[
              ...new Set(
                items.map((item) =>
                  String(item.metadata.category || item.type),
                ),
              ),
            ].map((item) => (
              <SelectItem key={item} value={item} text={item} />
            ))}
          </Select>
        </Column>
        <Column sm={2} md={2} lg={compact ? 5 : 4}>
          <Select
            id="sort"
            labelText="Sort"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
          >
            <SelectItem value="title" text="Alphabetical" />
            <SelectItem value="newest" text="Newest first" />
          </Select>
        </Column>
      </Grid>
      <Grid>
        <Column sm={4} md={8} lg={compact ? 9 : 16}>
          <div className="context">
            <p role="status">
              {busy
                ? "Loading memories…"
                : `${visible.length} ${visible.length === 1 ? "memory" : "memories"}${next || history.length ? ` · Page ${history.length + 1}` : ""}`}
            </p>
            <Button
              kind="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setReload((x) => x + 1)}
            >
              Refresh
            </Button>
          </div>
          {deleteNotice && <p role="status">{deleteNotice}</p>}
          {(next || history.length > 0) && (
            <p className="muted">Search and filters apply to this page.</p>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
        </Column>
      </Grid>
      <div ref={split} className="workbench-body">
        <Grid className="split">
          <Column
            sm={4}
            md={4}
            lg={compact ? 4 : 16 - columns}
            className="catalog-column"
          >
            <div
              className="table-scroll"
              role="region"
              aria-label="Memory list"
              tabIndex={0}
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col">Memory</th>
                    <th scope="col">Topic</th>
                    <th scope="col">Type</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((item) => (
                    <tr key={item.id} className="memory-list-row" data-selected={active === item.id} onClick={() => selectMemory(item.id)}>
                      <td>
                        <button
                          className="memory-row"
                          type="button"
                          aria-pressed={active === item.id}
                        >
                          {title(item)}
                        </button>
                        <span className="memory-mobile-meta">{item.type}{item.metadata.category ? ` · ${String(item.metadata.category)}` : ""}</span>
                      </td>
                      <td>{String(item.metadata.category || "—")}</td>
                      <td>{item.type}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!busy && !error && !visible.length && (
                <div className="empty">
                  <h2>
                    {items.length ? "No matching memories" : "No memories yet"}
                  </h2>
                  <p>
                    {items.length
                      ? "Try a different search or topic."
                      : "Memories will appear here once your connected Evolve service learns them."}
                  </p>
                  {items.length > 0 && (
                    <Button
                      kind="ghost"
                      onClick={() => {
                        setQuery("");
                        setCategory("");
                      }}
                    >
                      Clear filters
                    </Button>
                  )}
                </div>
              )}
            </div>
            {(next || history.length > 0) && (
              <div className="pagination">
                <Button
                  kind="tertiary"
                  size="sm"
                  disabled={busy || !history.length}
                  onClick={() => {
                    setCursor(history.at(-1) ?? null);
                    setHistory((h) => h.slice(0, -1));
                  }}
                >
                  Previous page
                </Button>
                <Button
                  kind="tertiary"
                  size="sm"
                  disabled={busy || !next}
                  onClick={() => {
                    setHistory((h) => [...h, cursor]);
                    setCursor(next);
                  }}
                >
                  Next page
                </Button>
              </div>
            )}
          </Column>
          <Column
            sm={4}
            md={4}
            lg={compact ? 5 : columns}
            className="inspector-column"
          >
            <div
              className="resize"
              role="separator"
              aria-label="Resize memory inspector"
              aria-orientation="vertical"
              aria-valuemin={5}
              aria-valuemax={10}
              aria-valuenow={columns}
              tabIndex={0}
              onKeyDown={(e) => {
                if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
                  e.preventDefault();
                  setColumns((n) =>
                    Math.max(
                      5,
                      Math.min(10, n + (e.key === "ArrowLeft" ? 1 : -1)),
                    ),
                  );
                }
              }}
              onPointerDown={(e) =>
                e.currentTarget.setPointerCapture(e.pointerId)
              }
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  const rect = split.current!.getBoundingClientRect();
                  setColumns(
                    Math.max(
                      5,
                      Math.min(
                        10,
                        Math.round(
                          ((rect.right - e.clientX) / rect.width) * 16,
                        ),
                      ),
                    ),
                  );
                }
              }}
              onPointerUp={(e) =>
                e.currentTarget.releasePointerCapture(e.pointerId)
              }
            />
            <aside ref={inspector} className="inspector" aria-label="Memory inspector" tabIndex={-1}>
              <div className="pane-heading">
                {recordOpen ? "Memory record" : "Selected memory"}
                <Button className="back-to-memories" kind="ghost" size="sm" onClick={backToMemories}>Back to memories</Button>
              </div>
              {detailError ? (
                <div>
                  <p role="alert" className="error">
                    {detailError}
                  </p>
                  <Button kind="ghost" onClick={() => setReload((x) => x + 1)}>
                    Retry details
                  </Button>
                </div>
              ) : active && !detail ? (
                <p role="status">Loading memory details…</p>
              ) : detail ? (
                recordOpen ? (
                  <MemoryRecord
                    key={detail.memory.id}
                    memory={detail.memory}
                    evidence={detail.evidence}
                    onBack={() => setRecordOpen(false)}
                  />
                ) : (
                  <>
                    <p className="memory-kind">
                      {String(
                        detail.memory.metadata.category || detail.memory.type,
                      ).replaceAll("_", " ")}
                    </p>
                    <p className="memory-belief preserve">
                      {contentText(detail.memory.content) ||
                        detail.memory.content_preview ||
                        "Content not reported."}
                    </p>
                    {detail.evidence ? (
                      <EvidenceView
                        key={detail.memory.id}
                        value={detail.evidence}
                        api={
                          capabilities.operations.includes("read_conversation")
                            ? api
                            : undefined
                        }
                      />
                    ) : (
                      <p>Source inspection unavailable.</p>
                    )}
                    {detail.memory.metadata.legal_hold === true && (
                      <p>On legal hold. Deletion is unavailable.</p>
                    )}
                    <div className="memory-actions">
                      {capabilities.operations.includes("delete_memory") && (
                        <Button
                          kind="danger--ghost"
                          size="sm"
                          disabled={detail.memory.metadata.legal_hold === true}
                          onClick={() => {
                            setDeleteError("");
                            setDeleteTarget(detail.memory);
                          }}
                        >
                          Delete memory
                        </Button>
                      )}
                      <Button
                        kind="tertiary"
                        size="sm"
                        disabled={!memoryEnabled}
                        onClick={() =>
                          onAsk(detail.memory.id, title(detail.memory))
                        }
                      >
                        Ask about this memory
                      </Button>
                      <Button
                        kind="ghost"
                        size="sm"
                        onClick={() => setRecordOpen(true)}
                      >
                        Inspect record
                      </Button>
                    </div>
                  </>
                )
              ) : (
                <p>Select a memory to inspect its evidence.</p>
              )}
            </aside>
          </Column>
        </Grid>
      </div>
      <Modal
        open={!!deleteTarget}
        danger
        modalHeading="Delete memory?"
        primaryButtonText={deleting ? "Deleting…" : "Delete permanently"}
        secondaryButtonText="Cancel"
        primaryButtonDisabled={deleting}
        onRequestClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        onRequestSubmit={deleteMemory}
      >
        <p>{deleteTarget ? title(deleteTarget) : ""}</p>
        <p>
          This permanently deletes this memory. Its source conversations remain.
        </p>
        {deleteError && (
          <p role="alert" className="error">
            {deleteError}
          </p>
        )}
      </Modal>
    </section>
  );
}
export default function App() {
  const { route, navigate } = useWorkspaceRoute();
  const adminOpen = route.startsWith("/ui/admin/");
  const [authenticationRequired, setAuthenticationRequired] = useState(false);
  const [loginPath, setLoginPath] = useState<string | undefined>();
  const [memoryEnabled, setMemoryEnabled] = useState<boolean | null>(null);
  const [askOpen, setAskOpen] = useState(location.hash === "#ask"),
    [draftToken, setDraftToken] = useState(""),
    [token, setToken] = useState(""),
    [capabilities, setCapabilities] = useState<Capabilities | null>(null),
    [error, setError] = useState(""),
    [focus, setFocus] = useState(""),
    [focusLabel, setFocusLabel] = useState(""),
    [session, setSession] = useState(0),
    [memoryRevision, setMemoryRevision] = useState(0),
    [disconnected, setDisconnected] = useState(false);
  const api = useMemo(() => makeApi(token, (path) => {
    setAuthenticationRequired(true);
    setLoginPath(path);
    setCapabilities(null);
    setError(path ? "Your session has expired. Sign in to continue." : "Access denied. Check your session credentials.");
  }), [token]);
  useEffect(() => {
    const onHash = () => {
      if (location.hash === "#ask") setAskOpen(true);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let live = true;
    setCapabilities(null);
    setError("");
    setAuthenticationRequired(false);
    setLoginPath(undefined);
    if (disconnected) return;
    api<Capabilities>("/capabilities", undefined, controller.signal)
      .then((value) => {
        if (live) setCapabilities(value);
      })
      .catch((e) => {
        if (live) {
          const needsAuthentication = e instanceof ApiError && e.status === 401;
          setAuthenticationRequired(needsAuthentication);
          setLoginPath(needsAuthentication ? e.loginPath : undefined);
          setError(needsAuthentication ? e.message :
            e instanceof ApiError && e.status === 403
              ? "Your account does not have access to this workspace."
              : "The memory service is unavailable. Try again shortly.");
        }
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [api, session, disconnected]);
  useEffect(() => {
    const clear = () => {
      setToken("");
      setDraftToken("");
      setFocus("");
      setDisconnected(true);
      setCapabilities(null);
    };
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setDisconnected(false);
        setSession((value) => value + 1);
      }
    };
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", resume);
    return () => {
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", resume);
    };
  }, []);
  function openAsk() {
    setAskOpen(true);
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLTextAreaElement>("#ask-content textarea")
        ?.focus(),
    );
  }
  return (
    <>
      <header className="shell">
        <a href="/ui/memory" className="brand" onClick={(event) => { event.preventDefault(); setAskOpen(false); navigate("/ui/memory"); }}>
          Evolve <strong>Memory</strong>
        </a>
        <span className="connection">
          {capabilities
            ? `${capabilities.auth_mode || "Authenticated"} session`
            : disconnected
              ? "Disconnected"
              : error
                ? "Connection unavailable"
                : "Connecting"}
        </span>
        {capabilities?.operations.includes("read_memory_preferences") && (
          <Button
            kind="ghost"
            size="sm"
            className="personal-toggle"
            aria-current={!adminOpen ? "page" : undefined}
            onClick={() => {
              navigate("/ui/memory");
              setAskOpen(false);
            }}
          >
            My memory
          </Button>
        )}
        {capabilities && hasAdminPanel(capabilities) && (
          <Button
            kind="ghost"
            size="sm"
            className="admin-toggle"
            aria-current={adminOpen ? "page" : undefined}
            onClick={() => navigate(adminPaths[0])}
          >
            Administration
          </Button>
        )}
        {capabilities && (
          <button
            className="disconnect"
            onClick={() => {
              setDisconnected(true);
              setCapabilities(null);
              setToken("");
              setDraftToken("");
              setFocus("");
            }}
          >
            Disconnect
          </button>
        )}
      </header>
      <main
        className={
          capabilities
            ? adminOpen && hasAdminPanel(capabilities)
              ? "admin-page"
              : `workbench ${askOpen ? "ask-open" : ""}`
            : undefined
        }
      >
        {disconnected || error ? (
          <Grid>
            <Column sm={4} md={8} lg={16}>
              <h1>{authenticationRequired ? "Connect to Evolve" : disconnected ? "Disconnected" : "Unable to open your memory"}</h1>
              {error && (
                <p role="alert" className="error">
                  {error}
                </p>
              )}
              {loginPath ? (
                <Button href={loginPath}>Sign in</Button>
              ) : <form
                className="auth"
                onSubmit={(e) => {
                  e.preventDefault();
                  setDisconnected(false);
                  setToken(draftToken);
                  setDraftToken("");
                  setSession((x) => x + 1);
                }}
              >
                {authenticationRequired && <>
                <TextInput
                  id="token"
                  type="password"
                  labelText="Bearer token (authenticated deployments only)"
                  value={draftToken}
                  onChange={(e) => setDraftToken(e.target.value)}
                  autoComplete="off"
                />
                <p>
                  Credentials stay in this page’s memory and are cleared on
                  reload.
                </p>
                </>}
                <Button type="submit">{authenticationRequired || disconnected ? "Connect" : "Try again"}</Button>
              </form>}
            </Column>
          </Grid>
        ) : !capabilities ? (
          <p role="status" className="empty">
            Connecting to your memory service…
          </p>
        ) : adminOpen && hasAdminPanel(capabilities) ? (
          <Admin
            panel={adminPaths.indexOf(route as typeof adminPaths[number])}
            onPanelChange={(index) => navigate(adminPaths[index])}
            api={api}
            capabilities={capabilities}
            onMemoryChanged={() => setMemoryRevision((n) => n + 1)}
          />
        ) : (
          <Grid className="workspace-grid" fullWidth narrow>
            <Column id="memory" sm={4} md={8} lg={askOpen ? 9 : 16}>
              <MemoryWorkspace
                api={api}
                capabilities={capabilities}
                revision={memoryRevision}
                compact={askOpen}
                memoryEnabled={
                  memoryEnabled ??
                  !capabilities.operations.includes("read_memory_preferences")
                }
                onPreferencesChanged={(value) => {
                  setMemoryEnabled(value.effective_enabled);
                  if (!value.effective_enabled) setAskOpen(false);
                }}
                onAsk={(id, label) => {
                  setFocus(id);
                  setFocusLabel(label);
                  openAsk();
                }}
              />
            </Column>
            <Column sm={4} md={8} lg={askOpen ? 7 : 16} className="ask-column">
              <section
                id="ask"
                className="ask-section"
                aria-label="Ask Evolve section"
              >
                <Grid>
                  <Column sm={4} md={8} lg={askOpen ? 7 : 16}>
                    <div className="ask-disclosure">
                      <div>
                        <h2>Ask Evolve</h2>
                        {!askOpen && <p>Questions about your memories and their use</p>}
                      </div>
                      <Button
                        kind="tertiary"
                        aria-expanded={askOpen}
                        aria-controls="ask-content"
                        disabled={
                          memoryEnabled === false ||
                          (memoryEnabled === null &&
                            capabilities.operations.includes(
                              "read_memory_preferences",
                            ))
                        }
                        onClick={() => setAskOpen((open) => !open)}
                      >
                        {askOpen ? "Collapse Ask Evolve" : "Expand Ask Evolve"}
                      </Button>
                    </div>
                  </Column>
                </Grid>
                <div
                  id="ask-content"
                  hidden={!askOpen || memoryEnabled === false}
                >
                  {memoryEnabled !== false && (
                    <Ask
                      api={api}
                      capabilities={capabilities}
                      focus={focus}
                      focusLabel={focusLabel}
                      clearFocus={() => setFocus("")}
                      onMemoryChanged={() => setMemoryRevision((n) => n + 1)}
                    />
                  )}
                </div>
              </section>
            </Column>
          </Grid>
        )}
      </main>
    </>
  );
}
