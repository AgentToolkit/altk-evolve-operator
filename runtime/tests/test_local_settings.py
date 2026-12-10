import importlib.util
from pathlib import Path
import pytest

pytestmark = pytest.mark.unit
spec = importlib.util.spec_from_file_location(
    "local_settings", Path(__file__).parents[2] / "examples/local/settings.py"
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def test_settings_survive_a_new_shell_and_reject_project_switch(tmp_path):
    (tmp_path / ".env").write_text(
        "COMPOSE_PROJECT_NAME=customer-demo\nEVOLVE_LOCAL_PORT=18085\nEVOLVE_RUNTIME_IMAGE=runtime:tested\nEVOLVE_LOCAL_UID=501\nEVOLVE_LOCAL_GID=20\n"
    )
    values = module.settings(tmp_path, {})
    assert values["EVOLVE_LOCAL_PORT"] == "18085"
    assert values["EVOLVE_RUNTIME_IMAGE"] == "runtime:tested"
    assert values["EVOLVE_LOCAL_UID"] == "501"
    with pytest.raises(ValueError, match="different Compose project"):
        module.settings(tmp_path, {"COMPOSE_PROJECT_NAME": "another"})


@pytest.mark.parametrize("value", ["0", "65536", "8080:8080", "bad"])
def test_invalid_ports_are_rejected(tmp_path, value):
    with pytest.raises(ValueError):
        module.settings(tmp_path, {"EVOLVE_LOCAL_PORT": value})
