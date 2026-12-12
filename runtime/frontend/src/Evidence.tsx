import { useEffect, useMemo, useRef, useState } from "react";
import MessageItemShell from "@carbon/ai-chat-components/es/react/message-item-shell.js";
import MessageByline from "@carbon/ai-chat-components/es/react/message-byline.js";
import { CodeSnippet, Link } from "@carbon/react";
import type { Api } from "./api";
import { conversationLink, sourceGroups, transcriptRows, type Evidence, type Batch } from "./sourceTranscript";

export function EvidenceView({ value, api }: { value: unknown; api?: Api }) {
  const evidence = value as Evidence;
  const transcript = useRef<HTMLDivElement>(null);
  const groups = useMemo(() => sourceGroups(evidence), [evidence]);
  const [history, setHistory] = useState<{ value: unknown; batches: Batch[] }>();
  useEffect(() => {
    if (!api) return;
    const controller = new AbortController();
    const ids = [...new Set(groups.flatMap(g => g.reference ? [g.reference.conversation_id] : []))];
    (async () => {
      const batches: Batch[] = [];
      for (const conversation_id of ids) {
        if (controller.signal.aborted) return;
        try {
          const result = await api<{ items: Batch[] }>("/actions/read_conversation", { conversation_id }, controller.signal);
          batches.push(...(result.items || []));
        } catch { /* Retain the stored excerpts when history is inaccessible. */ }
      }
      if (!controller.signal.aborted) setHistory({ value, batches });
    })();
    return () => controller.abort();
  }, [api, groups, value]);
  const batches = history && history.value === value ? history.batches : [];
  useEffect(() => {
    const region = transcript.current;
    const source = region?.querySelector<HTMLElement>('[data-memory-source="true"]');
    if (region && source) {
      // Start at the evidence, not at a potentially long preceding reply.
      region.scrollTop += source.getBoundingClientRect().top - region.getBoundingClientRect().top - (region.querySelector(".source-conversation-reference")?.getBoundingClientRect().height || 0) - 12;
    }
  }, [value, history]);
  return (
    <section className="memory-evidence" aria-label="Source excerpts">
      <div className="source-heading">
        <h3>Source</h3>
        <span className="muted">{evidence.verification?.replaceAll("_", " ") || "Verification not reported"}</span>
      </div>
      {groups.length ? <>
        <div ref={transcript} className="source-transcript" tabIndex={0} role="region" aria-label="Conversation excerpts">
          {groups.map((group, i) => <section key={i} className="source-conversation" aria-label={`Source ${i + 1}`}>
            {group.reference && <div className="source-conversation-reference">
              <span className="source-caption">Conversation</span>
              {conversationLink(group.reference.conversation_url) ? <Link href={conversationLink(group.reference.conversation_url)} target="_blank" rel="noopener noreferrer" title={`Open original conversation ${group.reference.conversation_id} (new tab)`}>
                View conversation
              </Link> : <span title={group.reference.conversation_id}>
                <CodeSnippet type="inline" copyText={group.reference.conversation_id} copyButtonDescription="Copy conversation ID" aria-label="Copy conversation ID">
                  {group.reference.conversation_id.length > 36 ? `${group.reference.conversation_id.slice(0, 16)}…${group.reference.conversation_id.slice(-8)}` : group.reference.conversation_id}
                </CodeSnippet>
              </span>}
            </div>}
            {transcriptRows(group, batches).map((row, j) => <div key={`${row.event_id}-${j}`} data-memory-source={row.evidence}>
              {row.gap && <p className="source-gap">Other messages omitted</p>}
              <MessageItemShell className="source-chat-turn" rowType={row.role === "user" ? "request" : "response"} hideAvatar>
                <MessageByline slot="byline" label={row.role === "user" ? "User" : row.role === "assistant" ? "Assistant" : row.role === "tool" ? "Tool" : "Source excerpt"} />
                <div className={`source-bubble${row.role === "user" ? " source-bubble-user" : ""}${row.evidence ? " source-bubble-evidence" : ""}`}>
                  {row.evidence && <span className="source-evidence-label">Memory source</span>}
                  <p className="source-message">{row.quote}</p>
                </div>
              </MessageItemShell>
            </div>)}
          </section>)}
        </div>
      </> : <p>No source excerpt available.</p>}
    </section>
  );
}
