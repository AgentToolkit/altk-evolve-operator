import { useState, type ReactNode } from "react";
import {
  Button,
  CodeSnippet,
  StructuredListWrapper,
  StructuredListBody,
  StructuredListRow,
  StructuredListCell,
} from "@carbon/react";
import { contentText, type Memory } from "./api";

type Support = {
  reference?: {
    source_id?: string;
    conversation_id?: string;
    source_revision?: string;
    source_ref?: string;
    event_ids?: string[];
  };
  state?: string;
  classification?: string;
  checked_at?: string;
};
type RecordEvidence = {
  verification?: string;
  revision?: string;
  supports?: Support[];
  consolidated_from?: unknown[];
};
const readable = (value?: string) =>
  value ? value.replaceAll("_", " ") : "Not reported";
function date(value?: string) {
  if (!value) return "Not reported";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? value
    : parsed.toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
}
function Fields({
  label,
  rows,
}: {
  label: string;
  rows: [string, ReactNode][];
}) {
  return (
    <StructuredListWrapper
      aria-label={label}
      isCondensed
      isFlush
      className="record-fields"
    >
      <StructuredListBody>
        {rows.map(([name, value]) => (
          <StructuredListRow key={name}>
            <StructuredListCell>
              <span className="record-label">{name}</span>
            </StructuredListCell>
            <StructuredListCell>{value}</StructuredListCell>
          </StructuredListRow>
        ))}
      </StructuredListBody>
    </StructuredListWrapper>
  );
}
function Identifier({ value, label }: { value?: string; label: string }) {
  return value ? (
    <span title={value}>
      <CodeSnippet
        type="inline"
        copyText={value}
        copyButtonDescription={`Copy ${label}`}
        aria-label={`Copy ${label}`}
      >
        {value.length > 36 ? `${value.slice(0, 16)}…${value.slice(-8)}` : value}
      </CodeSnippet>
    </span>
  ) : (
    <>Not reported</>
  );
}
export function MemoryRecord({
  memory,
  evidence,
  onBack,
}: {
  memory: Memory;
  evidence: unknown;
  onBack: () => void;
}) {
  const [raw, setRaw] = useState(false);
  const source = (evidence || {}) as RecordEvidence;
  const supports = source.supports || [];
  return (
    <div className="memory-record-view">
      <div className="record-toolbar">
        <Button
          kind="ghost"
          size="sm"
          onClick={raw ? () => setRaw(false) : onBack}
        >
          {raw ? "Back to record" : "Back to memory"}
        </Button>
        {!raw && (
          <Button kind="ghost" size="sm" onClick={() => setRaw(true)}>
            View JSON
          </Button>
        )}
      </div>
      {raw ? (
        <>
          <h2>Raw record</h2>
          <div
            className="record-json-scroll"
            role="region"
            aria-label="Memory record JSON"
            tabIndex={0}
          >
            <CodeSnippet
              type="multi"
              wrapText
              maxCollapsedNumberOfRows={100000}
              copyButtonDescription="Copy record JSON"
            >
              {JSON.stringify({ memory, evidence }, null, 2)}
            </CodeSnippet>
          </div>
        </>
      ) : (
        <>
          <p className="record-memory-text">
            {contentText(memory.content) ||
              memory.content_preview ||
              "Content not reported."}
          </p>
          <Fields
            label="Record details"
            rows={[
              ["Type", readable(memory.type)],
              ...(memory.metadata.category
                ? [
                    ["Topic", String(memory.metadata.category)] as [
                      string,
                      ReactNode,
                    ],
                  ]
                : []),
              ["Created", date(memory.created_at)],
            ]}
          />
          <section
            aria-label="Technical identifiers"
            className="record-identifiers"
          >
            <h3>Identifiers</h3>
            <Fields
              label="Technical identifiers"
              rows={[
                ["Memory", <Identifier label="memory ID" value={memory.id} />],
                [
                  "Revision",
                  <Identifier
                    label="memory revision"
                    value={source.revision}
                  />,
                ],
                ...supports.flatMap((support, i): [string, ReactNode][] => [
                  [
                    `Source ${i + 1} revision`,
                    <Identifier
                      label={`source ${i + 1} revision`}
                      value={support.reference?.source_revision}
                    />,
                  ],
                ]),
              ]}
            />
          </section>
        </>
      )}
    </div>
  );
}
