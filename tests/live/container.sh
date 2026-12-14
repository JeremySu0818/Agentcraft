#!/usr/bin/env bash
# Use a private test game and a keyless model. The configuration must define
# one enabled, autonomous bot and a dashboard, with addresses reachable from Docker.
set -euo pipefail
: "${AGENTCRAFT_CONFIG:?Supply the disposable setup JSON}"
export MINDCRAFT_CONTROL_TOKEN="$(openssl rand -hex 32)"
project="agentcraft-test-$(openssl rand -hex 8)"
compose() {
    if [[ -n "${COMPOSE_BIN:-}" ]]; then
        "$COMPOSE_BIN" -p "$project" "$@"
    else
        docker compose -p "$project" "$@"
    fi
}
cleanup() {
    compose logs agentcraft
    compose down --volumes
}
trap cleanup EXIT
compose run --rm --no-deps agentcraft setup --non-interactive
unset AGENTCRAFT_CONFIG
for phase in assign recover; do
    compose up --no-build -d agentcraft
    compose exec -T -e PHASE="$phase" -w /opt/runtime/node_modules/@jeremysu0818/agentcraft agentcraft node --input-type=commonjs < tests/live/container.cjs
    if [[ "$phase" == assign ]]; then
        compose kill -s SIGKILL agentcraft
        compose rm -f agentcraft
    fi
done
compose stop agentcraft
compose run --rm --no-deps --entrypoint /bin/sh agentcraft -c 'test -z "$(find /data -name runtime.lock)"'
