# Local container builds

The runtime requires the shared PostgreSQL namespace store, durable learning,
evidence lifecycle, and source-ingestion contracts in addition to ALTK-Evolve
1.10.0. `runtime/UPSTREAM_REVISION` pins the combined integration of upstream
PRs [#499](https://github.com/AgentToolkit/altk-evolve/pull/499),
[#500](https://github.com/AgentToolkit/altk-evolve/pull/500),
[#501](https://github.com/AgentToolkit/altk-evolve/pull/501), and
[#502](https://github.com/AgentToolkit/altk-evolve/pull/502), based on public main
`6fa81ce8`. These changes are pending upstream review; they are not a released
Evolve version. The build uses the explicit source context below.

For a complete single-owner Docker Compose setup without a tracing service or
identity provider, use [the local managed-memory guide](../examples/local/README.md).
For Kubernetes image builds, obtain the exact source commit:

```sh
mkdir -p work/upstream
git clone https://github.com/AgentToolkit/altk-evolve.git work/upstream/altk-evolve
git -C work/upstream/altk-evolve fetch origin "$(cat runtime/UPSTREAM_REVISION)"
git -C work/upstream/altk-evolve checkout --detach "$(cat runtime/UPSTREAM_REVISION)"
docker build --platform linux/arm64 -t altk-evolve-operator:poc .
docker buildx build --platform linux/arm64 --load -f runtime/Dockerfile \
  --build-context evolve=./work/upstream/altk-evolve \
  -t altk-evolve-runtime:poc .
```

Use runtime version `0.0.0` with this development host. These tags are local
artifacts, not published or qualified release defaults. The build downloads and
validates the 384-dimensional BAAI/bge-small-en-v1.5 ONNX embedding model into
`/opt/models`. Runtime model access is offline; the image runs as a numeric
non-root UID, supports assigned UIDs, and needs only `/tmp` writable. The resolved
Python dependency inventory is available at `/opt/dependencies.txt` in the image.
Dependency resolution is not yet a production lock or SBOM. The image includes
the configured regex PII and structured-secret detector extras and validates
real storage/egress transformations plus missing-plugin failure during build.
Protection remains disabled unless explicitly enabled by deployment settings.

For a private HTTPS certificate authority, set
`spec.auth.caBundleSecretRef.name` to a same-namespace Secret containing `ca.crt`.
The controller validates the PEM bundle, watches it for changes, and mounts it
read-only as `SSL_CERT_FILE`. Supply a bundle containing every root required by
the OIDC issuer and model endpoint, including public roots if needed. Omit the
reference to retain the image's default certificate authorities. PostgreSQL has
its own required `ca.crt` in the provisioning Secret and always uses verified TLS.
