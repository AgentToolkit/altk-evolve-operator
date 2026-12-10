"""Give standalone Compose the liveness replacement behavior Kubernetes provides.

Only /livez is probed: temporary readiness pressure must not restart a worker.
A failed runtime is drained, then terminated; Compose owns restarting the container.
"""

import signal
import subprocess
import time
from urllib.request import urlopen


def live(url):
    try:
        with urlopen(url, timeout=3) as response:
            return response.status == 200
    except (OSError, ValueError):
        return False


def supervise(
    command,
    *,
    url="http://127.0.0.1:8080/livez",
    interval=5,
    startup_timeout=180,
    failure_limit=3,
    shutdown_timeout=110,
):
    child = subprocess.Popen(command)
    stopping = False
    previous = {}

    def stop(signum, frame):
        nonlocal stopping
        stopping = True
        if child.poll() is None:
            child.send_signal(signum)

    for sig in (signal.SIGTERM, signal.SIGINT):
        previous[sig] = signal.signal(sig, stop)
    started = time.monotonic()
    seen_live = False
    failures = 0
    unhealthy = False
    try:
        while child.poll() is None and not stopping:
            if live(url):
                seen_live = True
                failures = 0
            else:
                failures += 1
                unhealthy = (seen_live and failures >= failure_limit) or (
                    not seen_live and time.monotonic() - started >= startup_timeout
                )
                if unhealthy:
                    print(
                        "Runtime liveness failed; draining before Compose restarts it.",
                        flush=True,
                    )
                    break
            time.sleep(interval)
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=shutdown_timeout)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        return 1 if unhealthy else child.returncode
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)
