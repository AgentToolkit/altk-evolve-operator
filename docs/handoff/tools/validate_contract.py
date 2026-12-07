from pathlib import Path
from copy import deepcopy
import re
import ipaddress
import yaml
from jsonschema import Draft7Validator, FormatChecker
root=Path(__file__).resolve().parents[1]
crd=yaml.safe_load((root/'contract/evolvememories.crd.yaml').read_text())
example=yaml.safe_load((root/'examples/evolvememory.yaml').read_text())
status=yaml.safe_load((root/'examples/status.yaml').read_text())
schema=crd['spec']['versions'][0]['schema']['openAPIV3Schema']
Draft7Validator.check_schema(schema)
validator=Draft7Validator(schema,format_checker=FormatChecker())
validator.validate(example)
Draft7Validator(schema['properties']['status'],format_checker=FormatChecker()).validate(status['status'])
assert crd['spec']['names']['kind']=='EvolveMemory'
assert crd['spec']['scope']=='Namespaced'
assert crd['spec']['versions'][0]['subresources']=={'status':{}}
conditions=schema['properties']['status']['properties']['conditions']
assert conditions['x-kubernetes-list-type']=='map' and conditions['x-kubernetes-list-map-keys']==['type']
checks=[]
def reject(name, mutate):
    v=deepcopy(example);mutate(v)
    assert list(validator.iter_errors(v)),name
    checks.append(name)
reject('replicas greater than one',lambda d:d['spec']['runtime'].update(replicas=2))
reject('destructive deletion policy',lambda d:d['spec']['lifecycle'].update(dataDeletionPolicy='Delete'))
reject('HTTP model URL',lambda d:d['spec']['model'].update(baseURL='http://models.example.com'))
reject('credentials in model URL',lambda d:d['spec']['model'].update(baseURL='https://user:secret@models.example.com'))
reject('unknown model provider',lambda d:d['spec']['model'].update(provider='Arbitrary'))
reject('missing tenant identity',lambda d:d['spec'].pop('tenantID'))
reject('invalid binding UUID',lambda d:d['spec']['storage'].update(bindingID='not-a-uuid'))
reject('empty client namespace set',lambda d:d['spec']['network'].update(clientNamespaceNames=[]))
reject('empty audience set',lambda d:d['spec']['auth'].update(audiences=[]))
reject('invalid local-state size',lambda d:d['spec']['storage']['localState'].update(size='0Gi'))
reject('unsupported embedding',lambda d:d['spec']['embedding'].update(profile='other-model'))
# Validate example semantic predicates separately; NOT a CEL compiler/admission test.
assert re.fullmatch('[a-z]([-a-z0-9]*[a-z0-9])?',example['metadata']['name'])
for cidr in example['spec']['network']['egressCIDRs']:
    ipaddress.ip_network(cidr)
assert status['status']['desiredRevision']==status['status']['appliedRevision']
assert all(c['observedGeneration']==status['metadata']['generation'] for c in status['status']['conditions'])
assert next(c for c in status['status']['conditions'] if c['type']=='Ready')['status']=='True'
# Check local Markdown links within bundle.
for path in root.glob('*.md'):
    for target in re.findall(r'\]\(([^)]+)\)',path.read_text()):
        if '://' not in target and not target.startswith('/'):
            assert (path.parent/target.split('#')[0]).exists(),(path,target)
report='''# Validation performed\n\n2026-11-10. This is a design/contract artifact, not a running operator.\n\n- Parsed CRD and both YAML examples.\n- Checked the OpenAPI schema with JSON Schema Draft 7 tooling for the shared structural subset.\n- Validated desired-state example and the status-only example against their respective schemas.\n- Checked namespaced scope, status subresource and map-keyed condition list declarations.\n- Checked sample name/CIDR semantics and successful status generation/revision agreement.\n- Checked local document links.\n- Rejected the following invalid examples through static schema validation:\n\n'''+''.join('- '+c+'\n' for c in checks)+'''\nNot executed: Kubernetes API-server CRD admission, CEL compilation/transition tests, server defaulting/pruning, SSA ownership behavior, Go code generation, a controller, a runtime adapter, or any cluster installation. Kubernetes OpenAPI structural validation differs from generic JSON Schema. These must pass envtest and cluster tests during implementation. No claim of a deployable runtime/image is made.\n'''
(root/'VALIDATION.md').write_text(report)
print('PASS: YAML/schema/example checks and',len(checks),'negative cases; Kubernetes/CEL/runtime tests explicitly pending.')
