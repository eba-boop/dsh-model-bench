FROM node:22-bookworm-slim
# Official runner image (v0.5 target): fixed region, explicit effort, temperature=0, no retries by default.
# Build: docker build -f runner/Dockerfile -t dsh-model-bench-runner:0.5 .
# Run:   docker run --rm -e DSH_REGION=cn-east -v "$PWD/runs:/runs" dsh-model-bench-runner:0.5
ENV DSH_REGION=cn-east NODE_ENV=production
WORKDIR /app
COPY . /app
CMD ["node", "runner/official-runner.mjs"]
