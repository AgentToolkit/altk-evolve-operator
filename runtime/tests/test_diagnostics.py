import logging

import pytest
from evolve_runtime.diagnostics import failure

pytestmark = pytest.mark.unit


def test_infrastructure_diagnostic_excludes_exception_payload_and_locals(caplog):
    secret = "private-token-and-source-content"
    try:
        raise RuntimeError(secret)
    except RuntimeError as error:
        with caplog.at_level(logging.ERROR, logger="evolve_runtime.health"):
            failure("worker", error)
    assert "RuntimeError" in caplog.text
    assert "test_diagnostics.py" in caplog.text
    assert secret not in caplog.text
    assert "raise RuntimeError" not in caplog.text
