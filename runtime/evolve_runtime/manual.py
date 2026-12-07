"""Explicitly user-authored memory edits, separate from learned evidence claims."""

import hashlib
import json

from altk_evolve.schema.core import content_revision as content_revision
from fastapi import HTTPException


def owned_record(client, scope, entity_id):
    records = client.backend.scan_entities(
        scope.namespace_id, filters={"id": entity_id}, limit=1
    )
    if (
        not records
        or records[0].metadata.get("agent_id") != scope.application_id
        or scope.subject_id
        not in {records[0].metadata.get("user_id"), records[0].metadata.get("owner_id")}
    ):
        raise HTTPException(404, "Memory unavailable")
    return records[0]


def revision(entity):
    return hashlib.sha256(
        json.dumps(
            entity.model_dump(mode="json"),
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
        ).encode()
    ).hexdigest()


def inspect_manual(entity):
    return {
        "entity_id": entity.id,
        "content": entity.content,
        "entity_type": entity.type,
        "revision": revision(entity),
        "verification": "user_asserted"
        if entity.metadata.get("runtime_origin") == "user_asserted"
        else "unverified_legacy",
        "supports": [],
        "quotes": [],
        "consolidated_from": [],
    }


def edit_manual(client, scope, entity, content, expected_revision):
    from altk_evolve.backend.base import ConcurrentEntityUpdate
    from altk_evolve.hooks.manager import dispatch_memory_pre_write
    from altk_evolve.schema.conflict_resolution import EntityUpdate
    from altk_evolve.schema.core import Entity

    if revision(entity) != expected_revision:
        raise HTTPException(409, "Memory revision changed")
    metadata = {**entity.metadata, "runtime_origin": "user_asserted"}
    protected = dispatch_memory_pre_write(
        client.backend,
        scope.namespace_id,
        [Entity(type=entity.type, content=content, metadata=metadata)],
    )
    if len(protected) != 1:
        raise HTTPException(422, "Protected edit must produce one memory")
    update = EntityUpdate(
        id=entity.id,
        type=entity.type,
        content=protected[0].content,
        event="UPDATE",
        metadata={**protected[0].metadata, "runtime_origin": "user_asserted"},
    )
    prepared = client.backend._prepare_checked_writes(
        scope.namespace_id,
        [update],
        {entity.id: entity},
        int(entity.created_at.timestamp()),
    )
    client.backend._prepare_storage(prepared)
    prepared._authorize(client.backend, scope.namespace_id)
    try:
        client.backend.commit_prepared(scope.namespace_id, [prepared])
    except ConcurrentEntityUpdate:
        raise HTTPException(409, "Memory revision changed") from None
    return inspect_manual(owned_record(client, scope, entity.id))


def delete_owned_memory(client, scope, entity_id, evidence=None):
    """Share one receipt-aware deletion transaction across personal transports."""
    with client.backend.transaction(scope.namespace_id):
        entity = owned_record(client, scope, entity_id)
        if entity.metadata.get("legal_hold"):
            raise HTTPException(409, "Memory is under legal hold")
        if "learning" in entity.metadata:
            if evidence is None:
                raise HTTPException(409, "Learning lifecycle is disabled")
            evidence._entity(scope, entity.id, client)
        client.delete_entity_by_id(scope.namespace_id, entity.id)
        if "learning" in entity.metadata:
            from altk_evolve.learning.verification import record_result_state

            record_result_state(
                client.backend.conn,
                scope,
                entity.id,
                {**entity.metadata["learning"], "verification": "deleted"},
            )
    return {"deleted": True, "entity_id": entity_id}
