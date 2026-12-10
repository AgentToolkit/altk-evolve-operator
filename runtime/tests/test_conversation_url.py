"""Conversation links survive managed submission without altering evidence revisions."""
import pytest
from pydantic import ValidationError
from evolve_runtime.history import ManagedSave

pytestmark = pytest.mark.unit


def test_managed_link_round_trip_and_legacy_revision():
    args = dict(conversation_id="c", request_id="r", messages=[{"role": "user", "content": "Remember this"}])
    legacy = ManagedSave(**args).submission("profile")
    linked = ManagedSave(**args, conversation_url="https://agent.example/conversations/c").submission("profile")
    assert legacy.trajectory.batch.revision == linked.trajectory.batch.revision
    assert "conversation_url" not in legacy.evidence.model_dump()
    assert linked.evidence.model_dump()["conversation_url"] == "https://agent.example/conversations/c"
    assert "conversation_url" in ManagedSave.model_json_schema()["properties"]


@pytest.mark.parametrize("url", ["javascript:alert(1)", "https://user:secret@agent.example/c", "//agent.example/c"])
def test_managed_link_rejected_at_transport_boundary(url):
    with pytest.raises(ValidationError):
        ManagedSave(conversation_id="c", request_id="r", messages=[{"role": "user", "content": "Hi"}], conversation_url=url)
