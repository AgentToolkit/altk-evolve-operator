"""Typed operations shared by MCP and REST; no caller-controlled identity selectors.

Native stores/processors remain authoritative. This module only establishes trusted
scope, authorizes operations and projects transport-safe responses.
"""

import json
from dataclasses import dataclass
from functools import partial
from typing import Annotated, Literal

import anyio
from fastapi import Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from .manual import content_revision


def cleanup_warning_summaries(warnings):
    summaries = []
    for warning in warnings or []:
        text = str(warning)
        if "carry no metadata.last_accessed" in text:
            message = "Some memories have no recorded last-use time."
        elif text.startswith("scan hit the fetch limit"):
            message = "Only part of the memory store was checked. These results are incomplete."
        elif text.startswith("Execution cancelled"):
            message = "The run was stopped. Changes already made were not undone."
        else:
            message = "A cleanup check reported a warning. Ask your application maintainer to inspect the run."
        if message not in summaries:
            summaries.append(message)
    return summaries


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Empty(Input):
    pass


class Inventory(Input):
    limit: int = Field(default=50, ge=1, le=200)
    cursor: str | None = None
    entity_types: list[Literal["fact", "guideline", "trajectory"]] | None = None


class AskEvolve(Input):
    question: str = Field(min_length=1, max_length=4000, pattern=r"\S")
    conversation_id: str | None = Field(default=None, min_length=1, max_length=256)
    entity_ids: list[Annotated[str, Field(min_length=1, max_length=256)]] = Field(
        default_factory=list, max_length=8
    )


class Correction(Input):
    request_id: str = Field(min_length=1, max_length=256)
    entity_id: str = Field(min_length=1, max_length=256)
    expected_revision: str = Field(min_length=1, max_length=128)
    clarification: str = Field(min_length=1, max_length=8000)


class EntityID(Input):
    entity_id: str = Field(min_length=1, max_length=256)


class MetadataEdit(EntityID):
    title: str | None = Field(default=None, max_length=500)
    category: str | None = Field(default=None, max_length=100)


class Guidelines(Input):
    include_scores: bool = False
    min_similarity: float | None = Field(default=None, ge=-1, le=1, allow_inf_nan=False)
    query: str = Field(min_length=1, max_length=10000)
    limit: int = Field(default=10, ge=1, le=100)


class Attribution(Input):
    entity_ids: list[str] = Field(min_length=1, max_length=200)
    entity_revisions: dict[str, Annotated[str, Field(min_length=1, max_length=128)]]
    event: Literal["supplied_to_model"] = "supplied_to_model"
    event_id: str = Field(min_length=1, max_length=256)
    conversation_id: str = Field(min_length=1, max_length=256)
    turn_id: str = Field(min_length=1, max_length=256)


class ProfileID(Input):
    profile_id: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_.-]+$")
    revision: int | None = Field(default=None, ge=1)


class ProfilePut(Input):
    profile_id: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_.-]+$")
    definition: dict
    expected_revision: int = Field(ge=0)


class PolicyID(Input):
    policy_id: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.:-]+$")


class PolicyPut(PolicyID):
    description: str | None = Field(default=None, max_length=2000)
    name: str = Field(min_length=1, max_length=200)
    policy: dict
    enabled: bool = True


class RetentionRun(PolicyID):
    dry_run: bool = True


class SchedulePut(Input):
    schedule_id: str = Field(min_length=1, max_length=128)
    policy_id: str = Field(min_length=1, max_length=128)
    spec: dict
    dry_run: bool = True
    expected_revision: int = Field(default=0, ge=0)


class ScheduleAction(Input):
    schedule_id: str = Field(min_length=1, max_length=128)
    expected_revision: int = Field(ge=1)
    action: Literal["start", "stop", "delete"]


class RetentionJob(Input):
    job_id: str = Field(min_length=1, max_length=128)


class LegalHold(EntityID):
    enabled: bool


class MemoryEdit(EntityID):
    content: str = Field(min_length=1, max_length=100000)
    expected_revision: str = Field(min_length=1, max_length=128)


class SupportAdd(EntityID):
    reference: dict


class Consolidate(Input):
    target_id: str = Field(min_length=1, max_length=256)
    source_ids: list[str] = Field(min_length=1, max_length=32)


class SourceDelete(Input):
    reference: dict
    receipt_id: str = Field(min_length=1, max_length=256)


class ConversationID(Input):
    conversation_id: str = Field(min_length=1, max_length=256)


@dataclass(frozen=True)
class Operation:
    name: str
    body: type[Input]
    permission: str
    description: str


OPERATIONS = [
    Operation(
        "ask_evolve",
        AskEvolve,
        "evolve:read",
        "Investigate your scoped memory evidence using the configured model without writing.",
    ),
    Operation(
        "list_memories",
        Inventory,
        "evolve:read",
        "List your serving memories without recording use.",
    ),
    Operation("read_memory", EntityID, "evolve:read", "Read one owned serving memory."),
    Operation(
        "edit_memory_metadata",
        MetadataEdit,
        "evolve:write",
        "Edit an owned memory's title and category.",
    ),
    Operation("delete_memory", EntityID, "evolve:write", "Delete one owned memory."),
    Operation(
        "retrieve_guidelines",
        Guidelines,
        "evolve:read",
        "Retrieve scoped guidelines for a task-specific query. Optional include_scores returns cosine similarity, not confidence; min_similarity rejects weaker matches. limit is a maximum. Retrieval does not assert model use.",
    ),
    Operation(
        "record_memory_attribution",
        Attribution,
        "evolve:write",
        "Explicitly record memories supplied to the model; this does not assert successful use.",
    ),
    Operation(
        "list_processing_profiles",
        Empty,
        "evolve:read",
        "List configured and personal processing profiles.",
    ),
    Operation(
        "read_processing_profile",
        ProfileID,
        "evolve:read",
        "Read a configured or personal processing profile.",
    ),
    Operation(
        "write_processing_profile",
        ProfilePut,
        "evolve:write",
        "Create or revise a personal processing profile with required fact learning; configured profiles are managed by deployment configuration.",
    ),
    Operation(
        "protection_status",
        Empty,
        "evolve:read",
        "Inspect active memory-write and model-egress protection configuration.",
    ),
    Operation(
        "list_retention_policies",
        Empty,
        "evolve:admin",
        "List namespace retention policy definitions.",
    ),
    Operation(
        "write_retention_policy",
        PolicyPut,
        "evolve:admin",
        "Write a native retention policy; execution remains application-scoped.",
    ),
    Operation(
        "read_retention_policy", PolicyID, "evolve:admin", "Read a retention policy."
    ),
    Operation(
        "run_retention",
        RetentionRun,
        "evolve:admin",
        "Preview or execute application-scoped retention.",
    ),
    Operation(
        "list_retention_schedules",
        Empty,
        "evolve:admin",
        "List application-scoped schedules.",
    ),
    Operation(
        "write_retention_schedule",
        SchedulePut,
        "evolve:admin",
        "Create or replace an application-scoped revisioned schedule.",
    ),
    Operation(
        "change_retention_schedule",
        ScheduleAction,
        "evolve:admin",
        "Start, stop or delete a schedule at its observed revision.",
    ),
    Operation(
        "list_retention_jobs",
        Empty,
        "evolve:admin",
        "List retention jobs for this application.",
    ),
    Operation(
        "read_retention_job", RetentionJob, "evolve:admin", "Inspect a retention job."
    ),
    Operation(
        "cancel_retention_job",
        RetentionJob,
        "evolve:admin",
        "Request retention cancellation.",
    ),
    Operation(
        "retention_audit",
        Empty,
        "evolve:admin",
        "Read content-free application retention audit records.",
    ),
    Operation(
        "set_legal_hold",
        LegalHold,
        "evolve:admin",
        "Set a legal hold within this application without reading private content.",
    ),
]


class ManagementGateway:
    def __init__(self, learning, attribution=None, sources=None):
        self.learning = learning
        self.attribution = attribution
        self.sources = sources or []
        operations = list(OPERATIONS)
        if self.sources:
            operations.append(
                Operation(
                    "source_health",
                    Empty,
                    "evolve:admin",
                    "Inspect source ingestion operational health without credentials or cursors.",
                )
            )
        if self.sources:
            operations.append(
                Operation(
                    "delete_source_conversation",
                    SourceDelete,
                    "evolve:admin",
                    "Delete an external source trace only after independently verifying every trace root belongs to your mapped scope. This deletes source history, not just a memory.",
                )
            )
            operations.append(
                Operation(
                    "read_source_deletion",
                    SourceDelete,
                    "evolve:admin",
                    "Read your durable external-source deletion operation receipt.",
                )
            )
        if attribution is None:
            operations = [
                op for op in operations if op.name != "record_memory_attribution"
            ]
        else:
            operations.append(
                Operation(
                    "list_memory_attribution",
                    Empty,
                    "evolve:read",
                    "Read your content-free supplied-to-model attribution receipts.",
                )
            )
        if learning.evidence is not None:
            operations += [
                Operation(
                    "inspect_memory_evidence",
                    EntityID,
                    "evolve:read",
                    "Inspect owned candidates and authorized supporting evidence.",
                ),
                Operation(
                    "verify_memory",
                    EntityID,
                    "evolve:write",
                    "Reassess supporting evidence before publication.",
                ),
                Operation(
                    "edit_memory_content",
                    MemoryEdit,
                    "evolve:write",
                    "Edit with revision protection; serving resumes only after revalidation.",
                ),
                Operation(
                    "add_memory_support",
                    SupportAdd,
                    "evolve:write",
                    "Independently verify an additional source against the entire memory.",
                ),
                Operation(
                    "consolidate_memory_support",
                    Consolidate,
                    "evolve:write",
                    "Preserve and revalidate source lineage against a target memory.",
                ),
            ]
        if learning.history_mode == "external" and self.sources:
            operations.append(
                Operation(
                    "read_conversation",
                    ConversationID,
                    "evolve:read",
                    "Read your conversation from the configured external history source without archiving it in Evolve.",
                )
            )
        if learning.history_mode == "managed" and learning.history is not None:
            operations += [
                Operation(
                    "list_conversations",
                    Empty,
                    "evolve:read",
                    "List your Evolve-managed conversations.",
                ),
                Operation(
                    "read_conversation",
                    ConversationID,
                    "evolve:read",
                    "Read your archived conversation batches.",
                ),
                Operation(
                    "delete_conversation",
                    ConversationID,
                    "evolve:write",
                    "Delete owned history and revalidate derived memories.",
                ),
            ]
        if (
            learning.history_mode == "managed"
            and learning.history is not None
            and learning.evidence is not None
            and learning.supported
        ):
            operations.append(
                Operation(
                    "submit_memory_correction",
                    Correction,
                    "evolve:write",
                    "Archive clarification as evidence and submit an ordinary learning job; native verification and conflict resolution determine actual changes.",
                )
            )
        from .admin import OPERATIONS as admin_operations

        operations += admin_operations
        self.operations = {operation.name: operation for operation in operations}

    def available(self, principal):
        return [
            op.name
            for op in self.operations.values()
            if op.permission in principal.permissions
        ]

    def profile_key(self, scope, name):
        if name in self.learning.settings.allowed_profiles:
            return name
        return "personal-" + scope.key + "-" + name

    async def invoke(self, principal, name, body):
        operation = self.operations.get(name)
        if operation is None:
            raise HTTPException(404, "Operation unavailable")
        if operation.permission not in principal.permissions:
            raise HTTPException(403, "Access denied")
        try:
            body = operation.body.model_validate(body)
            async with self.learning.pool.borrow() as client:
                return await anyio.to_thread.run_sync(
                    partial(self.run, client, principal, name, body),
                    abandon_on_cancel=False,
                )
        except HTTPException:
            raise
        except Exception as exc:
            from altk_evolve.learning import (
                LearningConflict,
                LearningForbidden,
                LearningNotFound,
            )
            from altk_evolve.processing import (
                ProcessingError,
                ProfileConflict,
                ProfileNotFound,
            )
            from altk_evolve.retention.service import RetentionError

            from altk_evolve.preferences import PreferenceConflict, MemoryDisabled

            if isinstance(exc, PreferenceConflict):
                raise HTTPException(409, "Preference revision conflict") from None
            if isinstance(exc, MemoryDisabled):
                raise HTTPException(409, "Memory is disabled") from None
            if isinstance(exc, LearningNotFound):
                raise HTTPException(404, "Memory or source unavailable") from None
            if isinstance(exc, LearningForbidden):
                raise HTTPException(403, "Access denied") from None
            if isinstance(exc, (ProfileConflict, LearningConflict)):
                raise HTTPException(409, "Operation revision conflict") from None
            if isinstance(exc, ProfileNotFound):
                raise HTTPException(404, "Profile not found") from None
            if isinstance(exc, RetentionError):
                raise HTTPException(exc.status, "Retention request rejected") from None
            if self.sources:
                from altk_evolve.learning.sources import SourceUnavailable

                if isinstance(exc, SourceUnavailable):
                    raise HTTPException(
                        503,
                        "Source operation unconfirmed; inspect its receipt before retry",
                    ) from None
            if isinstance(exc, (ValueError, ProcessingError)):
                raise HTTPException(422, "Invalid request") from None
            raise

    def run(self, client, principal, name, body):
        scope = self.learning.scope(principal)
        ns, app = scope.namespace_id, scope.application_id
        args = body.model_dump(exclude_none=True)
        from .admin import OPERATIONS as admin_operations, run as run_admin, preferences

        if name in {op.name for op in admin_operations}:
            return run_admin(client, scope, name, body)
        if name in {
            "retrieve_guidelines",
            "ask_evolve",
            "edit_memory_metadata",
            "add_memory_support",
            "consolidate_memory_support",
            "submit_memory_correction",
            "edit_memory_content",
        }:
            preferences(client).require_enabled(scope)
        if name == "ask_evolve":
            from .investigator import investigate

            return investigate(self, client, principal, body)
        if name == "submit_memory_correction":
            from .investigator import submit_correction

            return submit_correction(self, client, scope, body)
        if name in {"delete_source_conversation", "read_source_deletion"}:
            from altk_evolve.learning import EvidenceReference

            reference = EvidenceReference.model_validate(body.reference)
            source = next(
                (
                    service
                    for service in self.sources
                    if service.source.config.source_id == reference.source_id
                ),
                None,
            )
            if source is None:
                raise HTTPException(404, "Source unavailable")
            if name == "read_source_deletion":
                result = source.store.deletion_operation(
                    reference.source_id, scope, body.receipt_id
                )
                if result is None:
                    raise HTTPException(404, "Deletion operation not found")
                return {
                    key: result[key]
                    for key in ("receipt_id", "status", "created_at", "updated_at")
                    if key in result
                }
            result = source.source.delete_reference(
                scope, reference, body.receipt_id, confirmer=source.confirmer(client)
            )
            if result.get("status") == "confirmed":
                self.learning.evidence.revalidate_source(
                    scope, reference.source_id, reference.conversation_id, client=client
                )
            return result
        if name == "source_health":
            return {"items": [source.health() for source in self.sources]}
        if name == "list_memory_attribution":
            return self.attribution.list(scope)
        if name == "record_memory_attribution":
            from .host import PersonalMemoryClient

            if set(body.entity_revisions) != set(body.entity_ids):
                raise HTTPException(
                    422, "Exact retrieved revisions are required for every entity"
                )
            entities = []
            for entity_id in dict.fromkeys(body.entity_ids):
                matches = PersonalMemoryClient(client).scan_entities(
                    ns, filters={"id": entity_id}, limit=1
                )
                if (
                    not matches
                    or matches[0].metadata.get("agent_id") != app
                    or scope.subject_id
                    not in {
                        matches[0].metadata.get("user_id"),
                        matches[0].metadata.get("owner_id"),
                    }
                ):
                    raise HTTPException(404, "Memory unavailable")
                if content_revision(matches[0]) != body.entity_revisions[entity_id]:
                    raise HTTPException(
                        409, "Memory content revision changed since retrieval"
                    )
                entities.append(matches[0])
            receipt = self.attribution.record(scope, body, entities)
            client.record_access(ns, [e.id for e in entities])
            return receipt
        evidence_methods = {
            "inspect_memory_evidence": "inspect",
            "verify_memory": "verify",
            "edit_memory_content": "edit",
            "add_memory_support": "add_support",
            "consolidate_memory_support": "consolidate",
        }
        if name == "delete_memory":
            from .manual import delete_owned_memory

            return delete_owned_memory(
                client, scope, body.entity_id, self.learning.evidence
            )
        if name in {"inspect_memory_evidence", "edit_memory_content"}:
            from .manual import edit_manual, inspect_manual, owned_record

            entity = owned_record(client, scope, body.entity_id)
            if name == "edit_memory_content" and entity.metadata.get("legal_hold"):
                raise HTTPException(409, "Memory is under legal hold")
            if "learning" not in entity.metadata:
                if name == "inspect_memory_evidence":
                    return inspect_manual(entity)
                return edit_manual(
                    client, scope, entity, body.content, body.expected_revision
                )
        if name in evidence_methods:
            result = getattr(self.learning.evidence, evidence_methods[name])(
                scope, **args, client=client
            )
            return result.model_dump(mode="json")
        if name == "read_conversation" and self.learning.history_mode == "external":
            from .external_history import read_conversation

            return read_conversation(self.sources, scope, body.conversation_id)
        if name in {"list_conversations", "read_conversation", "delete_conversation"}:
            method = {
                "list_conversations": "list",
                "read_conversation": "get",
                "delete_conversation": "delete",
            }[name]
            if method == "delete":
                args["client"] = client
            result = getattr(self.learning.history, method)(scope, **args)
            if isinstance(result, list):
                return {
                    "items": [
                        v.model_dump(mode="json") if hasattr(v, "model_dump") else v
                        for v in result
                    ]
                }
            return result
        if name in {
            "list_memories",
            "read_memory",
            "edit_memory_metadata",
            "delete_memory",
            "record_memory_attribution",
        }:
            from altk_evolve.frontend.api.memory import _project
            from altk_evolve.frontend.mcp import mcp_server
            from altk_evolve.frontend.services.context import use_client

            from .host import PersonalMemoryClient

            handler = {
                "list_memories": "list_entities",
                "read_memory": "get_entity",
                "edit_memory_metadata": "patch_entity_metadata",
                "delete_memory": "delete_entity",
                "record_memory_attribution": "record_access",
            }[name]
            if name == "list_memories":
                args.update(include_content=True, record_access=False)
            if name == "read_memory":
                args["record_access"] = False
            if name == "edit_memory_metadata":
                args = {
                    "entity_id": body.entity_id,
                    "metadata_patch": json.dumps(
                        {
                            key: value
                            for key, value in args.items()
                            if key != "entity_id"
                        }
                    ),
                }
            if name == "record_memory_attribution":
                args.pop("event")
            with use_client(PersonalMemoryClient(client)):
                result = json.loads(
                    getattr(mcp_server, handler)(
                        namespace_id=ns, user_id=scope.subject_id, agent_id=app, **args
                    )
                )
            if "error" in result:
                raise HTTPException(404, "Memory unavailable")
            if name == "list_memories":
                result["items"] = [
                    _project(item, admin=False) for item in result["items"]
                ]
            elif name in {"read_memory", "edit_memory_metadata"}:
                result = _project(result, admin=False)
            if name == "record_memory_attribution":
                result["event"] = "supplied_to_model"
            return result
        if name == "retrieve_guidelines":
            search = (
                client.search_entities_scored
                if body.include_scores or body.min_similarity is not None
                else client.search_entities
            )
            scored = body.include_scores or body.min_similarity is not None
            matches = search(
                ns,
                query=body.query,
                filters={
                    "type": "guideline",
                    "metadata.user_id": scope.subject_id,
                    "metadata.agent_id": app,
                },
                limit=body.limit,
                **({"min_similarity": body.min_similarity} if scored else {}),
            )
            entities = [m.entity for m in matches] if scored else matches
            # Defense in depth against backends that ignore a filter.
            entities = [
                e
                for e in entities
                if e.metadata.get("user_id") == scope.subject_id
                and e.metadata.get("agent_id") == app
            ]
            return {
                "text": "\n".join(e.content for e in entities),
                "entity_ids": [e.id for e in entities],
                "entity_revisions": {e.id: content_revision(e) for e in entities},
                "attribution": "retrieved",
                **(
                    {
                        "similarity_metric": "cosine",
                        "entity_scores": {
                            m.entity.id: m.similarity
                            for m in matches
                            if m.entity.id in {e.id for e in entities}
                        },
                    }
                    if scored
                    else {}
                ),
            }
        if name == "list_processing_profiles":
            prefix = "personal-" + scope.key + "-"
            rows = client.backend.conn.execute(
                "SELECT id, MAX(revision) FROM processing_profiles WHERE starts_with(id,%s) OR id=ANY(%s) GROUP BY id ORDER BY id LIMIT 200",
                (prefix, self.learning.settings.allowed_profiles),
            ).fetchall()
            return {
                "items": [
                    {
                        "profile_id": name[len(prefix) :]
                        if name.startswith(prefix)
                        else name,
                        "revision": revision,
                        "ownership": "personal"
                        if name.startswith(prefix)
                        else "configured",
                        "editable": name.startswith(prefix),
                    }
                    for name, revision in rows
                ]
            }
        if name in {"read_processing_profile", "write_processing_profile"}:
            key = self.profile_key(scope, body.profile_id)
            if name == "read_processing_profile":
                result = client.processing.get(key, body.revision)
            else:
                if body.profile_id in self.learning.settings.allowed_profiles:
                    raise HTTPException(
                        403,
                        "This learning profile is managed by deployment configuration",
                    )
                from altk_evolve.processing import ProfileDefinition

                definition = ProfileDefinition.model_validate(body.definition)
                if not any(p.plugin == "evolve.facts" for p in definition.processors):
                    raise HTTPException(
                        422, "Fact learning is required; guidelines are optional"
                    )
                if "evolve:admin" not in principal.permissions:
                    for processor in definition.model_dump()["processors"]:
                        if processor.get("plugin") not in {
                            "evolve.facts",
                            "evolve.guidelines",
                        } or set(processor.get("config", {})) & {
                            "model",
                            "guidelines_model",
                            "custom_llm_provider",
                        }:
                            raise HTTPException(
                                403,
                                "Model routing and custom processors require administrator permission",
                            )
                result = client.processing.put(
                    key, definition, expected_revision=body.expected_revision
                )
            return {
                **result,
                "profile_id": body.profile_id,
                "ownership": "configured"
                if body.profile_id in self.learning.settings.allowed_profiles
                else "personal",
                "editable": body.profile_id
                not in self.learning.settings.allowed_profiles,
            }
        if name == "protection_status":
            return {
                "plugins": [
                    {
                        "name": p.name,
                        "display_name": "Personal information"
                        if p.name == "runtime_readi"
                        else "Personal identifiers"
                        if p.name == "runtime_pii"
                        else "Secrets"
                        if p.name == "runtime_secrets"
                        else p.name,
                        "hooks": p.hooks,
                        "on_error": p.on_error,
                    }
                    for p in client.config.hooks.plugins
                ],
                "changes": "deployment_configuration",
            }
        if name == "set_legal_hold":
            matches = client.scan_entities(
                ns, filters={"id": body.entity_id, "metadata.agent_id": app}, limit=1
            )
            if not matches or matches[0].metadata.get("agent_id") != app:
                raise HTTPException(404, "Memory unavailable")
            client.patch_entity_metadata(
                ns, body.entity_id, {"legal_hold": body.enabled}
            )
            return {"entity_id": body.entity_id, "legal_hold": body.enabled}
        if name == "write_retention_policy":
            from altk_evolve.retention.policy import RetentionRule

            if set(body.policy) - {"rules"}:
                raise HTTPException(422, "Unknown retention policy fields")
            rules = body.policy.get("rules", [])
            if not isinstance(rules, list):
                raise HTTPException(422, "Retention rules must be a list")
            for rule in rules:
                if (
                    not isinstance(rule, dict)
                    or set(rule) - RetentionRule.model_fields.keys()
                ):
                    raise HTTPException(422, "Unknown retention rule fields")
        retention = client.retention(ns, agent_id=app)
        methods = {
            "list_retention_policies": "list_policies",
            "write_retention_policy": "put_policy",
            "read_retention_policy": "get_policy",
            "run_retention": "run",
            "list_retention_schedules": "list_schedules",
            "write_retention_schedule": "put_schedule",
            "list_retention_jobs": "list_jobs",
            "read_retention_job": "get_job",
            "cancel_retention_job": "cancel_job",
            "retention_audit": "list_audit",
        }
        if name == "list_retention_policies":
            args["include_disabled"] = True
        if name == "write_retention_schedule":
            args = {
                "schedule_id": body.schedule_id,
                "definition": {
                    "policy_id": body.policy_id,
                    "spec": body.spec,
                    "dry_run": body.dry_run,
                    "agent_id": app,
                },
                "expected_revision": body.expected_revision,
                "initiated_by": scope.subject_id,
            }
        if name == "run_retention":
            args["initiated_by"] = scope.subject_id
        if name == "change_retention_schedule":
            method = body.action + "_schedule"
            args.pop("action")
            if body.action != "delete":
                args["initiated_by"] = scope.subject_id
        else:
            method = methods[name]
        result = getattr(retention, method)(**args)
        if name == "run_retention":
            from altk_evolve.retention.reports import audit_payload

            report = audit_payload(result)
            report["warnings"] = cleanup_warning_summaries(result.get("warnings", []))
            return report
        return result


def install_management_routes(app, gateway, authenticate):
    dependency = Depends(authenticate)
    for operation in gateway.operations.values():

        def endpoint_for(op):
            async def endpoint(body, principal=dependency):
                return await gateway.invoke(principal, op.name, body)

            endpoint.__annotations__["body"] = op.body
            endpoint.__name__ = op.name
            return endpoint

        app.add_api_route(
            "/api/evolve/actions/" + operation.name,
            endpoint_for(operation),
            methods=["POST"],
            description=operation.description,
            tags=["Scoped operations"],
        )


def install_management_tools(server, gateway):
    import inspect

    from fastmcp.exceptions import ToolError
    from fastmcp.server.dependencies import get_http_request

    for operation in gateway.operations.values():

        def tool_for(op):
            async def tool(**arguments):
                try:
                    return await gateway.invoke(
                        get_http_request().state.evolve_principal, op.name, arguments
                    )
                except HTTPException as exc:
                    raise ToolError(exc.detail) from None

            annotations = {
                name: Annotated[field.annotation, *field.metadata]
                if field.metadata
                else field.annotation
                for name, field in op.body.model_fields.items()
            }
            parameters = []
            for name, field in op.body.model_fields.items():
                parameters.append(
                    inspect.Parameter(
                        name,
                        inspect.Parameter.KEYWORD_ONLY,
                        annotation=annotations[name],
                        default=inspect.Parameter.empty
                        if field.is_required()
                        else field.default,
                    )
                )
            tool.__annotations__ = annotations
            tool.__annotations__["return"] = dict
            tool.__signature__ = inspect.Signature(parameters, return_annotation=dict)
            tool.__name__ = op.name
            tool.__doc__ = op.description
            return tool

        server.tool()(tool_for(operation))
