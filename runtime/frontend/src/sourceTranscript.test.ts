import { describe, expect, it } from "vitest";
import { sourceGroups, transcriptRows, type Batch } from "./sourceTranscript";
const reference = { source_id: "managed", conversation_id: "c", source_revision: "v1", event_ids: ["a", "b"] };
const group = { reference, quotes: [{ event_id: "b", quote: "Agreed" }, { event_id: "a", quote: "My preference" }] };
const batch: Batch = { status: "available", source_id: "managed", conversation_id: "c", revision: "v1", events: [
  { id: "a", message: { role: "user", content: "My preference" } },
  { id: "middle", message: { role: "tool", content: "Internal result" } },
  { id: "b", message: { role: "assistant", content: "Agreed" } },
] };
describe("source transcript provenance", () => {
  it("uses matching history order and speaker, marking omitted messages", () => {
    const rows = transcriptRows(group, [batch]);
    expect(rows.map(r => r.role)).toEqual(["user", "assistant"]);
    expect(rows.map(r => r.gap)).toEqual([false, true]);
  });
  it("does not label excerpts using a different revision or changed text", () => {
    expect(transcriptRows(group, [{ ...batch, revision: "v2" }]).every(r => r.role === undefined)).toBe(true);
    expect(transcriptRows({ ...group, quotes: [{ event_id: "a", quote: "Unrelated" }] }, [batch])[0].role).toBeUndefined();
  });
  it("keeps repeated statements from distinct events and separates sources", () => {
    const evidence = { quotes: [{ event_id: "a", quote: "Yes" }, { event_id: "b", quote: "Yes" }, { event_id: "z", quote: "Other" }], supports: [{ reference }, { reference: { ...reference, conversation_id: "d", event_ids: ["z"] } }] };
    const groups = sourceGroups(evidence);
    expect(groups.map(g => g.quotes.length)).toEqual([2, 1]);
  });
  it("leaves colliding event IDs unattributed", () => {
    const groups = sourceGroups({ quotes: [{ event_id: "a", quote: "Yes" }], supports: [{ reference }, { reference: { ...reference, conversation_id: "other" } }] });
    expect(groups).toEqual([{ quotes: [{ event_id: "a", quote: "Yes" }] }]);
  });
});

import { conversationLink } from "./sourceTranscript";
describe("conversation navigation", () => {
  it("accepts agent links, including local development, without guessing a URL", () => {
    expect(conversationLink("https://agent.example/chats/c?q=1#turn")).toBe("https://agent.example/chats/c?q=1#turn");
    expect(conversationLink("http://localhost:3000/chat/c")).toBe("http://localhost:3000/chat/c");
    expect(conversationLink()).toBeUndefined();
  });
  it("rejects active schemes, relative URLs and embedded credentials", () => {
    for (const value of ["javascript:alert(1)", "data:text/html,x", "//host/chat", "https://user:secret@host/chat", "https://host/\nchat", "https://host/\\chat"]) expect(conversationLink(value)).toBeUndefined();
  });
});
