"""Explicit offline-capable structured redaction; disabled unless requested."""

from altk_evolve.config.hooks import HookPluginSpec, HooksConfig


def protection_config(enabled: bool) -> HooksConfig:
    if not enabled:
        return HooksConfig(auto_discover=False)
    common = dict(hooks=["memory_pre_write", "llm_pre_call"], mode="sequential", on_error="fail")
    return HooksConfig(auto_discover=False, plugins=[
        HookPluginSpec(name="runtime_pii", kind="altk_evolve.hooks.plugins.pii.PIIFilterMemoryPlugin",
                       priority=10, config={"detect_email": True, "detect_ssn": True, "detect_phone": True,
                       "default_mask_strategy": "redact", "redaction_text": "[REDACTED]"}, **common),
        HookPluginSpec(name="runtime_secrets", kind="altk_evolve.hooks.plugins.secrets.SecretsFilterMemoryPlugin",
                       priority=20, config={"redact": True, "redaction_text": "[REDACTED]"}, **common),
    ])
