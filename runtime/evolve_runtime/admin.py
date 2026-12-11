"""Administrative projections. Tenant and application always come from the host."""

from collections import Counter
from datetime import datetime, timezone
from typing import Literal

from fastapi import HTTPException
from pydantic import Field, model_validator

from .management import Input, Inventory, Operation, PolicyID, RetentionJob


class AdminInventory(Inventory):
    owner: str | None = Field(default=None, min_length=1, max_length=256)
    state: str | None = Field(
        default=None, pattern="^(verified|pending|unsupported|flagged)$"
    )


class UserLookup(Input):
    query: str | None = Field(default=None, min_length=1, max_length=256)
    limit: int = Field(default=50, ge=1, le=200)
    cursor: str | None = None


class UserDiagnostics(Input):
    user_id: str = Field(min_length=1, max_length=256, pattern=r"\S")
    conversation_id: str | None = Field(default=None, min_length=1, max_length=256)
    limit: int = Field(default=20, ge=1, le=100)


class LearningStatus(Input):
    hours: Literal[24, 168] = 168
    bucket_start: datetime | None = None
    state: (
        Literal[
            "queued",
            "running",
            "retry_wait",
            "succeeded",
            "failed",
            "cancelled",
            "expired",
        ]
        | None
    ) = None
    error_code: (
        Literal[
            "memory_disabled",
            "transient_failure",
            "processing_failed",
            "attempts_exhausted",
            "input_expired",
            "unclassified",
        ]
        | None
    ) = None
    limit: int = Field(default=20, ge=1, le=100)
    offset: int = Field(default=0, ge=0)

    @model_validator(mode="after")
    def validate_selection(self):
        if (
            sum(
                value is not None
                for value in (self.bucket_start, self.state, self.error_code)
            )
            > 1
        ):
            raise ValueError("Choose one bucket, state, or error code")
        if self.bucket_start is not None:
            if self.bucket_start.tzinfo is None:
                raise ValueError("bucket_start must include a timezone")
        return self


class PreferencePut(Input):
    enabled: bool
    expected_revision: int = Field(ge=0)


class Recovery(RetentionJob):
    worker_stopped: bool


class CollectionAction(PolicyID):
    limit: int = Field(default=1000, ge=1, le=1000)


OPERATIONS = [
    Operation(
        "admin_learning_status",
        LearningStatus,
        "evolve:admin",
        "Read application learning request outcomes and current queue counts, without content.",
    ),
    Operation(
        "admin_list_users",
        UserLookup,
        "evolve:admin",
        "Find observed application users by ID or exact conversation ID, including users without memories.",
    ),
    Operation(
        "admin_read_user_diagnostics",
        UserDiagnostics,
        "evolve:admin",
        "Read scoped memory preferences and safe learning diagnostics for an application user.",
    ),
    Operation(
        "admin_list_memories",
        AdminInventory,
        "evolve:admin",
        "List application memory metadata across owners; content and evidence are redacted.",
    ),
    Operation(
        "read_memory_preferences",
        Input,
        "evolve:read",
        "Read effective application and personal memory preferences.",
    ),
    Operation(
        "write_memory_preferences",
        PreferencePut,
        "evolve:write",
        "Set your memory preference without deleting stored memories.",
    ),
    Operation(
        "write_instance_memory_preferences",
        PreferencePut,
        "evolve:admin",
        "Enable or disable memory for this application, across users.",
    ),
    Operation(
        "list_retention_candidates",
        Input,
        "evolve:admin",
        "Review application retention candidates.",
    ),
    Operation(
        "mark_retention",
        CollectionAction,
        "evolve:admin",
        "Mark eligible memories for review without deleting them.",
    ),
    Operation(
        "sweep_retention",
        CollectionAction,
        "evolve:admin",
        "Revalidate and delete eligible marked memories.",
    ),
    Operation(
        "delete_retention_policy",
        PolicyID,
        "evolve:admin",
        "Delete an unused retention policy.",
    ),
    Operation(
        "recover_retention_job",
        Recovery,
        "evolve:admin",
        "Acknowledge interruption only after the operator confirms its worker stopped.",
    ),
]


def preferences(client):
    from altk_evolve.preferences import MemoryPreferences

    return MemoryPreferences(client.backend.conn)


def run(client, scope, name, body):
    if name == "admin_learning_status":
        from .learning_status import read_status

        return read_status(client, scope, body)
    if name in {"admin_list_users", "admin_read_user_diagnostics"}:
        from .user_diagnostics import list_users, read_user

        return (list_users if name == "admin_list_users" else read_user)(
            client, scope, body
        )
    ns, app, subject = scope.namespace_id, scope.application_id, scope.subject_id
    if name == "read_memory_preferences":
        return preferences(client).get(ns, app, subject)
    if name in {"write_memory_preferences", "write_instance_memory_preferences"}:
        return preferences(client).put(
            ns,
            app,
            subject,
            enabled=body.enabled,
            expected_revision=body.expected_revision,
            actor=subject,
            instance=name == "write_instance_memory_preferences",
        )
    if name == "admin_list_memories":
        # Filter before pagination. Never return titles, source excerpts, arbitrary
        # metadata or content, even if the stored record calls them public.
        from altk_evolve.frontend.mcp.mcp_server import _decode_cursor, _encode_cursor

        rows = client.scan_entities(
            ns, filters={"metadata.agent_id": app}, limit=100000
        )
        matches = []
        for entity in rows:
            m = entity.metadata or {}
            if m.get("agent_id") != app or entity.type == "trajectory":
                continue
            owner = m.get("user_id") or m.get("owner_id")
            state = (
                "flagged"
                if m.get("retention_flagged_at")
                else m.get("learning", {}).get("verification", "verified")
            )
            if body.owner and body.owner != owner:
                continue
            if body.state and body.state != state:
                continue
            if body.entity_types and entity.type not in body.entity_types:
                continue
            matches.append(
                dict(
                    id=entity.id,
                    type=entity.type,
                    owner=owner,
                    state=state,
                    created_at=entity.created_at.isoformat(),
                    last_accessed=m.get("last_accessed"),
                )
            )
        matches.sort(key=lambda r: (r["created_at"], r["id"]), reverse=True)
        offset = _decode_cursor(body.cursor)
        end = offset + body.limit
        return dict(
            items=matches[offset:end],
            total=len(matches),
            next_cursor=_encode_cursor(end) if end < len(matches) else None,
            truncated=len(rows) == 100000,
            summary={
                "by_type": dict(Counter(row["type"] for row in matches)),
                "by_state": dict(Counter(row["state"] for row in matches)),
                "created_by_day": dict(
                    sorted(
                        Counter(
                            datetime.fromisoformat(row["created_at"])
                            .astimezone(timezone.utc)
                            .date()
                            .isoformat()
                            for row in matches
                        ).items()
                    )
                ),
            },
        )
    service = client.retention(ns, agent_id=app)
    if name == "list_retention_candidates":
        return service.list_candidates()
    if name in {"mark_retention", "sweep_retention"}:
        return getattr(service, "mark" if name == "mark_retention" else "sweep")(
            body.policy_id, limit=body.limit, initiated_by=subject
        )
    if name == "delete_retention_policy":
        return service.delete_policy(body.policy_id)
    if name == "recover_retention_job":
        return service.recover_job(body.job_id, worker_stopped=body.worker_stopped)
    raise HTTPException(404, "Operation unavailable")
