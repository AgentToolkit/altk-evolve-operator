"""Standalone replacement must distinguish liveness failure from readiness."""

import importlib.util
from pathlib import Path
import subprocess
from unittest.mock import Mock, patch
import pytest

pytestmark = pytest.mark.unit
spec = importlib.util.spec_from_file_location(
    "local_supervisor", Path(__file__).parents[2] / "examples/local/supervise.py"
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def test_failed_liveness_drains_then_kills_uncooperative_child():
    child = Mock(returncode=0)
    child.poll.return_value = None
    child.wait.side_effect = [subprocess.TimeoutExpired("runtime", 1), 0]
    with (
        patch.object(module.subprocess, "Popen", return_value=child),
        patch.object(module, "live", side_effect=[True, False, False, False]) as probe,
        patch.object(module.time, "sleep"),
    ):
        assert module.supervise(["runtime"], shutdown_timeout=1) == 1
    assert probe.call_args.args[0].endswith("/livez")
    child.terminate.assert_called_once()
    child.kill.assert_called_once()


def test_transient_liveness_failure_does_not_restart():
    child = Mock(returncode=0)
    child.poll.side_effect = [None, None, None, 0, 0]
    with (
        patch.object(module.subprocess, "Popen", return_value=child),
        patch.object(module, "live", side_effect=[True, False, True]),
        patch.object(module.time, "sleep"),
    ):
        assert module.supervise(["runtime"]) == 0
    child.terminate.assert_not_called()


def test_startup_timeout_is_bounded():
    child = Mock(returncode=0)
    child.poll.return_value = None
    with (
        patch.object(module.subprocess, "Popen", return_value=child),
        patch.object(module, "live", return_value=False),
        patch.object(module.time, "monotonic", side_effect=[0, 181]),
    ):
        assert module.supervise(["runtime"]) == 1
    child.terminate.assert_called_once()


def test_real_child_is_replaced_after_latched_liveness_failure(tmp_path):
    import socket
    import sys

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    script = tmp_path / "server.py"
    script.write_text(
        """from http.server import BaseHTTPRequestHandler, HTTPServer
class Handler(BaseHTTPRequestHandler):
    count = 0
    def do_GET(self):
        Handler.count += 1
        self.send_response(200 if Handler.count == 1 else 503)
        self.end_headers()
    def log_message(self, *args): pass
HTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
""".replace("PORT", str(port))
    )
    assert (
        module.supervise(
            [sys.executable, str(script)],
            url=f"http://127.0.0.1:{port}/livez",
            interval=0.05,
            startup_timeout=5,
            shutdown_timeout=1,
        )
        == 1
    )
