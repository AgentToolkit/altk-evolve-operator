import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { Ask } from "./Ask";
import type { Api } from "./api";
const caps = { operations: ["ask_evolve", "submit_memory_correction"] };
const response = {
  answer: {
    status: "inconclusive",
    summary: "Preference needs clarification",
    findings: [],
    memory_assessments: [],
    hypotheses: [],
    proposed_actions: [
      {
        kind: "submit_correction",
        target_ids: ["memory:m1"],
        clarification: "I prefer detailed updates.",
        reason: "The recorded preference differs.",
        evidence_ids: ["memory:m1"],
      },
    ],
    clarifying_question: null,
    limitations: ["No outcome inferred."],
  },
  evidence: [
    {
      id: "memory:m1",
      kind: "memory",
      data: {
        entity_id: "m1",
        revision: "r1",
        correction_supported: true,
        content: "Concise updates",
      },
    },
  ],
  model: "configured-model",
};
describe("Ask workflow integration", () => {
  it("submits reviewed correction using evidence entity identity and revision", async () => {
    const api = vi.fn(async (path) =>
      path.endsWith("ask_evolve")
        ? response
        : {
            job: { job_id: "job-1", status: "succeeded", result_refs: [] },
            message: "Accepted",
          },
    ) as Api;
    render(
      <Ask api={api} capabilities={caps} focus="m1" clearFocus={() => {}} />,
    );
    fireEvent.change(
      screen.getByLabelText("What would you like to understand?"),
      { target: { value: "Check my preference" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Ask Evolve" }));
    fireEvent.click(await screen.findByText("Review correction"));
    const button = await screen.findByRole("button", {
      name: "Submit clarification",
    });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith(
        "/actions/submit_memory_correction",
        {
          entity_id: "m1",
          expected_revision: "r1",
          clarification: "I prefer detailed updates.",
          request_id: expect.any(String),
        },
        expect.any(AbortSignal),
      ),
    );
    expect(await screen.findByText("Clarification learning job")).toBeVisible();
  });
  it("reuses the same request ID after an uncertain submission", async () => {
    const send = vi.fn(async (path: string) => {
      if (path.endsWith("ask_evolve")) return response;
      throw new Error("Network unavailable");
    });
    render(
      <Ask
        api={send as Api}
        capabilities={caps}
        focus="m1"
        clearFocus={() => {}}
      />,
    );
    fireEvent.change(
      screen.getByLabelText("What would you like to understand?"),
      { target: { value: "Check preference" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Ask Evolve" }));
    fireEvent.click(await screen.findByText("Review correction"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Submit clarification" }),
    );
    await screen.findByText(/Submission may have been accepted/);
    expect(screen.getByLabelText("Clarification to submit")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Inspect evidence" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to answer" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Retry same submission" }),
    );
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    const calls = vi.mocked(send).mock.calls as unknown as [
      string,
      { request_id: string },
    ][];
    expect(calls[1][1].request_id).toBeTruthy();
    expect(calls[2][1].request_id).toBe(calls[1][1].request_id);
  });
  it("discards pending investigation when focus changes", async () => {
    let resolve!: (value: unknown) => void;
    const promise = new Promise((r) => {
      resolve = r;
    });
    const api = vi.fn(() => promise) as Api;
    const view = render(
      <Ask api={api} capabilities={caps} focus="m1" clearFocus={() => {}} />,
    );
    fireEvent.change(
      screen.getByLabelText("What would you like to understand?"),
      { target: { value: "Check my preference" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Ask Evolve" }));
    view.rerender(
      <Ask api={api} capabilities={caps} focus="m2" clearFocus={() => {}} />,
    );
    await act(async () => resolve(response));
    expect(
      screen.queryByText("Preference needs clarification"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Submit clarification" }),
    ).not.toBeInTheDocument();
  });

  it("shows a direct answer with cited source links opening a focused reading view", async () => {
    const api = vi.fn(async () => ({
      ...response,
      answer: {
        ...response.answer,
        findings: [
          {
            claim: "The preference is supported by a source.",
            evidence_ids: ["memory:m1", "source:s1", "source:s2"],
          },
        ],
        proposed_actions: [
          ...response.answer.proposed_actions,
          {
            kind: "no_change",
            reason: "Keep the memory as is.",
            evidence_ids: [],
            target_ids: [],
            clarification: null,
          },
        ],
      },
      evidence: [
        ...response.evidence,
        {
          id: "source:s1",
          kind: "source",
          data: { quote: "Keep updates brief unless I ask for detail.", source_revision: "source-revision-proof" },
        },
        {
          id: "source:s2",
          kind: "source",
          data: { quote: "Keep updates brief unless I ask for detail." },
        },
        {
          id: "attribution:receipt",
          kind: "attribution",
          data: { event: "supplied_to_model", event_id: "machine-event", turn_id: "machine-turn", revisions: ["r1"] },
        },
        {
          id: "source:unrelated",
          kind: "source",
          data: { quote: "An unrelated source." },
        },
      ],
    })) as Api;
    render(
      <Ask
        api={api}
        capabilities={caps}
        focus="m1"
        focusLabel="Concise updates"
        clearFocus={() => {}}
      />,
    );
    expect(screen.getByTitle("Concise updates")).toHaveTextContent(
      "About this memory:",
    );
    expect(
      screen.queryByRole("button", { name: "Inspect evidence" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("Conversation ID (optional)"),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Add conversation context" }),
    );
    expect(screen.getByLabelText("Conversation ID (optional)")).toBeVisible();
    fireEvent.change(
      screen.getByLabelText("What would you like to understand?"),
      { target: { value: "Check my preference" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Ask Evolve" }));
    expect(
      await screen.findByText("Preference needs clarification"),
    ).toBeVisible();
    expect(screen.queryByText("Inconclusive")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Answer" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Keep the memory as is."),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("The preference is supported by a source."),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("An unrelated source.")).not.toBeInTheDocument();
    expect(screen.queryByText("No outcome inferred.")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Keep updates brief unless I ask for detail."),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Submit clarification" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Source 1" }));
    expect(
      screen.getByRole("region", { name: "Investigation evidence" }),
    ).toBeVisible();
    expect(document.getElementById("evidence-source%3As1")).toHaveFocus();
    expect(
      screen.getByText("Keep updates brief unless I ask for detail."),
    ).toBeVisible();
    expect(screen.queryByText("An unrelated source.")).not.toBeInTheDocument();
    expect(screen.queryByText("No outcome inferred.")).not.toBeInTheDocument();
    expect(
      document.getElementById("evidence-source%3As2"),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "All evidence" }));
    expect(screen.getByText("An unrelated source.")).toBeVisible();
    expect(screen.getByRole("heading", { name: "What could not be checked" })).toBeVisible();
    expect(screen.getByText("No outcome inferred.")).toBeVisible();
    expect(screen.queryByText("supplied_to_model")).not.toBeInTheDocument();
    expect(screen.queryByText("machine-event")).not.toBeInTheDocument();
    expect(screen.queryByText("source-revision-proof")).not.toBeInTheDocument();
    expect(
      screen.getByText("Preference needs clarification"),
    ).not.toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Full audit" }));
    expect(screen.getByText("configured-model")).toBeVisible();
    screen.getAllByText("No outcome inferred.").forEach(element => expect(element).toBeVisible());
    expect(screen.getByText("supplied_to_model")).toBeVisible();
    expect(screen.getByText("machine-event")).toBeVisible();
    expect(screen.getByText("source-revision-proof")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Back to answer" }));
    expect(screen.getByText("Preference needs clarification")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Review correction" }));
    expect(
      screen.getByRole("button", { name: "Submit clarification" }),
    ).toBeVisible();
    fireEvent.change(screen.getByLabelText("Clarification to submit"), {
      target: { value: "Keep this correction draft." },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Close correction review" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Inspect evidence" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to answer" }));
    fireEvent.click(screen.getByRole("button", { name: "Review correction" }));
    expect(screen.getByLabelText("Clarification to submit")).toHaveValue(
      "Keep this correction draft.",
    );
    expect(api).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Edit question" }));
    expect(
      screen.getByLabelText("What would you like to understand?"),
    ).toHaveValue("Check my preference");
    expect(
      screen.getByLabelText("What would you like to understand?"),
    ).toBeVisible();
  });
});
