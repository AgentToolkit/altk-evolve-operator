"""Explicit offline-capable READI and structured redaction; disabled unless requested."""

import json
from functools import lru_cache

from altk_evolve.config.hooks import HookPluginSpec, HooksConfig
from altk_evolve.hooks.plugins.readi import ReadiSemanticPIIPlugin


@lru_cache(maxsize=4)
def _shared_detector(config_json):
    return ReadiSemanticPIIPlugin(json.loads(config_json))._detect()


class RuntimeREADIPlugin(ReadiSemanticPIIPlugin):
    """Load packaged weights before readiness, not during the first write."""

    def startup_validate(self):
        from importlib.util import find_spec

        if find_spec("en_core_web_trf") is None:
            raise RuntimeError("The runtime image must package the READI spaCy model")
        # Connection-pool clients reinitialize the process-global hook manager.
        # Share identical detector configuration instead of reloading weights.
        self._detector = _shared_detector(json.dumps(self.config, sort_keys=True))
        super().startup_validate()
        self._detect()("Model initialization.")


def protection_config(enabled: bool, *, semantic_redaction: bool = True) -> HooksConfig:
    if not enabled:
        return HooksConfig(auto_discover=False)
    common = {
        "hooks": ["memory_pre_write", "llm_pre_call"],
        "mode": "sequential",
        "on_error": "fail",
    }
    config = HooksConfig(
        auto_discover=False,
        plugins=[
            HookPluginSpec(
                name="runtime_readi",
                kind="evolve_runtime.protection.RuntimeREADIPlugin",
                priority=5,
                config={
                    "readi_extractor": "spacy",
                    "readi_model": "en_core_web_trf",
                    "readi_device": "cpu",
                    "redaction_text": "[REDACTED]",
                },
                **common,
            ),
            HookPluginSpec(
                name="runtime_pii",
                kind="altk_evolve.hooks.plugins.pii.PIIFilterMemoryPlugin",
                priority=10,
                config={
                    "detect_email": True,
                    "detect_ssn": True,
                    "detect_phone": True,
                    "default_mask_strategy": "redact",
                    "redaction_text": "[REDACTED]",
                },
                **common,
            ),
            HookPluginSpec(
                name="runtime_secrets",
                kind="altk_evolve.hooks.plugins.secrets.SecretsFilterMemoryPlugin",
                priority=20,
                config={"redact": True, "redaction_text": "[REDACTED]"},
                **common,
            ),
        ],
    )

    if not semantic_redaction:
        config.plugins = [p for p in config.plugins if p.name != "runtime_readi"]
    return config
