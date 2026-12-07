# Validation performed

2026-11-10. This is a design/contract artifact, not a running operator.

- Parsed CRD and both YAML examples.
- Checked the OpenAPI schema with JSON Schema Draft 7 tooling for the shared structural subset.
- Validated desired-state example and the status-only example against their respective schemas.
- Checked namespaced scope, status subresource and map-keyed condition list declarations.
- Checked sample name/CIDR semantics and successful status generation/revision agreement.
- Checked local document links.
- Rejected the following invalid examples through static schema validation:

- replicas greater than one
- destructive deletion policy
- HTTP model URL
- credentials in model URL
- unknown model provider
- missing tenant identity
- invalid binding UUID
- empty client namespace set
- empty audience set
- invalid local-state size
- unsupported embedding

Not executed: Kubernetes API-server CRD admission, CEL compilation/transition tests, server defaulting/pruning, SSA ownership behavior, Go code generation, a controller, a runtime adapter, or any cluster installation. Kubernetes OpenAPI structural validation differs from generic JSON Schema. These must pass envtest and cluster tests during implementation. No claim of a deployable runtime/image is made.
