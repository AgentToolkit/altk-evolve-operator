"""Infrastructure diagnostics without exception messages, payloads, or locals."""

import logging
import traceback
from pathlib import PurePath

logger = logging.getLogger("evolve_runtime.health")


def failure(component, error=None):
    frames = [] if error is None else traceback.extract_tb(error.__traceback__)
    logger.error(
        "runtime_failure component=%s exception_type=%s frames=%s",
        component,
        type(error).__name__ if error is not None else "health_check_failed",
        ";".join(
            f"{PurePath(frame.filename).name}:{frame.lineno}:{frame.name}"
            for frame in frames
        ),
    )
