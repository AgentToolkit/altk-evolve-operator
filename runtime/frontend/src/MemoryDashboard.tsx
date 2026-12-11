import { Fragment, useEffect, useState } from "react";
import {
  Button,
  TextInput,
  Select,
  SelectItem,
  Table,
  TableHead,
  TableBody,
  TableRow,
  TableHeader,
  TableCell,
  TableExpandRow,
  TableExpandedRow,
} from "@carbon/react";
import type { Api } from "./api";
import { UserDiagnostics } from "./UserDiagnostics";
import "./MemoryDashboard.scss";

type Account = {
  user_id: string;
  memory_count: number;
  learning_job_count: number;
  matched_conversation_id?: string;
};
type Directory = {
  items: Account[];
  total?: number;
  truncated?: boolean;
  next_cursor?: string;
};
type Inventory = {
  total?: number;
  truncated?: boolean;
  summary?: {
    by_type: Record<string, number>;
    by_state: Record<string, number>;
    created_by_day: Record<string, number>;
  };
};
const formatDay = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
export function MemoryDashboard({
  api,
  inventory,
  initialOwner = "",
  initialConversation = "",
  onConfigure,
}: {
  api: Api;
  inventory?: Inventory;
  initialOwner?: string;
  initialConversation?: string;
  onConfigure: () => void;
}) {
  const [directory, setDirectory] = useState<Directory>();
  const [accountTotal, setAccountTotal] = useState<number>();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState({
    query: initialOwner,
    cursor: "",
    revision: 0,
  });
  const [expanded, setExpanded] = useState(initialOwner);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [days, setDays] = useState(7);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    setDirectory(undefined);
    api<Directory>(
      "/actions/admin_list_users",
      {
        limit: 50,
        ...(search.query ? { query: search.query } : {}),
        ...(search.cursor ? { cursor: search.cursor } : {}),
      },
      controller.signal,
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        setDirectory(result);
        if (!search.query && !search.cursor && !result.truncated)
          setAccountTotal(result.total);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Users could not be loaded. Try again.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [api, search]);
  const summary = inventory?.summary;
  const dates = Array.from({ length: days }, (_, i) => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - days + 1 + i);
    return d.toISOString().slice(0, 10);
  });
  const values = dates.map((day) => summary?.created_by_day[day] || 0);
  const maximum = Math.max(1, ...values);
  const total = values.reduce((a, b) => a + b, 0);
  const typeNames: Record<string, string> = {
    fact: "Facts",
    guideline: "Guidelines",
    strategy: "Strategies",
    preference: "Preferences",
  };
  function submit() {
    let value = query.trim();
    try {
      value = new URL(value).searchParams.get("conversation") || value;
    } catch {}
    setExpanded("");
    setSearch({ query: value, cursor: "", revision: search.revision + 1 });
  }
  return (
    <section className="memory-dashboard" aria-label="Memory dashboard">
      <div className="memory-metrics">
        <div>
          <span>Saved memories</span>
          <strong>
            {inventory?.total == null
              ? "—"
              : `${inventory.total}${inventory.truncated ? "+" : ""}`}
          </strong>
        </div>
        <div>
          <span>Evidence verified</span>
          <strong>{summary?.by_state.verified ?? "—"}</strong>
        </div>
        <div>
          <span>Users</span>
          <strong>{accountTotal ?? "—"}</strong>
        </div>
      </div>
      {inventory?.truncated && (
        <p role="status">Totals cover a limited inventory scan.</p>
      )}
      <div className="memory-graphs">
        <section
          className="memory-trend"
          aria-label="Saved memory creation trend"
        >
          <div className="memory-chart-heading">
            <div>
              <h3>Memories created</h3>
              <p>
                {summary
                  ? `${total} still stored from this period`
                  : "Metrics unavailable"}
              </p>
            </div>
            <Select
              id="memory-period"
              labelText="Period"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            >
              <SelectItem value={7} text="Last 7 days" />
              <SelectItem value={30} text="Last 30 days" />
            </Select>
          </div>
          {summary && (
            <>
              <div
                className="memory-bar-chart"
                role="group"
                aria-label="Memories created by day, UTC"
              >
                <div className="memory-axis">
                  <span>{maximum}</span>
                  <span>0</span>
                </div>
                <div className="memory-bars">
                  {dates.map((date, i) => (
                    <div className="memory-bar-slot" key={date}>
                      <div
                        role="img"
                        tabIndex={0}
                        aria-label={`${formatDay(date)}: ${values[i]} memories`}
                        title={`${formatDay(date)}: ${values[i]}`}
                        style={{
                          height: `${(values[i] / maximum) * 100}%`,
                          minHeight: values[i] ? "3px" : "0",
                        }}
                      >
                        <span>{values[i] || ""}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="memory-chart-dates">
                <span>{formatDay(dates[0])}</span>
                <span>Creation date · UTC</span>
                <span>{formatDay(dates[days - 1])}</span>
              </div>
            </>
          )}
        </section>
        <section className="memory-composition">
          <h3>Memory types</h3>
          <p>Currently stored</p>
          {summary ? (
            Object.entries(summary.by_type)
              .sort((a, b) => b[1] - a[1])
              .map(([type, count]) => (
                <div className="memory-type" key={type}>
                  <div>
                    <span>{typeNames[type] || type}</span>
                    <strong>{count}</strong>
                  </div>
                  <div className="memory-type-track">
                    <span
                      style={{
                        width: `${(count / Math.max(1, inventory?.total || 0)) * 100}%`,
                      }}
                    />
                  </div>
                </div>
              ))
          ) : (
            <p>Metrics unavailable</p>
          )}
          {summary && !Object.keys(summary.by_type).length && (
            <p>No saved memories yet.</p>
          )}
        </section>
      </div>
      <section className="memory-users" aria-label="User metrics">
        <div className="memory-users-heading">
          <div>
            <h3>Users</h3>
            <p>Saved memories and recorded learning requests</p>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <TextInput
              id="dashboard-user-search"
              labelText="Find a user"
              hideLabel
              placeholder="User ID or conversation link"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <Button type="submit" size="md" disabled={busy}>
              Search
            </Button>
            {search.query && (
              <Button
                kind="ghost"
                size="md"
                disabled={busy}
                onClick={() => {
                  setQuery("");
                  setExpanded("");
                  setSearch({
                    query: "",
                    cursor: "",
                    revision: search.revision + 1,
                  });
                }}
              >
                Clear
              </Button>
            )}
          </form>
        </div>
        {error && (
          <p role="alert">
            {error}{" "}
            <Button
              kind="ghost"
              onClick={() =>
                setSearch({ ...search, revision: search.revision + 1 })
              }
            >
              Retry
            </Button>
          </p>
        )}
        {busy && <p role="status">Loading users…</p>}
        <div className="memory-users-scroll">
          <Table aria-label="User memory metrics">
            <TableHead>
              <TableRow>
                <TableHeader id="user-expand">
                  <span className="cds--visually-hidden">Details</span>
                </TableHeader>
                <TableHeader>User</TableHeader>
                <TableHeader>Saved memories</TableHeader>
                <TableHeader>Learning requests</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {directory?.items.map((account) => (
                <Fragment key={account.user_id}>
                  <TableExpandRow
                    expandHeader="user-expand"
                    aria-controls={`user-details-${encodeURIComponent(account.user_id)}`}
                    onClickCapture={(e) => {
                      if (!(e.target as HTMLElement).closest("button"))
                        setExpanded(
                          expanded === account.user_id ? "" : account.user_id,
                        );
                    }}
                    aria-label={`${expanded === account.user_id ? "Collapse" : "Expand"} ${account.user_id}`}
                    isExpanded={expanded === account.user_id}
                    onExpand={() =>
                      setExpanded(
                        expanded === account.user_id ? "" : account.user_id,
                      )
                    }
                  >
                    <TableCell>{account.user_id}</TableCell>
                    <TableCell>{account.memory_count}</TableCell>
                    <TableCell>{account.learning_job_count}</TableCell>
                  </TableExpandRow>
                  {expanded === account.user_id && (
                    <TableExpandedRow
                      id={`user-details-${encodeURIComponent(account.user_id)}`}
                      colSpan={4}
                    >
                      <UserDiagnostics
                        api={api}
                        embedded
                        initialOwner={account.user_id}
                        initialConversation={
                          account.matched_conversation_id ||
                          (account.user_id === initialOwner
                            ? initialConversation
                            : "")
                        }
                        onConfigure={onConfigure}
                      />
                    </TableExpandedRow>
                  )}
                </Fragment>
              ))}
            </TableBody>
          </Table>
        </div>
        {directory && !directory.items.length && (
          <p className="memory-table-note">
            {search.query
              ? "No matching users. Try a user ID or conversation link."
              : "No users recorded yet."}
          </p>
        )}
        {directory?.truncated && (
          <p className="memory-table-note">
            This user list is incomplete. Search for a specific user.
          </p>
        )}
        <div className="memory-table-footer">
          <span>
            {directory?.total != null
              ? `${directory.total} ${search.query ? "matching " : ""}${directory.total === 1 ? "user" : "users"}`
              : ""}
          </span>
          <div>
            {search.cursor && (
              <Button
                kind="ghost"
                size="sm"
                onClick={() => setSearch({ ...search, cursor: "" })}
              >
                First page
              </Button>
            )}
            {directory?.next_cursor && (
              <Button
                kind="ghost"
                size="sm"
                onClick={() =>
                  setSearch({ ...search, cursor: directory.next_cursor! })
                }
              >
                Next page
              </Button>
            )}
          </div>
        </div>
      </section>
    </section>
  );
}
