# Build from the repository root with an explicit local upstream context:
# docker buildx build --platform linux/arm64 --load -f runtime/Dockerfile \
#   --build-context evolve=./work/upstream/altk-evolve -t altk-evolve-runtime:poc .
# The supplied upstream must include the shared namespace-store/scheduler APIs.
FROM node:22-bookworm-slim AS frontend
WORKDIR /src/runtime/frontend
COPY runtime/frontend/package.json runtime/frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY runtime/frontend ./
RUN npm run build

FROM python:3.12-slim AS dependencies
ENV PIP_DISABLE_PIP_VERSION_CHECK=1 PYTHONDONTWRITEBYTECODE=1
RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"
COPY --from=evolve pyproject.toml README.md /src/evolve/
COPY --from=evolve altk_evolve /src/evolve/altk_evolve
COPY runtime /src/runtime
COPY --from=frontend /src/runtime/evolve_runtime/ui/dist /src/runtime/evolve_runtime/ui/dist
RUN pip install 'torch==2.8.0' --index-url https://download.pytorch.org/whl/cpu
RUN pip install '/src/evolve[server,pgvector,fastembed,pii-regex,pii-semantic,secrets]' /src/runtime
RUN python /src/runtime/check_core_contract.py
# Pin the local semantic detector and package its weights for offline runtime use.
RUN pip install 'readi-privacy==0.1.7' 'https://github.com/explosion/spacy-models/releases/download/en_core_web_trf-3.8.0/en_core_web_trf-3.8.0-py3-none-any.whl'
RUN python /src/runtime/check_protection_image.py
ENV FASTEMBED_CACHE_PATH=/opt/models
RUN python -c 'from fastembed import TextEmbedding; m=TextEmbedding(model_name="BAAI/bge-small-en-v1.5",cache_dir="/opt/models"); assert len(next(m.embed(["offline embedding validation"]))) == 384'
RUN chmod -R a+rX /opt/models && pip freeze > /opt/dependencies.txt

FROM python:3.12-slim
ENV PATH="/opt/venv/bin:$PATH" PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    FASTEMBED_CACHE_PATH=/opt/models HF_HUB_OFFLINE=1 EVOLVE_EMBEDDING_PROVIDER=fastembed \
    HOME=/tmp TOKENIZERS_PARALLELISM=false OMP_NUM_THREADS=1 MKL_NUM_THREADS=1
COPY --from=dependencies /opt/venv /opt/venv
COPY --from=dependencies /opt/models /opt/models
COPY --from=dependencies /opt/dependencies.txt /opt/dependencies.txt
USER 65532:65532
EXPOSE 8443
ENTRYPOINT ["evolve-runtime"]
