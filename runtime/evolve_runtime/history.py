"""Simple managed-history transport; Evolve constructs its own evidence manifest."""

import hashlib
import json

from pydantic import BaseModel, ConfigDict, Field
from altk_evolve.learning.models import ConversationURL


class ManagedSave(BaseModel):
    model_config = ConfigDict(extra="forbid")
    conversation_id: str = Field(min_length=1, max_length=256)
    conversation_url: ConversationURL | None = None
    request_id: str = Field(min_length=1, max_length=256)
    messages: list[dict] = Field(min_length=1, max_length=1000)
    event_ids: list[str] | None = None
    context_messages: list[dict] = Field(default_factory=list, max_length=1000)
    context_event_ids: list[str] | None = None
    batch_id: str | None = Field(default=None, min_length=1, max_length=256)
    processing_profile: str | None = None
    profile_revision: int | None = Field(default=None, ge=1)
    outcome: dict | None = None
    tools: list[dict] | None = None

    def submission(self, default_profile):
        from altk_evolve.learning import LearningSubmission

        material = self.model_dump(
            exclude={"request_id", "processing_profile", "profile_revision", "conversation_url"}
        )
        revision = hashlib.sha256(
            json.dumps(
                material, sort_keys=True, separators=(",", ":"), ensure_ascii=False
            ).encode()
        ).hexdigest()
        event_ids = (
            self.event_ids
            if self.event_ids is not None
            else [
                f"{self.request_id}:event:{index}"
                for index in range(len(self.messages))
            ]
        )
        context_ids = (
            self.context_event_ids
            if self.context_event_ids is not None
            else [
                f"{self.request_id}:context:{index}"
                for index in range(len(self.context_messages))
            ]
        )
        if len(event_ids) != len(self.messages) or len(context_ids) != len(
            self.context_messages
        ):
            raise ValueError("Event IDs must match messages one-to-one")
        batch_id = self.batch_id or self.request_id
        return LearningSubmission.model_validate(
            {
                "submission_id": self.request_id,
                "trajectory": {
                    "messages": self.messages,
                    "context_messages": self.context_messages,
                    "tools": self.tools,
                    "outcome": self.outcome,
                    "batch": {
                        "source": "managed",
                        "conversation_id": self.conversation_id,
                        "batch_id": batch_id,
                        "revision": revision,
                    },
                },
                "processing_profile": {
                    "id": self.processing_profile or default_profile,
                    "revision": self.profile_revision,
                },
                "evidence": {
                    "source_id": "managed",
                    "conversation_url": self.conversation_url,
                    "conversation_id": self.conversation_id,
                    "event_ids": event_ids,
                    "context_event_ids": context_ids,
                    "source_revision": revision,
                    "content_digest": "0" * 64,
                    "source_ref": batch_id,
                },
            }
        )
