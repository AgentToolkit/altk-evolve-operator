"""Read authorized conversation evidence from deployment-configured sources.

This does not create a second archive. Source credentials, project and identity
bindings stay on the server, and a conversation ID never grants access by itself.
"""

import json

from fastapi import HTTPException
from altk_evolve.learning.evidence import SourceSnapshot, snapshot_digest
from altk_evolve.learning.models import LearningForbidden
from altk_evolve.learning.sources.langfuse import root_events, SourceUnavailable


def read_conversation(services, scope, conversation_id):
    snapshots = []
    for service in services:
        source = service.source
        bindings = [b for b in source.config.bindings if b.scope == scope]
        if not bindings:
            continue
        for binding in bindings:
            params = {
                "limit": 100,
                "fields": "basic,io,time",
                "isRootObservation": "true",
                "filter": json.dumps(
                    [
                        {
                            "column": "sessionId",
                            "operator": "=",
                            "type": "string",
                            "value": conversation_id,
                        },
                        {
                            "column": "userId",
                            "operator": "=",
                            "type": "string",
                            "value": binding.source_user_id,
                        },
                    ]
                ),
            }
            roots, cursors = {}, set()
            try:
                for _ in range(10):
                    result = source._get(params)
                    for observation in result["data"]:
                        if observation.get("sessionId") != conversation_id:
                            raise SourceUnavailable("source_identity_mismatch")
                        # Other application roots in a shared project are not evidence.
                        try:
                            matches = source.binding(observation).scope == scope
                        except LearningForbidden:
                            matches = False
                        if not matches:
                            continue
                        identity = observation["id"]
                        prior = roots.get(identity)
                        if prior is None or str(observation.get("updatedAt", "")) > str(
                            prior.get("updatedAt", "")
                        ):
                            roots[identity] = observation
                    cursor = result.get("meta", {}).get("cursor")
                    if not cursor:
                        break
                    if cursor in cursors:
                        raise SourceUnavailable("source_cursor_repeated")
                    cursors.add(cursor)
                    params["cursor"] = cursor
                else:
                    raise SourceUnavailable("conversation_exceeds_read_limit")
                for observation in sorted(
                    roots.values(),
                    key=lambda row: (row.get("startTime", ""), row["id"]),
                ):
                    events = root_events(observation)
                    if not events:
                        continue
                    outcome = source.outcome(observation)
                    snapshots.append(
                        SourceSnapshot(
                            status="available",
                            source_id=source.config.source_id,
                            conversation_id=conversation_id,
                            revision=snapshot_digest(events, outcome),
                            events=events,
                            outcome=outcome,
                        ).model_dump(mode="json")
                    )
            except (SourceUnavailable, ValueError, KeyError, TypeError):
                raise HTTPException(
                    503, "Conversation source is temporarily unavailable"
                ) from None
    if not snapshots:
        raise HTTPException(404, "Conversation not found")
    return {"items": snapshots}
