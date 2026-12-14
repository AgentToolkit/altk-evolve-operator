"""The protection preset must not silently omit semantic PII detection."""

import pytest
from evolve_runtime.protection import protection_config

pytestmark = pytest.mark.unit


def test_enabled_preset_includes_readi_and_identifier_and_secret_filters():
    plugins = protection_config(True).plugins
    assert [p.name for p in plugins] == [
        "runtime_readi",
        "runtime_pii",
        "runtime_secrets",
    ]
    assert plugins[0].config["readi_extractor"] == "spacy"
    assert plugins[0].config["readi_model"] == "en_core_web_trf"
    for plugin in plugins:
        assert set(plugin.hooks) == {"memory_pre_write", "llm_pre_call"}
        assert plugin.on_error == "fail"


def test_explicitly_disabled_protections_have_no_plugins():
    config = protection_config(False)
    assert not config.plugins


def test_readi_warms_model_before_readiness(monkeypatch):
    from unittest.mock import Mock

    from altk_evolve.hooks.plugins.readi import ReadiSemanticPIIPlugin
    from evolve_runtime.protection import RuntimeREADIPlugin

    detector = Mock(return_value=[])
    monkeypatch.setattr("importlib.util.find_spec", lambda name: object())
    monkeypatch.setattr(ReadiSemanticPIIPlugin, "startup_validate", lambda self: None)
    plugin = RuntimeREADIPlugin({})
    monkeypatch.setattr(plugin, "_detect", lambda: detector)
    plugin.startup_validate()
    detector.assert_called_once_with("Model initialization.")
