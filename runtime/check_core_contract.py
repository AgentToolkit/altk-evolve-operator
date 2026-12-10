"""Fail the image build before downloading models if the core pin is incomplete."""
import inspect

from altk_evolve.db.namespace_store import PostgresNamespaceStore
from altk_evolve.frontend.client.evolve_client import EvolveClient
from altk_evolve.preferences import MemoryPreferences
from altk_evolve.retention.scheduler import RetentionScheduler

assert PostgresNamespaceStore and MemoryPreferences
assert hasattr(EvolveClient, "search_entities_scored"), "Core lacks scored retrieval"
assert "on_poll" in inspect.signature(RetentionScheduler.run).parameters, "Core lacks supervised scheduler polling"
print("Required core namespace, preferences, retrieval and scheduler contracts present.")
