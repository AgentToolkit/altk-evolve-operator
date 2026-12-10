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
  // Only claim chronological order when every excerpt resolves to this revision.
  const ordered = rows.every(r => r.position >= 0);
  if (ordered) rows.sort((a, b) => a.position - b.position);
  return rows.map((row, i) => ({ ...row, gap: ordered && i > 0 && row.position > rows[i - 1].position + 1 }));
}

export function conversationLink(value?: string): string | undefined {
  if (!value || /[\s\\\u0000-\u001f\u007f]/.test(value)) return undefined;
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}
