"""Conversation IDs cannot cross an external source's trusted identity bindings."""

import json
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException
from altk_evolve.learning.models import LearningScope, LearningForbidden
from evolve_runtime.external_history import read_conversation

pytestmark = pytest.mark.unit


def setup():
    scope = LearningScope(
        tenant_id="org", namespace_id="memory", subject_id="alice", application_id="app"
    )
    source = Mock()
    source.config = SimpleNamespace(
        source_id="history",
        bindings=[SimpleNamespace(scope=scope, source_user_id="alice")],
    )
    source.binding.side_effect = lambda row: (
        SimpleNamespace(scope=scope)
        if row["userId"] == "alice"
        else (_ for _ in ()).throw(LearningForbidden("foreign"))
    )
    source.outcome.return_value = None
    return scope, source, [SimpleNamespace(source=source)]


def root(user="alice", text="Original evidence", updated="1"):
    return {
        "id": "root",
        "sessionId": "conversation",
        "userId": user,
        "updatedAt": updated,
        "output": {"messages": [{"id": "message", "role": "user", "content": text}]},
    }


def test_reads_source_with_trusted_user_filter_and_latest_revision():
    scope, source, services = setup()
    source._get.side_effect = [
        {"data": [root(), root("bob")], "meta": {"cursor": "next"}},
        {"data": [root(text="Corrected evidence", updated="2")], "meta": {}},
    ]
    result = read_conversation(services, scope, "conversation")
    assert len(result["items"]) == 1
    assert result["items"][0]["events"][0]["message"]["content"] == "Corrected evidence"
    filters = json.loads(source._get.call_args_list[0].args[0]["filter"])
    assert {
        "column": "userId",
        "operator": "=",
        "type": "string",
        "value": "alice",
    } in filters


def test_foreign_scope_never_contacts_source():
    scope, source, services = setup()
    other = LearningScope(
        tenant_id="other",
        namespace_id="memory",
        subject_id="alice",
        application_id="app",
    )
    with pytest.raises(HTTPException) as failure:
        read_conversation(services, other, "conversation")
    assert failure.value.status_code == 404
    source._get.assert_not_called()


def test_wrong_conversation_and_repeated_cursor_fail_closed():
    scope, source, services = setup()
    wrong = root()
    wrong["sessionId"] = "foreign"
    source._get.return_value = {"data": [wrong], "meta": {}}
    with pytest.raises(HTTPException) as failure:
        read_conversation(services, scope, "conversation")
    assert failure.value.status_code == 503
    source._get.return_value = {"data": [], "meta": {"cursor": "same"}}
    with pytest.raises(HTTPException) as failure:
        read_conversation(services, scope, "conversation")
    assert failure.value.status_code == 503
