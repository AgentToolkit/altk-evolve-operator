export type Quote = { event_id: string; quote: string };
type Reference = { conversation_url?: string; source_id: string; conversation_id: string; source_revision: string; event_ids: string[] };
export type Evidence = { verification?: string; quotes?: Quote[]; supports?: { reference: Reference }[] };
export type Batch = { status: string; source_id: string; conversation_id: string; revision: string; events: { id: string; message: { role: string; content: unknown } }[] };
export type SourceGroup = { reference?: Reference; quotes: Quote[] };
export function sourceGroups(evidence: Evidence): SourceGroup[] {
  const groups: SourceGroup[] = [];
  for (const support of evidence.supports || []) {
    const ref = support.reference;
    if (!ref) continue;
    if (groups.some(g => g.reference?.source_id === ref.source_id && g.reference?.conversation_id === ref.conversation_id && g.reference?.source_revision === ref.source_revision)) continue;
    groups.push({ reference: ref, quotes: [] });
  }
  const unknown: SourceGroup = { quotes: [] };
  for (const quote of evidence.quotes || []) {
    // A bare event ID may collide between sources. Do not invent attribution.
    const matches = groups.filter(g => (evidence.supports || []).some(s => s.reference?.source_id === g.reference?.source_id && s.reference?.conversation_id === g.reference?.conversation_id && s.reference?.source_revision === g.reference?.source_revision && s.reference.event_ids.includes(quote.event_id)));
    const group = matches.length === 1 ? matches[0] : unknown;
    if (!group.quotes.some(q => q.event_id === quote.event_id && q.quote === quote.quote)) group.quotes.push(quote);
  }
  return [...groups, unknown].filter(g => g.quotes.length);
}
export function transcriptRows(group: SourceGroup, batches: Batch[]) {
  const ref = group.reference;
  const batch = batches.find(b => b.status === "available" && b.source_id === ref?.source_id && b.conversation_id === ref?.conversation_id && b.revision === ref?.source_revision);
  const rows = group.quotes.map(quote => {
    const position = batch?.events.findIndex(e => e.id === quote.event_id && typeof e.message.content === "string" && e.message.content.includes(quote.quote)) ?? -1;
    return { ...quote, position, role: position >= 0 ? batch!.events[position].message.role : undefined };
  });
  // Never borrow context from another revision or attach speakers to unverified text.
  if (!batch || rows.some(r => r.position < 0)) {
    return rows.map(row => ({ ...row, gap: false, evidence: true }));
  }
  const selected = new Map<number, (typeof rows)[number] & { evidence: boolean }>();
  for (const row of rows) {
    selected.set(row.position, { ...row, quote: batch.events[row.position].message.content as string, evidence: true });
    // One neighboring human-facing turn in each direction is enough context.
    // Tool/system messages remain omitted, with visible gaps in the transcript.
    for (const direction of [-1, 1]) {
      for (let i = row.position + direction; i >= 0 && i < batch.events.length; i += direction) {
        const event = batch.events[i];
        if (!['user', 'assistant'].includes(event.message.role) || typeof event.message.content !== 'string' || !event.message.content.trim()) continue;
        if (!selected.has(i)) selected.set(i, { event_id: event.id, quote: event.message.content, position: i, role: event.message.role, evidence: false });
        break;
      }
    }
  }
  const ordered = [...selected.values()].sort((a, b) => a.position - b.position);
  return ordered.map((row, i) => ({ ...row, gap: i > 0 && row.position > ordered[i - 1].position + 1 }));
}

export function conversationLink(value?: string): string | undefined {
  if (!value || /[\s\\\u0000-\u001f\u007f]/.test(value)) return undefined;
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}
