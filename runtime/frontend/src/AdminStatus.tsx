import { Button, Column, Grid } from "@carbon/react";
import { Preferences } from "./AdminExtras";
import type { Api, Capabilities } from "./api";
type Row = Record<string, any>;

export function AdminStatus({
  api,
  capabilities,
  data,
  errors,
  loading,
  onHelp,
  onHistory,
}: {
  api: Api;
  capabilities: Capabilities;
  data: Record<string, Row>;
  errors: Record<string, string>;
  loading: boolean;
  onHelp: (owner?: string) => void;
  onHistory: () => void;
}) {
  const inventory = data.admin_list_memories;
  const jobs: Row[] = data.list_retention_jobs?.items || [];
  const attention = jobs.filter((j) =>
    ["failed", "interrupted", "cancelling"].includes(j.status),
  );
  const canHelp = capabilities.operations.some((op) =>
    ["admin_list_users", "admin_list_memories"].includes(op),
  );
  return (
    <Grid className="admin-task-home">
      <Column sm={4} md={8} lg={16}>
        <div className="admin-task-intro">
          <h2>Is memory working?</h2>
          <p>
            Check what is enabled and what has been saved. For a missing memory,
            start with the conversation where it should have been learned.
          </p>
        </div>
      </Column>
      <Column sm={4} md={8} lg={16}>
        <section className="admin-status-sheet" aria-label="Memory status">
          <div className="admin-status-line">
            <h3>Application setting</h3>
            {loading ? (
              <p role="status">Checking settings…</p>
            ) : (
              <Preferences api={api} capabilities={capabilities} admin />
            )}
          </div>
          <div className="admin-status-line">
            <h3>Saved information</h3>
            {errors.admin_list_memories ? (
              <p role="alert">
                We couldn’t check saved memories. Refresh to try again.
              </p>
            ) : inventory ? (
              <>
                <p className="admin-count">
                  <strong>{inventory.total}</strong>{" "}
                  {inventory.total === 1 ? "memory" : "memories"} reported
                  {inventory.truncated ? " in a limited scan" : ""}
                </p>
                <p>
                  Saved records. To check a missing or unused memory, choose
                  Help a user.
                </p>
              </>
            ) : (
              <p>
                {loading
                  ? "Checking saved memories…"
                  : "Your access does not include the memory inventory."}
              </p>
            )}
          </div>
          <div className="admin-status-line">
            <h3>Conversation processing</h3>
            <p>No conversation checked yet.</p>
            <Button
              kind="tertiary"
              disabled={!canHelp}
              onClick={() => onHelp()}
            >
              Check a conversation
            </Button>
          </div>
          <div className="admin-status-line">
            <h3>Cleanup</h3>
            {errors.list_retention_jobs ? (
              <p role="alert">
                Cleanup history is unavailable. Refresh before drawing a
                conclusion.
              </p>
            ) : loading ? (
              <p>Checking cleanup history…</p>
            ) : !data.list_retention_jobs ? (
              <p>Cleanup history is not available with your access.</p>
            ) : attention.length ? (
              <>
                <p>
                  <strong>
                    {attention.length} reported{" "}
                    {attention.length === 1 ? "run needs" : "runs need"}{" "}
                    attention.
                  </strong>
                </p>
                <p>
                  A run failed, was interrupted, or is waiting to stop. Review
                  its result before retrying.
                </p>
              </>
            ) : jobs.length ? (
              <p>
                {jobs.length} cleanup runs reported. No failed or interrupted
                runs in this list.
              </p>
            ) : (
              <p>
                No cleanup runs are reported. You can preview a rule before
                changing any memories.
              </p>
            )}
            <Button kind="ghost" onClick={onHistory}>
              Review cleanup history
            </Button>
          </div>
        </section>
      </Column>
    </Grid>
  );
}
