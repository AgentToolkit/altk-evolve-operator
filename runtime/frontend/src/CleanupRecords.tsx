import { useState } from "react";
import { Button, Modal } from "@carbon/react";
type Row = Record<string, any>;
export const cleanupOutcome = (value: string) =>
  (
    ({
      review: "Kept for review",
      flagged: "Kept for review",
      pending: "Waiting for deletion",
      marked: "Prepared for deletion",
      held: "Kept by a safeguard",
      deleted: "Deleted",
      missing: "Already removed",
      retained_changed: "Kept — memory changed",
      policy_changed: "Kept — rule changed",
      skipped: "Kept",
      retained: "Kept",
    }) as Record<string, string>
  )[value] || "Other outcome";
export const cleanupTime = (value?: string) =>
  value
    ? new Date(value).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone: "UTC",
      }) + " UTC"
    : "Time not recorded";
export function CleanupRecords({
  items,
  policies,
  candidates = false,
}: {
  items: Row[];
  policies: Row[];
  candidates?: boolean;
}) {
  const [all, setAll] = useState(false);
  const [selected, setSelected] = useState<Row>();
  const [copied, setCopied] = useState(false);
  const waiting = new Set(["review", "pending", "held"]);
  const shown =
    candidates && !all ? items.filter((r) => waiting.has(r.status)) : items;
  const groups = new Map<string, Row>();
  for (const row of shown) {
    const outcome =
      row.status ||
      row.outcome ||
      row.action ||
      row.metadata?.retention_action ||
      "unknown";
    const key = [row.policy_id, row.run_id || "", outcome].join(":");
    const group = groups.get(key) || {
      key,
      policy:
        policies.find((p) => p.policy_id === row.policy_id)?.name ||
        "Rule name unavailable",
      outcome,
      items: [],
      time: row.updated_at || row.occurred_at,
    };
    group.items.push(row);
    groups.set(key, group);
  }
  return (
    <div className="cleanup-records">
      <div className="cleanup-records-context">
        <p>
          {candidates
            ? "Review flags keep memories stored. They do not approve or schedule deletion."
            : "Manual and automatic cleanup events. ‘Already removed’ means another cleanup removed that record; it is not a failed deletion."}
        </p>
        {candidates && (
          <Button kind="ghost" size="sm" onClick={() => setAll(!all)}>
            {all ? "Show outstanding records" : "Include completed records"}
          </Button>
        )}
      </div>
      {!shown.length ? (
        <p>
          {candidates
            ? "No outstanding cleanup records in this result."
            : "No cleanup events recorded."}
        </p>
      ) : (
        <table className="cleanup-records-table">
          <thead>
            <tr>
              <th>Cleanup rule</th>
              <th>Outcome</th>
              <th>Memories</th>
              <th>Recorded</th>
              <th>
                <span className="cds--visually-hidden">Details</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {[...groups.values()].map((g) => (
              <tr key={g.key}>
                <td>{g.policy}</td>
                <td>{cleanupOutcome(g.outcome)}</td>
                <td>{g.items.length}</td>
                <td>{cleanupTime(g.time)}</td>
                <td>
                  <Button
                    kind="ghost"
                    size="sm"
                    onClick={() => {
                      setSelected(g);
                      setCopied(false);
                    }}
                  >
                    View records
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="admin-caption">
        Based on the latest {items.length} returned records; earlier history may
        not be included.
      </p>
      {selected && (
        <Modal
          open
          passiveModal
          size="md"
          modalHeading={`${selected.policy} · ${cleanupOutcome(selected.outcome)}`}
          onRequestClose={() => setSelected(undefined)}
        >
          <p>
            {selected.items.length} memory records. Memory content is not
            included in administration.
          </p>
          <ul className="cleanup-record-references">
            {selected.items.map((r: Row, i: number) => (
              <li key={i}>
                Record {r.entity_id || r.id}
                {r.entity_type ? ` · ${r.entity_type}` : ""}
              </li>
            ))}
          </ul>
          <Button
            kind="ghost"
            size="sm"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(
                  JSON.stringify(selected.items, null, 2),
                );
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}
          >
            Copy technical details
          </Button>
          {copied && <p role="status">Details copied.</p>}
        </Modal>
      )}
    </div>
  );
}
