import { useEffect, useState, useRef } from "react";
import {
  Button,
  Checkbox,
  Modal,
  Select,
  SelectItem,
  TextInput,
  Toggle,
} from "@carbon/react";
import type { Api, Capabilities } from "./api";
type Row = Record<string, any>;
const date = (value: unknown) =>
  value ? new Date(String(value)).toLocaleString() : "Not recorded";

export function Preferences({
  api,
  capabilities,
  admin = false,
  onChange,
}: {
  api: Api;
  capabilities: Capabilities;
  admin?: boolean;
  onChange?: (value: Row) => void;
}) {
  const [value, setValue] = useState<Row>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const notify = useRef(onChange);
  notify.current = onChange;
  const can = (op: string) => capabilities.operations.includes(op);
  function accept(v: Row) {
    setValue(v);
    notify.current?.(v);
  }
  useEffect(() => {
    let active = true;
    async function refresh() {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const v = await api<Row>("/actions/read_memory_preferences", {});
          if (active) {
            accept(v);
            setError("");
          }
          return;
        } catch (e) {
          if (attempt === 2) {
            if (active) setError((e as Error).message);
            return;
          }
          await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
        }
      }
    }
    if (can("read_memory_preferences")) void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
    };
  }, [api]);
  async function change(enabled: boolean) {
    if (!value) return;
    setBusy(true);
    setError("");
    try {
      accept(
        await api<Row>(
          `/actions/write_${admin ? "instance_" : ""}memory_preferences`,
          {
            enabled,
            expected_revision:
              value[admin ? "instance_revision" : "user_revision"],
          },
        ),
      );
    } catch (e) {
      setError((e as Error).message);
      try {
        accept(await api<Row>("/actions/read_memory_preferences", {}));
      } catch {}
    } finally {
      setBusy(false);
    }
  }
  if (!can("read_memory_preferences")) return null;
  return (
    <section
      className={admin ? "admin-preferences" : "user-preferences"}
      aria-label={
        admin ? "Application memory preference" : "Personal memory preference"
      }
    >
      <div className="memory-preference-row">
        {value && (
          <Toggle
            id={admin ? "instance-memory" : "personal-memory"}
            labelText={admin ? "Enable Memory" : "Memory for me"}
            labelA="Off"
            labelB="On"
            toggled={
              value ? value[admin ? "instance_enabled" : "user_enabled"] : false
            }
            disabled={
              !value ||
              busy ||
              !can(
                admin
                  ? "write_instance_memory_preferences"
                  : "write_memory_preferences",
              ) ||
              (!admin && !value.instance_enabled)
            }
            onToggle={(v) => void change(v)}
          />
        )}
        <p role="status">
          {!value
            ? "Loading memory setting…"
            : !admin && !value.instance_enabled
              ? "Memory is off for this application."
              : value[admin ? "instance_enabled" : "effective_enabled"]
                ? "Agents can save and use memories."
                : "Memory is off. You can still browse and delete stored memories."}
        </p>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function AdminInventory({
  api,
  initialOwner = "",
}: {
  api: Api;
  initialOwner?: string;
}) {
  const [searchedOwner, setSearchedOwner] = useState("");
  const [owner, setOwner] = useState(initialOwner),
    [state, setState] = useState(""),
    [page, setPage] = useState<Row>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function load(cursor?: string) {
    if (!owner.trim()) return;
    setBusy(true);
    setError("");
    setPage(undefined);
    setSearchedOwner(owner.trim());
    try {
      setPage(
        await api<Row>("/actions/admin_list_memories", {
          limit: 50,
          owner: owner.trim(),
          ...(state ? { state } : {}),
          ...(cursor ? { cursor } : {}),
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (initialOwner) void load();
  }, [api, initialOwner]);
  return (
    <section className="admin-extra">
      <h2>Find a user</h2>
      <p>
        Check stored records for an exact user ID. Memory content and
        conversations remain private.
      </p>
      <form
        className="admin-filter"
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
      >
        <TextInput
          id="inventory-owner"
          labelText="User ID"
          value={owner}
          onChange={(e) => setOwner(e.target.value)}
        />
        <Select
          id="inventory-state"
          labelText="State"
          value={state}
          onChange={(e) => setState(e.target.value)}
        >
          <SelectItem value="" text="All states" />
          {["verified", "pending", "unsupported", "flagged"].map((s) => (
            <SelectItem key={s} value={s} text={s} />
          ))}
        </Select>
        <Button type="submit" disabled={busy || !owner.trim()}>
          Find user
        </Button>
      </form>
      {error && <p role="alert">{error}</p>}
      {page && (
        <>
          <h3>Records for {searchedOwner}</h3>
          <p className="admin-caption">
            Personal memory settings and learning history are not available in
            this view. For missing memories, ask the user to check their Memory
            setting, then check the agent’s conversation-submission and learning
            logs. For a wrong answer, open Ask Evolve from the conversation.
          </p>
          <p>
            {page.total} memories{page.truncated ? " · Scan limit reached" : ""}
          </p>
          {page.total === 0 && (
            <p>
              No stored records match this user and state. This does not
              establish whether memory is disabled or learning failed.
            </p>
          )}
          <div className="table-scroll">
            <table className="admin-inventory">
              <thead>
                <tr>
                  <th>Reference</th>
                  <th>User</th>
                  <th>Type</th>
                  <th>State</th>
                  <th>Created</th>
                  <th>Last recorded access</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((r: Row) => (
                  <tr key={r.id}>
                    <td>{r.id}</td>
                    <td>{r.owner || "Unassigned"}</td>
                    <td>{r.type}</td>
                    <td>{r.state}</td>
                    <td title={r.created_at}>{date(r.created_at)}</td>
                    <td title={r.last_accessed}>{date(r.last_accessed)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {page.next_cursor && (
            <Button
              disabled={busy}
              kind="tertiary"
              onClick={() => void load(page.next_cursor)}
            >
              Next page
            </Button>
          )}
        </>
      )}
    </section>
  );
}

function isSimpleAgePolicy(record: Row): boolean {
  const rules = record.policy?.rules;
  if (!Array.isArray(rules) || !rules.length) return false;
  if (rules.length > 1) {
    const compare = ({ name, entity_type, ...rest }: Row) => JSON.stringify(Object.entries(rest).sort(([a], [b]) => a.localeCompare(b)));
    if (rules.length !== 2 || new Set(rules.map(r => r.entity_type)).size !== 2 || !rules.every(r => ["fact", "guideline"].includes(r.entity_type) && compare(r) === compare(rules[0]))) return false;
  }
  const rule = rules[0];
  const knownFields = new Set([
    "name", "action", "entity_type", "max_age_days", "max_unused_days",
    "source_deleted", "min_source_deleted_days", "cascade_derived",
    "on_missing_access_signal",
  ]);
  return (
    Object.keys(rule).every((key) => knownFields.has(key)) &&
    ["flag", "delete"].includes(rule.action) &&
    [null, undefined, "", "fact", "guideline"].includes(rule.entity_type) &&
    ((rule.max_age_days != null) !== (rule.max_unused_days != null)) &&
    Number.isFinite(rule.max_age_days ?? rule.max_unused_days) && (rule.max_age_days ?? rule.max_unused_days) >= 0 &&
    (!rule.on_missing_access_signal || rule.on_missing_access_signal === "skip") && !rule.source_deleted &&
    rule.min_source_deleted_days == null && !rule.cascade_derived
  );
}

export function PolicyEditor({
  record,
  api,
  onClose,
  onSaved,
}: {
  record: Row;
  api: Api;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(record.name),
    [enabled, setEnabled] = useState(record.enabled),
    [rules, setRules] = useState<Row[]>(record.policy?.rules || []),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [simple] = useState(() => isSimpleAgePolicy(record));
  const [basis, setBasis] = useState(record.policy?.rules?.[0]?.max_unused_days != null ? "max_unused_days" : "max_age_days");
  const invalidAge = simple && (rules[0][basis] == null || !Number.isFinite(rules[0][basis]) || rules[0][basis] < 0);
  const updateSimple = (key: string, value: unknown) => setRules(old => old.map(r => ({ ...r, [key]: value })));
  const update = (i: number, k: string, v: unknown) =>
    setRules((old) => old.map((r, n) => (n === i ? { ...r, [k]: v } : r)));
  return (
    <Modal
      open
      modalHeading={`Edit cleanup rule: ${record.name}`}
      primaryButtonText="Save cleanup rule"
      secondaryButtonText="Cancel"
      primaryButtonDisabled={busy || !name.trim() || invalidAge}
      onRequestClose={() => !busy && onClose()}
      onRequestSubmit={async () => {
        setBusy(true);
        setError("");
        try {
          await api("/actions/write_retention_policy", {
            policy_id: record.policy_id,
            name,
            enabled,
            policy: { ...record.policy, rules },
          });
          onSaved();
          onClose();
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <p>Saving updates this rule for future runs. No memories change now.</p>
      {!simple && <p>Conditions are checked in order; the first match wins.</p>}
      <TextInput
        id="policy-edit-name"
        labelText="Cleanup rule name"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      {simple ? (
        <div className="policy-edit-simple">
          <div className="admin-rule-sentence">
            <Select
              id="simple-rule-action"
              labelText="Action"
              hideLabel
              value={rules[0].action}
              onChange={(e) => updateSimple("action", e.target.value)}
            >
              <SelectItem value="flag" text="Review" />
              <SelectItem value="delete" text="Delete" />
            </Select>
            <Select
              id="simple-rule-type"
              labelText="Memory type"
              hideLabel
              value={rules.length === 2 ? "memories" : rules[0].entity_type || ""}
              onChange={(e) => setRules(old => e.target.value === "memories" ? ["fact", "guideline"].map(type => ({ ...old[0], name: type, entity_type: type })) : [{ ...old[0], entity_type: e.target.value || null }])}
            >
              {!rules[0].entity_type && <SelectItem value="" text="all stored types (existing rule)" />}
              <SelectItem value="memories" text="facts and guidelines" />
              <SelectItem value="fact" text="facts" />
              <SelectItem value="guideline" text="guidelines" />
            </Select>
            <Select id="simple-rule-basis" labelText="When" hideLabel value={basis} onChange={e => { const next = e.target.value; setRules(old => old.map(r => ({ ...r, max_age_days: null, max_unused_days: null, [next]: r[basis], on_missing_access_signal: "skip" }))); setBasis(next); }}>
              <SelectItem value="max_age_days" text="older than" />
              <SelectItem value="max_unused_days" text="not used for" />
            </Select>
            <TextInput
              id="simple-rule-days"
              labelText={basis === "max_age_days" ? "Age in days" : "Days since last use"}
              hideLabel
              type="number"
              min={0}
              value={rules[0][basis] ?? ""}
              invalid={invalidAge}
              invalidText="Enter zero or more days."
              onChange={(e) => updateSimple(basis, e.target.value === "" ? null : Number(e.target.value))}
            />
            <span>days.</span>
          </div>
          <p className="admin-caption">
            {rules[0].action === "delete"
              ? "Permanently deletes matching memories."
              : "Flags matching memories for review and keeps them stored."}
            {" "}{basis === "max_age_days" ? "Age is measured from creation." : "Memories without recorded usage are kept."}
          </p>
        </div>
      ) : null}
      <Toggle
        id="policy-enabled"
        labelText="Cleanup rule enabled"
        labelA="Off"
        labelB="On"
        toggled={enabled}
        onToggle={setEnabled}
      />
      <p className="admin-caption">Automatic cleanup runs when this rule has a schedule and is on.</p>
      {!simple && <>
      {rules.map((r, i) => (
        <fieldset className="admin-rule admin-policy-rule" key={i}>
          <legend>Condition {i + 1}</legend>
          <TextInput
            id={`rule-${i}-name`}
            labelText="Condition name"
            value={r.name}
            onChange={(e) => update(i, "name", e.target.value)}
          />
          <Select
            id={`rule-${i}-type`}
            labelText="Memory type"
            value={r.entity_type || ""}
            onChange={(e) => update(i, "entity_type", e.target.value || null)}
          >
            <SelectItem value="" text="All types" />
            <SelectItem value="fact" text="Facts" />
            <SelectItem value="guideline" text="Guidelines" />
            {r.entity_type === "trajectory" && <SelectItem value="trajectory" text="Locally stored trajectories (existing rule)" />}
            {r.entity_type &&
              !["fact", "guideline", "trajectory"].includes(r.entity_type) && (
                <SelectItem value={r.entity_type} text={r.entity_type} />
              )}
          </Select>
          <Select
            id={`rule-${i}-action`}
            labelText="What should happen?"
            helperText={
              r.action === "delete"
                ? "Deletion is permanent. Preview the affected memories before applying this rule."
                : "Flagging keeps memories stored and does not schedule them for deletion."
            }
            value={r.action}
            onChange={(e) => update(i, "action", e.target.value)}
          >
            <SelectItem value="flag" text="Flag for review" />
            <SelectItem value="delete" text="Permanently delete" />
          </Select>
          <TextInput
            id={`${i}-max_age_days`}
            labelText="Older than (days)"
            helperText="Measured from creation, not last use. Leave blank to use another condition below."
            type="number"
            min={0}
            value={r.max_age_days ?? ""}
            onChange={(e) =>
              update(
                i,
                "max_age_days",
                e.target.value === "" ? null : Number(e.target.value),
              )
            }
          />
          <details
            open={
              r.max_unused_days != null ||
              !!r.source_deleted ||
              !!r.cascade_derived
            }
          >
            <summary>Additional conditions and deletion options</summary>
            <Checkbox
              id={`unused-${i}`}
              labelText="Also match memories that have not been used recently"
              checked={r.max_unused_days != null}
              onChange={(_, d) =>
                update(i, "max_unused_days", d.checked ? 90 : null)
              }
            />
            {r.max_unused_days != null && (
              <>
                <TextInput
                  id={`${i}-max_unused_days`}
                  labelText="Unused for more than (days)"
                  helperText="Matches either age or lack of use when both are set. Memories without recorded usage follow the setting below."
                  type="number"
                  min={0}
                  value={r.max_unused_days}
                  onChange={(e) =>
                    update(
                      i,
                      "max_unused_days",
                      e.target.value === "" ? null : Number(e.target.value),
                    )
                  }
                />
                {r.action === "delete" && (
                  <Select
                    id={`missing-${i}`}
                    labelText="If usage was never recorded"
                    helperText="Applies only to matches based on lack of use. Memories matching the age condition can still be deleted."
                    value={r.on_missing_access_signal || "skip"}
                    onChange={(e) =>
                      update(i, "on_missing_access_signal", e.target.value)
                    }
                  >
                    <SelectItem
                      value="skip"
                      text="Keep the memory (recommended)"
                    />
                    <SelectItem value="flag" text="Flag for review instead" />
                    <SelectItem
                      value="delete"
                      text="Permanently delete using creation time"
                    />
                  </Select>
                )}
              </>
            )}
            <Checkbox
              id={`source-${i}`}
              labelText="Only match memories whose source was confirmed deleted"
              checked={!!r.source_deleted}
              onChange={(_, d) =>
                setRules((old) =>
                  old.map((rule, n) =>
                    n === i
                      ? {
                          ...rule,
                          source_deleted: d.checked,
                          ...(!d.checked
                            ? { min_source_deleted_days: null }
                            : {}),
                        }
                      : rule,
                  ),
                )
              }
            />
            {r.source_deleted && (
              <TextInput
                id={`${i}-min_source_deleted_days`}
                labelText="Wait after confirmed source deletion (days)"
                helperText="Requires a recorded confirmation of source deletion. This condition does not delete the source conversation."
                type="number"
                min={0}
                value={r.min_source_deleted_days ?? ""}
                onChange={(e) =>
                  update(
                    i,
                    "min_source_deleted_days",
                    e.target.value === "" ? null : Number(e.target.value),
                  )
                }
              />
            )}
            {((r.action === "delete" &&
              (!r.entity_type || r.entity_type === "trajectory")) ||
              r.cascade_derived) && (
              <Checkbox
                id={`cascade-${i}`}
                labelText="When deleting conversation records, also delete memories derived from them"
                checked={!!r.cascade_derived}
                onChange={(_, d) => update(i, "cascade_derived", d.checked)}
              />
            )}
          </details>
          <Button
            kind="danger--ghost"
            onClick={() => setRules((old) => old.filter((_, n) => n !== i))}
          >
            Remove condition {i + 1}
          </Button>
        </fieldset>
      ))}
      <Button
        kind="tertiary"
        onClick={() =>
          setRules((old) => [
            ...old,
            {
              name: `rule-${old.length + 1}`,
              action: "flag",
              max_age_days: 90,
            },
          ])
        }
      >
        Add condition
      </Button>
      </>}
      {error && <p role="alert">{error}</p>}
    </Modal>
  );
}

export function ProfileEditor({
  record,
  api,
  onClose,
  onSaved,
}: {
  record: Row;
  api: Api;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [processors, setProcessors] = useState<Row[]>(
      (record.definition || record.manifest)?.processors || [],
    ),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [showModels, setShowModels] = useState(false);
  const [disabledDrafts, setDisabledDrafts] = useState<Record<string, Row>>({});
  const originals: Row[] = (record.definition || record.manifest)?.processors || [];
  return (
    <Modal
      open
      modalHeading={`Edit ${record.profile_id}`}
      primaryButtonText="Save changes"
      secondaryButtonText="Cancel"
      primaryButtonDisabled={busy || !processors.length}
      onRequestClose={() => !busy && onClose()}
      onRequestSubmit={async () => {
        setBusy(true);
        setError("");
        try {
          await api("/actions/write_processing_profile", {
            profile_id: record.profile_id,
            expected_revision: record.revision,
            definition: {
              schema_version: 1,
              processors: processors.map((p) => ({
                id: p.id,
                plugin: p.plugin,
                config: p.config || {},
              })),
            },
          });
          onSaved();
          onClose();
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <p>Choose what this configuration learns. Changes apply to future learning; existing memories and work already in progress stay unchanged.</p>
      <div className="learning-kind-controls">
        {[{id:"facts",label:"Learn facts and preferences"},{id:"guidelines",label:"Learn guidelines for future tasks"}].map(kind => <Toggle key={kind.id} id={`learn-${kind.id}`} labelText={kind.label} labelA="Off" labelB="On" toggled={processors.some(p=>p.id===kind.id)} disabled={busy} onToggle={on=>{if(on) setProcessors(old=>[...old,disabledDrafts[kind.id] || originals.find(p=>p.id===kind.id) || {id:kind.id,plugin:`evolve.${kind.id}`,config:{}}]); else {const value=processors.find(p=>p.id===kind.id); if(value)setDisabledDrafts(old=>({...old,[kind.id]:value}));setProcessors(old=>old.filter(p=>p.id!==kind.id));}}} />)}
      </div>
      {!processors.length && <p>Keep at least one kind of learning on. To pause all memory, use Enable Memory on Status.</p>}
      <Button kind="ghost" size="sm" aria-expanded={showModels} onClick={()=>setShowModels(!showModels)}>{showModels ? "Hide model settings" : "Model settings"}</Button>
      {showModels && processors.map((p,i)=><fieldset className="admin-rule" key={p.id}>
        <legend>{p.id === "facts" ? "Facts and preferences" : p.id === "guidelines" ? "Guidelines" : p.id}</legend>
        <TextInput id={`model-${i}`} labelText="Model" helperText="Leave blank to use the configured provider default." value={p.config?.model || p.config?.guidelines_model || ""} onChange={e=>setProcessors(old=>old.map((v,n)=>{
          if(n!==i)return v; const config={...v.config}; const key="guidelines_model" in config ? "guidelines_model" : "model"; if(e.target.value)config[key]=e.target.value;else delete config[key];return {...v,config};
        }))} />
      </fieldset>)}
      {error && <p role="alert">{error}</p>}
    </Modal>
  );
}
