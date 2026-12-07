"""Source callbacks preserve the exclusive client chosen by the caller."""

from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from evolve_runtime.sources import IngestionService

pytestmark = pytest.mark.unit


def test_source_deletion_and_correction_callbacks_never_share_request_clients():
    source = SimpleNamespace(config=SimpleNamespace(source_id="source"))
    store = Mock()
    evidence = Mock()
    service = IngestionService(source, store, Mock(), evidence)
    connection = object()
    evidence.confirm_deletion.side_effect = lambda *args, **kwargs: kwargs["on_delete"](
        connection
    )
    operation = {
        "scope_json": {
            "tenant_id": "tenant",
            "namespace_id": "namespace",
            "subject_id": "alice",
            "application_id": "app",
        },
        "roots": [
            {"id": "one", "sessionId": "conversation"},
            {"id": "two", "sessionId": "conversation"},
        ],
        "operation_id": "delete-1",
    }
    first, second = object(), object()
    service.confirmer(first)(operation)
    assert all(
        call.kwargs["client"] is first
        for call in evidence.confirm_deletion.call_args_list
    )
    assert store.write_deletion.call_count == 2
    assert store.write_deletion.call_args.args[0] is connection
    evidence.confirm_deletion.reset_mock()
    service.confirmer(second)(operation)
    assert all(
        call.kwargs["client"] is second
        for call in evidence.confirm_deletion.call_args_list
    )
    callback = object()
    scope = object()
    service.correction_handler(first)(
        scope, "source", "conversation", "one", ["old-digest"], callback
    )
    evidence.confirm_correction.assert_called_once_with(
        scope,
        "source",
        "conversation",
        "one",
        invalidated_digests=["old-digest"],
        client=first,
        on_change=callback,
    )


def test_source_health_excludes_cursor_and_credentials():
    source = SimpleNamespace(
        config=SimpleNamespace(source_id="source", secret_key="do-not-expose")
    )
    store = Mock()
    store.state.return_value = {
        "cursor": {"credential": "do-not-expose"},
        "error_code": "source_unavailable",
        "checked_at": None,
        "next_at": None,
    }
    health = IngestionService(source, store, Mock(), Mock()).health()
    assert health["error_code"] == "source_unavailable"
    assert "cursor" not in health and "do-not-expose" not in str(health)
