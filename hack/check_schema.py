"""Validate the current public sample; CEL transitions are covered by envtest."""
from copy import deepcopy
from pathlib import Path
import jsonschema
import yaml
root = Path(__file__).resolve().parents[1]
crd = yaml.safe_load((root / "config/crd/bases/evolve.agenttoolkit.github.io_evolvememories.yaml").read_text())
version = crd["spec"]["versions"][0]
schema = version["schema"]["openAPIV3Schema"]["properties"]["spec"]
sample = yaml.safe_load((root / "config/samples/evolvememory.yaml").read_text())["spec"]
validator = jsonschema.Draft7Validator(schema)
validator.validate(sample)
assert crd["spec"]["scope"] == "Namespaced"
assert version["subresources"] == {"status": {}}
storage = schema["properties"]["storage"]["properties"]
assert set(storage) == {"bindingID", "postgres"}
assert set(storage["postgres"]["required"]) == {"templateDatabase", "provisioningSecretRef"}
assert schema["properties"]["lifecycle"]["properties"]["dataDeletionPolicy"]["default"] == "Delete"
invalid = []
for key in ("templateDatabase", "provisioningSecretRef"):
    case = deepcopy(sample)
    del case["storage"]["postgres"][key]
    invalid.append(case)
for section, key, value in (("lifecycle", "dataDeletionPolicy", "Retain"), ("runtime", "minReplicas", 1), ("auth", "audiences", []), ("storage", "bindingID", "invalid")):
    case = deepcopy(sample)
    case[section][key] = value
    invalid.append(case)
learning_schema = schema["properties"]["learning"]
assert "default" not in learning_schema, "Existing resources must not opt in to new runtime settings"
assert learning_schema["properties"]["enabled"]["default"] is False
assert learning_schema["properties"]["leaseSeconds"]["maximum"] == 600
for key, value in (("leaseSeconds", 601), ("leaseSeconds", 9), ("inputTTLSeconds", 59), ("maxAttempts", 11), ("maxInputBytes", 4194305), ("applicationID", " "), ("allowedProfiles", [""])):
    case = deepcopy(sample)
    case["learning"] = {key: value}
    invalid.append(case)
for index, case in enumerate(invalid):
    assert list(validator.iter_errors(case)), f"invalid contract case {index} admitted"
print(f"Current sample passes; {len(invalid)} invalid cases rejected. CEL requires envtest.")
