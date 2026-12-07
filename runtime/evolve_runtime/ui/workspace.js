// Same-origin management workflows. Source references are always inert text.
const labels = {
  list_memories: "Browse memories",
  read_memory: "Read memory",
  edit_memory_metadata: "Edit title and category",
  delete_memory: "Delete memory",
  retrieve_guidelines: "Find guidelines",
  record_memory_attribution: "Record supplied memories",
  list_processing_profiles: "Browse profiles",
  list_memory_attribution: "Memory attribution history",
  read_processing_profile: "Read profile",
  write_processing_profile: "Create or revise profile",
  delete_source_conversation: "Delete source conversation",
  read_source_deletion: "Source deletion status",
  protection_status: "Protection status",
  list_retention_policies: "Retention policies",
  write_retention_policy: "Create or replace policy",
  read_retention_policy: "Read policy",
  run_retention: "Preview or run retention",
  list_retention_schedules: "Retention schedules",
  write_retention_schedule: "Create or revise schedule",
  change_retention_schedule: "Start, stop or delete schedule",
  list_retention_jobs: "Retention jobs",
  read_retention_job: "Retention job details",
  cancel_retention_job: "Cancel retention job",
  retention_audit: "Retention audit",
  set_legal_hold: "Set legal hold",
  inspect_memory_evidence: "Evidence and candidate review",
  verify_memory: "Revalidate memory",
  edit_memory_content: "Edit content and revalidate",
  add_memory_support: "Add supporting evidence",
  consolidate_memory_support: "Consolidate source support",
  list_conversations: "Conversations",
  read_conversation: "Read conversation",
  delete_conversation: "Delete conversation",
  source_health: "Source connection health",
};
const node = (tag, text) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
};
const title = (text) =>
  text.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
function showValue(value, label = "Result") {
  const box = node("section");
  box.className = "operation-result";
  if (value === null || typeof value !== "object") {
    const line = node("p");
    line.append(
      node("strong", `${title(label)}: `),
      node("span", String(value ?? "Not reported")),
    );
    box.append(line);
    return box;
  }
  if (Array.isArray(value)) {
    box.append(node("h3", `${title(label)} (${value.length})`));
    if (!value.length) box.append(node("p", "No records."));
    for (const item of value) box.append(showValue(item, "Record"));
  } else {
    for (const [key, item] of Object.entries(value))
      box.append(showValue(item, key));
  }
  return box;
}
const samples = {
  definition: {
    processors: [{ id: "facts", plugin: "evolve.facts", config: {} }],
  },
  policy: {
    rules: [{ name: "review-old-memories", max_age_days: 90, action: "flag" }],
  },
  spec: {
    schedule: "0 3 * * *",
    timeZone: "Etc/UTC",
    concurrencyPolicy: "Forbid",
    suspend: true,
  },
};
export function installWorkspace({ container, api, capabilities, openapi }) {
  container.replaceChildren();
  let managedProfileInput = null;
  const heading = node("h2", "Memory management");
  const select = node("select");
  select.setAttribute("aria-label", "Memory workflow");
  const choices = (capabilities.operations || []).filter(
    (name) => labels[name],
  );
  for (const name of choices) {
    const option = node("option", labels[name]);
    option.value = name;
    select.append(option);
  }
  const description = node("p");
  const form = node("form");
  const output = node("div");
  output.setAttribute("aria-live", "polite");
  const shortcuts = node("nav");
  shortcuts.className = "workflow-shortcuts";
  for (const [name, label] of [
    ["list_memories", "Memories"],
    ["list_processing_profiles", "Profiles"],
    ["list_conversations", "Conversations"],
    ["list_memory_attribution", "Attribution"],
    ["protection_status", "Protection"],
    ["list_retention_policies", "Retention"],
  ]) {
    if (!choices.includes(name)) continue;
    const button = node("button", label);
    button.type = "button";
    button.className = "secondary";
    button.addEventListener("click", () => choose(name, {}, true));
    shortcuts.append(button);
  }
  container.append(heading, shortcuts, select, description, form, output);
  if (capabilities.operations.includes("save_trajectory")) {
    const archiveForm = node("form");
    archiveForm.append(node("h3", "Save a conversation and learn"));
    const fields = {};
    for (const [key, labelText] of [
      ["conversation", "Conversation ID"],
      ["profile", "Processing profile"],
      ["message", "Your message"],
    ]) {
      const label = node("label", labelText),
        input = node(key === "message" ? "textarea" : "input");
      input.required = true;
      if (key === "message") input.rows = 5;
      if (key === "profile")
        input.value = capabilities.configured_profiles?.[0] || "";
      if (key === "profile") managedProfileInput = input;
      fields[key] = input;
      label.append(input);
      archiveForm.append(label);
    }
    const save = node("button", "Save and learn");
    archiveForm.append(save);
    archiveForm.append(
      node(
        "p",
        "This retains your message in Evolve-managed history. No task-success outcome is inferred from saving.",
      ),
    );
    archiveForm.onsubmit = async (event) => {
      event.preventDefault();
      save.disabled = true;
      const id = crypto.randomUUID();
      const conversation = fields.conversation.value;
      const submission = {
        conversation_id: conversation,
        request_id: id,
        messages: [{ role: "user", content: fields.message.value }],
        processing_profile: fields.profile.value,
      };
      try {
        output.replaceChildren(
          showValue(
            await api("/history/trajectories", null, {
              method: "POST",
              body: submission,
            }),
          ),
        );
      } catch {
        output.replaceChildren(
          node("p", "Save failed. Check the profile and your connection."),
        );
      } finally {
        save.disabled = false;
      }
    };
    container.append(archiveForm);
  }
  function resolve(schema) {
    return schema?.$ref
      ? openapi.components.schemas[schema.$ref.split("/").pop()]
      : schema;
  }
  let generation = 0;
  function choose(name, values = {}, run = false) {
    if (!choices.includes(name)) return;
    select.value = name;
    renderForm(values);
    if (run) form.requestSubmit();
  }
  function actionButton(label, action) {
    const button = node("button", label);
    button.type = "button";
    button.className = "secondary";
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await action();
      } catch {
        output.append(
          node(
            "p",
            "Unable to load the current record. Refresh and try again.",
          ),
        );
      } finally {
        button.disabled = false;
      }
    });
    return button;
  }
  async function editMemory(id) {
    const evidence = await api("/actions/inspect_memory_evidence", null, {
      method: "POST",
      body: { entity_id: id },
    });
    choose("edit_memory_content", {
      entity_id: id,
      content:
        typeof evidence.content === "string"
          ? evidence.content
          : JSON.stringify(evidence.content),
      expected_revision: evidence.revision,
    });
  }
  async function editProfile(id) {
    const profile = await api("/actions/read_processing_profile", null, {
      method: "POST",
      body: { profile_id: id },
    });
    const processors = (profile.manifest?.processors || []).map(
      ({ id, plugin, config }) => {
        config = { ...config };
        if (!capabilities.operations.includes("write_retention_policy")) {
          delete config.model;
          delete config.guidelines_model;
          delete config.custom_llm_provider;
        }
        return { id, plugin, config };
      },
    );
    choose("write_processing_profile", {
      profile_id: id,
      expected_revision: profile.revision,
      definition: { processors },
    });
  }
  function renderResult(name, result) {
    if (name === "list_memories") {
      const cards = node("div");
      cards.className = "memory-cards";
      if (!result.items?.length)
        cards.append(
          node(
            "p",
            "No serving memories. Pending candidates can be inspected from their learning job.",
          ),
        );
      for (const memory of result.items || []) {
        const card = node("article");
        card.className = "memory-card";
        card.append(
          node("h3", memory.metadata?.title || title(memory.type || "Memory")),
          node(
            "p",
            typeof memory.content === "string"
              ? memory.content
              : memory.content_preview || "",
          ),
          node("small", memory.id),
        );
        const actions = node("div");
        actions.className = "workflow-shortcuts";
        if (choices.includes("inspect_memory_evidence"))
          actions.append(
            actionButton("Evidence", () =>
              choose("inspect_memory_evidence", { entity_id: memory.id }, true),
            ),
          );
        if (choices.includes("edit_memory_content"))
          actions.append(
            actionButton("Edit content", () => editMemory(memory.id)),
          );
        if (choices.includes("edit_memory_metadata"))
          actions.append(
            actionButton("Edit labels", () =>
              choose("edit_memory_metadata", {
                entity_id: memory.id,
                title: memory.metadata?.title || "",
                category: memory.metadata?.category || "",
              }),
            ),
          );
        if (choices.includes("delete_memory"))
          actions.append(
            actionButton("Delete", () =>
              choose("delete_memory", { entity_id: memory.id }),
            ),
          );
        card.append(actions);
        cards.append(card);
      }
      output.replaceChildren(cards);
      return;
    }
    if (name === "list_processing_profiles") {
      const cards = node("div");
      for (const profile of result.items || []) {
        const card = node("article");
        card.className = "memory-card";
        card.append(
          node("h3", profile.profile_id),
          node(
            "p",
            `${profile.ownership === "configured" ? "Configured profile" : "Personal profile"} · revision ${profile.revision}${profile.editable ? "" : " · read only"}`,
          ),
        );
        card.append(
          actionButton("Inspect profile", () =>
            choose(
              "read_processing_profile",
              { profile_id: profile.profile_id },
              true,
            ),
          ),
        );
        if (profile.editable && choices.includes("write_processing_profile"))
          card.append(
            actionButton("Edit profile", () => editProfile(profile.profile_id)),
          );
        if (managedProfileInput)
          card.append(
            actionButton("Use for learning", () => {
              managedProfileInput.value = profile.profile_id;
              managedProfileInput.scrollIntoView({ block: "center" });
              managedProfileInput.focus();
            }),
          );
        cards.append(card);
      }
      if (choices.includes("write_processing_profile"))
        cards.append(
          actionButton("Create personal profile", () =>
            choose("write_processing_profile", { expected_revision: 0 }),
          ),
        );
      output.replaceChildren(cards);
      return;
    }
    if (name === "list_conversations") {
      const cards = node("div");
      for (const conversation of result.items || []) {
        const card = node("article");
        card.className = "memory-card";
        card.append(
          node("h3", conversation.conversation_id),
          node("p", `${conversation.batches} saved batches`),
          actionButton("Read conversation", () =>
            choose(
              "read_conversation",
              { conversation_id: conversation.conversation_id },
              true,
            ),
          ),
        );
        if (choices.includes("delete_conversation"))
          card.append(
            actionButton("Delete conversation", () =>
              choose("delete_conversation", {
                conversation_id: conversation.conversation_id,
              }),
            ),
          );
        cards.append(card);
      }
      output.replaceChildren(cards);
      return;
    }
    output.replaceChildren(showValue(result));
    if (name === "inspect_memory_evidence") {
      if (choices.includes("verify_memory") && result.supports?.length)
        output.prepend(
          actionButton("Revalidate evidence", () =>
            choose("verify_memory", { entity_id: result.entity_id }, true),
          ),
        );
      if (choices.includes("delete_source_conversation")) {
        for (const support of result.supports || []) {
          if (support.reference?.source_id === "managed") continue;
          output.append(
            actionButton("Delete this external source conversation", () =>
              choose(
                "delete_source_conversation",
                {
                  reference: support.reference,
                  receipt_id: crypto.randomUUID(),
                },
                true,
              ),
            ),
          );
        }
      }
    }

    if (
      name === "inspect_memory_evidence" &&
      choices.includes("edit_memory_content")
    )
      output.prepend(
        actionButton("Edit this memory", () => editMemory(result.entity_id)),
      );
  }
  function renderForm(prefill = {}) {
    const current = ++generation;
    form.replaceChildren();
    output.replaceChildren();
    const name = select.value;
    const operation = openapi.paths[`/api/evolve/actions/${name}`]?.post;
    if (!operation) return;
    description.textContent = operation.description || "";
    const schema = resolve(
      operation.requestBody?.content?.["application/json"]?.schema,
    );
    const fields = [];
    for (const [key, original] of Object.entries(schema?.properties || {})) {
      const spec = resolve(original);
      const type =
        spec.type || spec.anyOf?.find((part) => part.type !== "null")?.type;
      const label = node("label", title(key));
      const input = node(
        type === "object" || type === "array" || key === "content"
          ? "textarea"
          : spec.enum
            ? "select"
            : "input",
      );
      input.name = key;
      input.required = schema.required?.includes(key) || false;
      if (spec.enum) {
        for (const value of spec.enum) {
          const option = node("option", String(value));
          option.value = value;
          input.append(option);
        }
      } else if (type === "boolean") input.type = "checkbox";
      else if (type === "integer" || type === "number") input.type = "number";
      else if (input.tagName === "INPUT") input.type = "text";
      if (type === "boolean") input.checked = spec.default === true;
      else if (samples[key] && type === "object")
        input.value = JSON.stringify(samples[key], null, 2);
      else if (spec.default != null)
        input.value =
          typeof spec.default === "object"
            ? JSON.stringify(spec.default)
            : spec.default;
      if (type === "array") input.placeholder = '["record-id"]';
      if (type === "object" && !samples[key]) input.placeholder = "{}";
      if (input.tagName === "TEXTAREA") input.rows = 6;
      if (Object.hasOwn(prefill, key)) {
        if (type === "boolean") input.checked = prefill[key];
        else
          input.value =
            typeof prefill[key] === "object"
              ? JSON.stringify(prefill[key], null, 2)
              : prefill[key];
      }
      label.append(input);
      form.append(label);
      fields.push({ key, input, type });
    }
    const submit = node("button", labels[name]);
    submit.type = "submit";
    form.append(submit);
    if (name === "edit_memory_content")
      form.append(
        node(
          "p",
          "Learned memories return to pending until evidence passes revalidation. Direct user-authored memories remain user assertions. The current revision protects against concurrent edits.",
        ),
      );
    if (name === "run_retention")
      form.append(
        node(
          "p",
          "Dry run previews the policy. Unchecking it allows physical changes within this application. Legal holds are honored.",
        ),
      );
    form.onsubmit = async (event) => {
      event.preventDefault();
      submit.disabled = true;
      output.replaceChildren(node("p", "Working…"));
      try {
        const body = {};
        for (const { key, input, type } of fields) {
          if (type === "boolean") body[key] = input.checked;
          else if (input.value !== "")
            body[key] =
              type === "object" || type === "array"
                ? JSON.parse(input.value)
                : type === "integer" || type === "number"
                  ? Number(input.value)
                  : input.value;
        }
        if (
          name === "delete_source_conversation" &&
          !window.confirm(
            "Delete this conversation from the external source? This removes source history and may withdraw derived memories.",
          )
        ) {
          output.replaceChildren();
          return;
        }
        const result = await api(`/actions/${name}`, null, {
          method: "POST",
          body,
        });
        if (current === generation) renderResult(name, result);
      } catch {
        output.replaceChildren(
          node(
            "p",
            "The request could not be completed. Check the fields, permissions and current revision.",
          ),
        );
      } finally {
        submit.disabled = false;
      }
    };
  }
  select.addEventListener("change", () => renderForm());
  renderForm();
  if (choices.includes("list_memories")) choose("list_memories", {}, true);
  container.hidden = !choices.length;
}
