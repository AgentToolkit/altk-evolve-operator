"""Stateless, bounded investigation over server-authorized memory evidence.

There is deliberately no tool capable of writing, fetching arbitrary URLs, or
accepting browser-provided records. One model call uses Evolve's configured
provider and the same egress protection hook as evidence verification.
"""

import json

from fastapi import HTTPException

from .investigation_contract import (
    SYSTEM,
    canonicalize_assessment_references,
    validate_answer,
)
from .manual import content_revision, owned_record

MAX_RECORD_CHARS = 5000
MAX_EVIDENCE_CHARS = 40000


def collect_evidence(gateway, client, principal, body):
    from .management import EntityID, Inventory

    scope = gateway.learning.scope(principal)
    limitations = [
        "This is a bounded snapshot, not a complete search of memory or history.",
        "Source quotes are partial excerpts. Supplied-to-model receipts do not prove causal influence.",
    ]
    ids = body.entity_ids
    if not ids:
        page = gateway.run(client, principal, "list_memories", Inventory(limit=8))
        ids = [item["id"] for item in page["items"]]
        limitations.append(
            "No memories were selected; inspected the first eight serving memories."
        )
    records = []
    size = 0

    def add(record_id, kind, data):
        nonlocal size
        encoded = json.dumps(data, ensure_ascii=False, default=str)
        if len(encoded) > MAX_RECORD_CHARS:
            data = {"excerpt": encoded[:MAX_RECORD_CHARS], "truncated": True}
            limitations.append(f"Record {record_id} was truncated.")
        encoded = json.dumps(data, ensure_ascii=False)
        if size + len(encoded) > MAX_EVIDENCE_CHARS:
            limitations.append(
                "Evidence character budget reached; additional records omitted."
            )
            return
        size += len(encoded)
        records.append({"id": record_id, "kind": kind, "data": data})

    if body.conversation_id:
        if gateway.learning.history_mode == "external":
            from .external_history import read_conversation

            history = read_conversation(gateway.sources, scope, body.conversation_id)
        else:
            if gateway.learning.history is None:
                raise HTTPException(409, "Conversation history is unavailable")
            from .management import ConversationID

            history = gateway.run(
                client,
                principal,
                "read_conversation",
                ConversationID(conversation_id=body.conversation_id),
            )
        for index, snapshot in enumerate(history["items"][:4]):
            add(f"conversation:{index}", "interaction", snapshot)
        limitations.append(
            "Inspected at most four conversation batches from the selected conversation; partial history does not establish absence."
        )
    else:
        limitations.append(
            "No conversation output was inspected; misapplication and model causality cannot be established."
        )
    for entity_id in dict.fromkeys(ids):
        # Authorize even when a store returns a mismatched row; never trust IDs
        # supplied by the browser or inventory without checking ownership.
        entity = owned_record(client, scope, entity_id)
        correction_reason = None
        if "evolve:write" not in principal.permissions:
            correction_reason = "Your identity does not have memory write permission."
        elif "learning" not in entity.metadata:
            correction_reason = "Corrections for manually authored memories are unavailable through this workflow."
        elif (
            gateway.learning.history_mode != "managed"
            or gateway.learning.evidence is None
        ):
            correction_reason = (
                "Corrections require managed history and evidence verification."
            )
        elif entity.metadata.get("legal_hold"):
            correction_reason = "This memory is under legal hold."
        add(
            "memory:" + entity_id,
            "memory",
            {
                "entity_id": entity.id,
                "entity_type": entity.type,
                "content": entity.content,
                "revision": content_revision(entity),
                "correction_supported": correction_reason is None,
                "correction_unavailable_reason": correction_reason,
            },
        )
        if gateway.learning.evidence is not None:
            view = gateway.run(
                client,
                principal,
                "inspect_memory_evidence",
                EntityID(entity_id=entity_id),
            )
            for index, quote in enumerate(view.get("quotes", [])[:4]):
                add(f"source:{entity_id}:{index}", "source", quote)
    if gateway.attribution is not None:
        receipts = gateway.attribution.list(scope, limit=20)["items"]
        for index, receipt in enumerate(receipts):
            if set(receipt.get("entity_ids", [])) & set(ids):
                add(f"attribution:{index}", "attribution", receipt)
    return records, list(dict.fromkeys(limitations))


def investigate(gateway, client, principal, body):
    from altk_evolve.config.llm import llm_settings
    from altk_evolve.hooks.manager import dispatch_llm_pre_call
    from altk_evolve.telemetry import model_completion
    from altk_evolve.utils.utils import clean_llm_response

    records, limitations = collect_evidence(gateway, client, principal, body)
    model = llm_settings.guidelines_model
    try:
        # Redaction may change record text; validate IDs against the original
        # authorized set but return only the exact protected evidence sent out.
        messages = dispatch_llm_pre_call(
            [
                {
                    "role": "user",
                    "content": json.dumps(
                        {
                            "question": body.question,
                            "records": records,
                            "coverage_limitations": limitations,
                        },
                        ensure_ascii=False,
                    ),
                }
            ],
            purpose="memory_investigation",
            model=model,
        )
        protected = json.loads(messages[0]["content"])
        protected_records = protected["records"]
        if not isinstance(protected_records, list) or any(
            not isinstance(r, dict) or r.get("id") not in {v["id"] for v in records}
            for r in protected_records
        ):
            raise ValueError("Protection changed evidence structure")
        response = model_completion(
            model=model,
            custom_llm_provider=llm_settings.custom_llm_provider,
            messages=[{"role": "system", "content": SYSTEM}, *messages],
            timeout=60,
            num_retries=0,
            max_tokens=4000,
        )
        answer = json.loads(clean_llm_response(response.choices[0].message.content))
        canonicalize_assessment_references(answer, protected_records)
        validate_answer(
            answer, {"records": protected_records}, {r["id"] for r in protected_records}
        )
        answer["limitations"] = list(
            dict.fromkeys([*answer["limitations"], *limitations])
        )
    except Exception as exc:
        from .diagnostics import failure

        failure("memory_investigation", exc)
        # No fabricated baseline answer, raw provider error, or durable job.
        raise HTTPException(
            502,
            "Investigation unavailable or returned unsupported evidence; retry later",
        ) from None
    return {"answer": answer, "evidence": protected_records, "model": model}


def submit_correction(gateway, client, scope, body):
    """Archive clarification and accept a real learning job through the existing pipeline.

    The reviewed revision is a pre-submission check, not a lock on subsequent
    asynchronous reconciliation. Native verification/reconciliation owns results.
    """
    import hashlib

    from .history import ManagedSave

    if gateway.learning.history_mode != "managed" or gateway.learning.history is None:
        raise HTTPException(409, "Corrections require managed history")
    entity = owned_record(client, scope, body.entity_id)
    if content_revision(entity) != body.expected_revision:
        raise HTTPException(409, "Memory revision changed; inspect it again")
    if entity.metadata.get("legal_hold"):
        raise HTTPException(409, "Memory is under legal hold")
    if "learning" not in entity.metadata:
        raise HTTPException(
            409,
            "Corrections for manually authored memories are unavailable through this workflow",
        )
    gateway.learning.evidence._entity(scope, entity.id, client)
    if not body.clarification.strip():
        raise HTTPException(422, "Clarification must not be blank")
    request_key = hashlib.sha256(body.request_id.encode()).hexdigest()
    submission = ManagedSave(
        conversation_id="memory-correction-" + request_key,
        request_id="memory-correction-" + request_key,
        messages=[{"role": "user", "content": body.clarification}],
        context_messages=[
            {
                "role": "assistant",
                "content": json.dumps(
                    {
                        "record_type": "stored_memory_under_review",
                        "entity_id": entity.id,
                        "reviewed_revision": body.expected_revision,
                        "stored_content": entity.content,
                    },
                    ensure_ascii=False,
                ),
            }
        ],
    ).submission(gateway.learning.settings.allowed_profiles[0])
    result = gateway.learning.history.save(scope, submission, client=client)
    return {
        "job": gateway.learning.project(result),
        "message": "Clarification archived and accepted for learning. No memory change is confirmed yet; inspect the learning job and resulting memories. Native resolution may add, merge, update, delete or make no change.",
    }
