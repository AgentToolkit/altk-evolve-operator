"""Build-time check of real optional detectors; synthetic inputs, no model calls."""

import json

from altk_evolve.config.hooks import HookPluginSpec, HooksConfig
from altk_evolve.hooks.manager import (
    dispatch_llm_pre_call,
    dispatch_memory_pre_write,
    initialize_hooks,
)
from altk_evolve.schema.core import Entity
from evolve_runtime.protection import protection_config


def main():
    email = "synthetic.person@example.test"
    key = "AKIA" + "IOSFODNN7EXAMPLE"
    content = f"Contact Alice Johnson at {email}; AWS access key: {key}"
    messages = [{"role": "user", "content": content}]
    initialize_hooks(protection_config(False))
    assert dispatch_llm_pre_call(messages, purpose="protection_acceptance") == messages
    initialize_hooks(protection_config(True))
    protected = dispatch_llm_pre_call(messages, purpose="protection_acceptance")
    serialized = json.dumps(protected)
    assert (
        "Alice Johnson" not in serialized
        and email not in serialized
        and key not in serialized
    ), "Egress redaction failed"
    memory = dispatch_memory_pre_write(
        object(), "synthetic", [Entity(type="fact", content=content)]
    )
    serialized = json.dumps([entity.model_dump(mode="json") for entity in memory])
    assert (
        "Alice Johnson" not in serialized
        and email not in serialized
        and key not in serialized
    ), "Memory redaction failed"
    try:
        initialize_hooks(
            HooksConfig(
                auto_discover=False,
                plugins=[
                    HookPluginSpec(
                        name="required_missing_plugin",
                        kind="missing_required_detector.Plugin",
                        hooks=["llm_pre_call"],
                        mode="sequential",
                        on_error="fail",
                    )
                ],
            )
        )
    except (ImportError, ValueError, RuntimeError):
        pass
    else:
        raise AssertionError("Requested missing plugin did not fail initialization")
    print(
        "Protection image checks passed: disabled passthrough, real storage/egress redaction, missing plugin rejected."
    )


if __name__ == "__main__":
    main()
