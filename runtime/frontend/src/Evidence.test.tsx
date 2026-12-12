import { render, screen, cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { EvidenceView } from "./Evidence";
afterEach(cleanup);
const evidence = (url?: string) => ({ verification: "verified", supports: [{ reference: { source_id: "managed", conversation_id: "chat-42", source_revision: "1", event_ids: ["u"], conversation_url: url } }], quotes: [{ event_id: "u", quote: "Keep it concise" }] });
it("links a source conversation without adding the redundant caption", () => {
  render(<EvidenceView value={evidence("https://agent.example/chat-42")} />);
  const link = screen.getByRole("link", { name: "View conversation" });
  expect(link).toHaveAttribute("href", "https://agent.example/chat-42");
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  expect(screen.queryByText("Conversation excerpts")).not.toBeInTheDocument();
});
it("keeps unlinked and unsafe source references copyable", () => {
  const { rerender } = render(<EvidenceView value={evidence()} />);
  expect(screen.getByRole("button", { name: "Copy conversation ID" })).toBeVisible();
  rerender(<EvidenceView value={evidence("javascript:alert(1)")} />);
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Copy conversation ID" })).toBeVisible();
});
