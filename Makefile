.PHONY: generate test envtest vet build
CONTROLLER_GEN = go run sigs.k8s.io/controller-tools/cmd/controller-gen@v0.20.0
generate:
	$(CONTROLLER_GEN) object crd paths=./api/... output:crd:artifacts:config=config/crd/bases
	gofmt -w api
test:
	go test ./...
vet:
	go vet ./...
build:
	go build -o bin/manager ./cmd/manager
envtest:
	KUBEBUILDER_ASSETS="$$(go run sigs.k8s.io/controller-runtime/tools/setup-envtest@v0.0.0-20260305142021-f9589b9f2b9d use 1.35.0 -p path --bin-dir "$(CURDIR)/work/envtest")" go test ./test -count=1 -v
