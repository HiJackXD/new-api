#!/usr/bin/env bash
set -euo pipefail

: "${DEPLOY_DIR:?DEPLOY_DIR is required}"
: "${APP_VERSION:?APP_VERSION is required}"
: "${SHORT_SHA:?SHORT_SHA is required}"
: "${REPO_URL:?REPO_URL is required}"
: "${IMAGE_REPO:?IMAGE_REPO is required}"
: "${EXPECTED_SHA:?EXPECTED_SHA is required}"
: "${RUN_ID:?RUN_ID is required}"

CONTAINER_NAME="${CONTAINER_NAME:-new-api}"
RUN_SMOKE_TEST="${RUN_SMOKE_TEST:-true}"
KEEP_BACKUPS="${KEEP_BACKUPS:-5}"

if [[ ! "$DEPLOY_DIR" =~ ^/tmp/new-api-deploy-[a-zA-Z0-9._-]+$ ]]; then
  echo "Invalid DEPLOY_DIR: $DEPLOY_DIR" >&2
  exit 1
fi
if [[ ! "$CONTAINER_NAME" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]]; then
  echo "Invalid CONTAINER_NAME: $CONTAINER_NAME" >&2
  exit 1
fi
if [[ ! "$KEEP_BACKUPS" =~ ^[0-9]+$ ]]; then
  echo "Invalid KEEP_BACKUPS: $KEEP_BACKUPS" >&2
  exit 1
fi
if [[ ! "$EXPECTED_SHA" =~ ^[0-9a-f]{64}$ ]]; then
  echo "Invalid EXPECTED_SHA format" >&2
  exit 1
fi
if [[ ! "$RUN_ID" =~ ^[a-zA-Z0-9._-]+$ ]]; then
  echo "Invalid RUN_ID: $RUN_ID" >&2
  exit 1
fi

SMOKE_NAME="${CONTAINER_NAME}-smoke"
SMOKE_DIR="/tmp/new-api-smoke-data-${RUN_ID}"
OLD_CONTAINER="${CONTAINER_NAME}-old"
CONFIG_JSON="${DEPLOY_DIR}/container_config.json"
ENV_FILE="${DEPLOY_DIR}/container.env"
COLD_COUNTS_JSON="${DEPLOY_DIR}/cold_pre_counts.json"
IMAGE_TAG="${IMAGE_REPO}:${APP_VERSION}"

cleanup() {
  docker rm -f "$SMOKE_NAME" >/dev/null 2>&1 || true
  rm -rf "$SMOKE_DIR"
  rm -rf "$DEPLOY_DIR"
}
trap cleanup EXIT

echo "=== 1. Verify uploaded binary ==="
gzip -dc "${DEPLOY_DIR}/new-api.gz" > "${DEPLOY_DIR}/new-api"
chmod 755 "${DEPLOY_DIR}/new-api"
ACTUAL_SHA="$(sha256sum "${DEPLOY_DIR}/new-api" | awk '{print $1}')"
if [[ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]]; then
  echo "Checksum mismatch: expected=$EXPECTED_SHA actual=$ACTUAL_SHA" >&2
  exit 1
fi
rm -f "${DEPLOY_DIR}/new-api.gz"
echo "Binary SHA-256 verified: ${ACTUAL_SHA}"

echo "=== 2. Select runtime base image and build Docker image ==="
BASE_IMAGE=""
for candidate in \
  "new-api-runtime-base:latest" \
  "calciumion/new-api:backup-rc53-20261231" \
  "calciumion/new-api:latest"; do
  if docker image inspect "$candidate" >/dev/null 2>&1; then
    BASE_IMAGE="$candidate"
    break
  fi
done

if [[ -z "$BASE_IMAGE" ]]; then
  echo "No local runtime base image found; building new-api-runtime-base:latest"
  mkdir -p "${DEPLOY_DIR}/base"
  cat > "${DEPLOY_DIR}/base/Dockerfile" <<'BASEDF'
FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tzdata libasan8 wget \
    && rm -rf /var/lib/apt/lists/* \
    && update-ca-certificates
BASEDF
  docker build -t new-api-runtime-base:latest "${DEPLOY_DIR}/base"
  BASE_IMAGE="new-api-runtime-base:latest"
fi
echo "Using base image: ${BASE_IMAGE}"

cat > "${DEPLOY_DIR}/Dockerfile" <<DF
FROM ${BASE_IMAGE}
LABEL org.opencontainers.image.version="${APP_VERSION}" \\
      org.opencontainers.image.revision="${SHORT_SHA}" \\
      org.opencontainers.image.source="${REPO_URL}"
COPY new-api /new-api
COPY LICENSE NOTICE THIRD-PARTY-LICENSES.md /licenses/
EXPOSE 3000
WORKDIR /data
ENTRYPOINT ["/new-api"]
DF

docker build -t "$IMAGE_TAG" -t "${IMAGE_REPO}:latest" "$DEPLOY_DIR"

echo "=== 3. Inspect existing container configuration ==="
export CONTAINER_NAME CONFIG_JSON ENV_FILE
python3 - <<'PY'
import json
import os
import subprocess

container_name = os.environ["CONTAINER_NAME"]
config_json = os.environ["CONFIG_JSON"]
env_file = os.environ["ENV_FILE"]

proc = subprocess.run(
    ["docker", "inspect", container_name],
    capture_output=True,
    text=True,
)

cfg = {
    "exists": False,
    "prev_image_id": "",
    "binds": ["/opt/new-api/data:/data"],
    "data_host_dir": "/opt/new-api/data",
    "port_bindings": {"3000/tcp": [{"HostIp": "127.0.0.1", "HostPort": "3001"}]},
    "health_host": "127.0.0.1",
    "health_port": "3001",
    "restart_policy": {"Name": "always", "MaximumRetryCount": 0},
    "network_mode": "bridge",
    "has_sql_dsn": False,
    "env_count": 0,
}
env_lines = ["TZ=Asia/Shanghai"]

if proc.returncode == 0:
    info = json.loads(proc.stdout)[0]
    host_cfg = info.get("HostConfig") or {}
    raw_cfg = info.get("Config") or {}

    cfg["exists"] = True
    cfg["prev_image_id"] = info.get("Image") or ""

    binds = host_cfg.get("Binds") or []
    mounts = info.get("Mounts") or []
    if binds:
        cfg["binds"] = list(binds)
    else:
        derived_binds = []
        for m in mounts:
            if m.get("Type") == "bind" and m.get("Source") and m.get("Destination"):
                mode = m.get("Mode") or ""
                derived_binds.append(f"{m['Source']}:{m['Destination']}" + (f":{mode}" if mode else ""))
        if derived_binds:
            cfg["binds"] = derived_binds

    data_host_dir = ""
    for m in mounts:
        if m.get("Destination") == "/data" and m.get("Source"):
            data_host_dir = m["Source"]
            break
    if not data_host_dir:
        for b in cfg["binds"]:
            parts = b.split(":")
            if len(parts) >= 2 and parts[1] == "/data":
                data_host_dir = parts[0]
                break
    if data_host_dir:
        cfg["data_host_dir"] = data_host_dir

    port_bindings = host_cfg.get("PortBindings") or {}
    if port_bindings:
        cfg["port_bindings"] = port_bindings

    bindings_3000 = (cfg["port_bindings"] or {}).get("3000/tcp") or []
    if bindings_3000:
        first = bindings_3000[0]
        hip = (first.get("HostIp") or "").strip()
        hport = (first.get("HostPort") or "").strip()
        cfg["health_host"] = "127.0.0.1" if hip in ("", "0.0.0.0", "::") else hip
        if hport:
            cfg["health_port"] = hport

    restart_policy = host_cfg.get("RestartPolicy") or {}
    if restart_policy.get("Name"):
        cfg["restart_policy"] = {
            "Name": restart_policy["Name"],
            "MaximumRetryCount": int(restart_policy.get("MaximumRetryCount") or 0),
        }

    net_mode = (host_cfg.get("NetworkMode") or "").strip()
    if net_mode and net_mode != "default":
        cfg["network_mode"] = net_mode

    preserved_env = []
    for entry in raw_cfg.get("Env") or []:
        if not entry or "=" not in entry:
            continue
        k, v = entry.split("=", 1)
        if k == "PATH":
            continue
        if "\n" in v or "\r" in v:
            continue
        preserved_env.append(entry)
        if k == "SQL_DSN" and v.strip():
            cfg["has_sql_dsn"] = True
    env_lines = preserved_env

cfg["env_count"] = len(env_lines)

fd = os.open(env_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as f:
    for line in env_lines:
        f.write(line + "\n")

with open(config_json, "w", encoding="utf-8") as f:
    json.dump(cfg, f)

print(
    f"CONTAINER_EXISTS={cfg['exists']} "
    f"DATA_HOST_DIR={cfg['data_host_dir']} "
    f"HEALTH_TARGET=http://{cfg['health_host']}:{cfg['health_port']} "
    f"NETWORK_MODE={cfg['network_mode']} "
    f"ENV_COUNT={cfg['env_count']} "
    f"HAS_SQL_DSN={cfg['has_sql_dsn']}"
)
PY

read_cfg() {
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d[sys.argv[2]])' "$CONFIG_JSON" "$1"
}

CONTAINER_EXISTS="$(read_cfg exists)"
PREV_IMAGE_ID="$(read_cfg prev_image_id)"
DATA_HOST_DIR="$(read_cfg data_host_dir)"
HEALTH_HOST="$(read_cfg health_host)"
HEALTH_PORT="$(read_cfg health_port)"
HAS_SQL_DSN="$(read_cfg has_sql_dsn)"
HEALTH_URL="http://${HEALTH_HOST}:${HEALTH_PORT}"
BACKUP_DIR="$(dirname "$DATA_HOST_DIR")"

wait_for_health() {
  local name="$1"
  local url="$2"
  local max_wait="$3"
  local expected_ver="${4:-}"
  local out_file="${DEPLOY_DIR}/health_${name}.json"

  for i in $(seq 1 "$max_wait"); do
    if curl -sf -m 2 -o "$out_file" "${url}/api/status" 2>/dev/null; then
      if python3 - "$out_file" "$expected_ver" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as f:
    body = json.load(f)
expected = sys.argv[2]
assert body.get("success") is True
if expected:
    assert (body.get("data") or {}).get("version") == expected
PY
      then
        echo "${name} healthy after ${i}s"
        return 0
      fi
    fi
    local state
    state="$(docker inspect -f '{{.State.Status}}' "$name" 2>/dev/null || echo missing)"
    if [[ "$state" == "exited" || "$state" == "dead" || "$state" == "missing" ]]; then
      echo "${name} entered state=${state}" >&2
      return 1
    fi
    sleep 1
  done
  return 1
}

check_pricing_endpoint() {
  local url="$1"
  local out_file="${DEPLOY_DIR}/pricing_check.json"
  local code
  code="$(curl -sS -m 5 -o "$out_file" -w "%{http_code}" "${url}/api/pricing")"
  if [[ "$code" != "200" ]]; then
    echo "Pricing endpoint returned HTTP ${code}" >&2
    return 1
  fi
  python3 - "$out_file" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as f:
    body = json.load(f)
assert body.get("success") is True, "pricing success is not true"
data = body.get("data") or []
gr = body.get("group_ratio") or {}
print(f"PRICING_OK models={len(data)} groups={len(gr)}")
PY
}

snapshot_sqlite_counts() {
  local db_path="$1"
  local out_json="$2"
  python3 - "$db_path" "$out_json" <<'PY'
import json
import sqlite3
import sys

db_path, out_json = sys.argv[1], sys.argv[2]
conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=30)
counts = {}
for table in ("users", "tokens", "channels", "logs", "options"):
    counts[table] = conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
conn.close()
with open(out_json, "w", encoding="utf-8") as f:
    json.dump(counts, f)
print(json.dumps(counts))
PY
}

echo "=== 4. Isolated DB smoke test ==="
if [[ "$RUN_SMOKE_TEST" == "true" && "$HAS_SQL_DSN" == "False" && -f "${DATA_HOST_DIR}/one-api.db" ]]; then
  docker rm -f "$SMOKE_NAME" >/dev/null 2>&1 || true
  rm -rf "$SMOKE_DIR"
  mkdir -p "$SMOKE_DIR"

  python3 - "${DATA_HOST_DIR}/one-api.db" "${SMOKE_DIR}/one-api.db" "${SMOKE_DIR}/pre_counts.json" <<'PY'
import json
import sqlite3
import sys

src_path, dst_path, counts_path = sys.argv[1], sys.argv[2], sys.argv[3]
src = sqlite3.connect(src_path, timeout=30)
dst = sqlite3.connect(dst_path)
src.backup(dst)
src.close()
counts = {}
for table in ("users", "tokens", "channels", "logs", "options"):
    counts[table] = dst.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
dst.close()
with open(counts_path, "w", encoding="utf-8") as f:
    json.dump(counts, f)
print("SMOKE_PRE_COUNTS:", json.dumps(counts))
PY

  docker run -d --name "$SMOKE_NAME" \
    -p 127.0.0.1:13001:3000 \
    -v "${SMOKE_DIR}:/data" \
    --env-file "$ENV_FILE" \
    "$IMAGE_TAG" >/dev/null

  if ! wait_for_health "$SMOKE_NAME" "http://127.0.0.1:13001" 25 "$APP_VERSION"; then
    echo "Smoke container failed health check" >&2
    docker logs --tail 80 "$SMOKE_NAME" 2>&1 || true
    exit 1
  fi

  check_pricing_endpoint "http://127.0.0.1:13001"

  if docker logs "$SMOKE_NAME" 2>&1 | grep -iE 'panic:|fatal|migration.*fail|SQLITE_ERROR|no such column|no such table'; then
    echo "Smoke container logs contained fatal or migration errors" >&2
    exit 1
  fi

  python3 - "${SMOKE_DIR}/one-api.db" "${SMOKE_DIR}/pre_counts.json" <<'PY'
import json
import sqlite3
import sys

db_path, pre_path = sys.argv[1], sys.argv[2]
with open(pre_path, encoding="utf-8") as f:
    pre = json.load(f)
conn = sqlite3.connect(db_path, timeout=30)
post = {}
for table in ("users", "tokens", "channels", "logs", "options"):
    post[table] = conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
conn.close()
print("SMOKE_POST_COUNTS:", json.dumps(post))
for table in ("users", "tokens", "channels", "logs"):
    assert post[table] == pre[table], f"smoke count mismatch for {table}: pre={pre[table]} post={post[table]}"
PY

  docker rm -f "$SMOKE_NAME" >/dev/null 2>&1 || true
  rm -rf "$SMOKE_DIR"
  echo "Smoke test passed"
else
  echo "Smoke test skipped (RUN_SMOKE_TEST=${RUN_SMOKE_TEST}, HAS_SQL_DSN=${HAS_SQL_DSN})"
fi

echo "=== 5. Cold backup and production cutover ==="
mkdir -p "$DATA_HOST_DIR"
BACKUP_FILE=""

if [[ "$CONTAINER_EXISTS" == "True" ]]; then
  if [[ -n "$PREV_IMAGE_ID" ]]; then
    docker tag "$PREV_IMAGE_ID" "${IMAGE_REPO}:rollback-prev" >/dev/null 2>&1 || true
  fi
  echo "Stopping existing container: ${CONTAINER_NAME}"
  docker stop "$CONTAINER_NAME" >/dev/null
fi

BACKUP_FILE="${BACKUP_DIR}/backup-before-deploy-$(date +%Y%m%d-%H%M%S).tar.gz"
tar -czf "$BACKUP_FILE" -C "$BACKUP_DIR" "$(basename "$DATA_HOST_DIR")"
tar -tzf "$BACKUP_FILE" >/dev/null
echo "Cold backup saved: ${BACKUP_FILE} ($(ls -lh "$BACKUP_FILE" | awk '{print $5}'))"

if [[ "$HAS_SQL_DSN" == "False" && -f "${DATA_HOST_DIR}/one-api.db" ]]; then
  echo -n "COLD_PRE_COUNTS: "
  snapshot_sqlite_counts "${DATA_HOST_DIR}/one-api.db" "$COLD_COUNTS_JSON"
fi

if [[ "$CONTAINER_EXISTS" == "True" ]]; then
  docker rm -f "$OLD_CONTAINER" >/dev/null 2>&1 || true
  docker rename "$CONTAINER_NAME" "$OLD_CONTAINER"
fi

python3 - "$CONFIG_JSON" "$ENV_FILE" "$CONTAINER_NAME" "$IMAGE_TAG" <<'PY'
import json
import subprocess
import sys

config_json, env_file, container_name, image_tag = sys.argv[1:5]
with open(config_json, encoding="utf-8") as f:
    cfg = json.load(f)

cmd = ["docker", "run", "-d", "--name", container_name]

rp = cfg.get("restart_policy") or {}
rp_name = rp.get("Name") or "always"
if rp_name == "on-failure" and int(rp.get("MaximumRetryCount") or 0) > 0:
    cmd += ["--restart", f"on-failure:{int(rp['MaximumRetryCount'])}"]
else:
    cmd += ["--restart", rp_name]

net_mode = cfg.get("network_mode") or "bridge"
if net_mode:
    cmd += ["--network", net_mode]

for container_port, mappings in (cfg.get("port_bindings") or {}).items():
    cport = container_port.split("/", 1)[0]
    proto = container_port.split("/", 1)[1] if "/" in container_port else "tcp"
    suffix = "" if proto == "tcp" else f"/{proto}"
    for m in mappings or []:
        hip = (m.get("HostIp") or "").strip()
        hport = (m.get("HostPort") or "").strip()
        if not hport:
            continue
        if hip:
            cmd += ["-p", f"{hip}:{hport}:{cport}{suffix}"]
        else:
            cmd += ["-p", f"{hport}:{cport}{suffix}"]

for b in cfg.get("binds") or []:
    cmd += ["-v", b]

cmd += ["--env-file", env_file, image_tag]
subprocess.run(cmd, check=True)
PY

if ! wait_for_health "$CONTAINER_NAME" "$HEALTH_URL" 25 "$APP_VERSION"; then
  echo "Production cutover health check failed; rolling back..." >&2
  docker logs --tail 80 "$CONTAINER_NAME" 2>&1 || true
  docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
  if [[ -n "$BACKUP_FILE" && -f "$BACKUP_FILE" ]]; then
    rm -rf "$DATA_HOST_DIR"
    tar -xzf "$BACKUP_FILE" -C "$BACKUP_DIR"
  fi
  if docker container inspect "$OLD_CONTAINER" >/dev/null 2>&1; then
    docker rename "$OLD_CONTAINER" "$CONTAINER_NAME"
    docker start "$CONTAINER_NAME" >/dev/null
    if wait_for_health "$CONTAINER_NAME" "$HEALTH_URL" 15 ""; then
      echo "Rollback recovered successfully" >&2
    else
      echo "Rollback container started but health check did not pass within 15s" >&2
    fi
  fi
  exit 1
fi

echo "=== 6. Post-cutover verification and housekeeping ==="
check_pricing_endpoint "$HEALTH_URL"

if [[ -f "$COLD_COUNTS_JSON" && -f "${DATA_HOST_DIR}/one-api.db" ]]; then
  POST_COUNTS_JSON="${DEPLOY_DIR}/post_counts.json"
  echo -n "POST_COUNTS: "
  snapshot_sqlite_counts "${DATA_HOST_DIR}/one-api.db" "$POST_COUNTS_JSON"
  python3 - "$COLD_COUNTS_JSON" "$POST_COUNTS_JSON" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as f:
    pre = json.load(f)
with open(sys.argv[2], encoding="utf-8") as f:
    post = json.load(f)
for table in ("users", "tokens", "channels", "logs", "options"):
    assert post[table] >= pre[table], f"row count dropped for {table}: pre={pre[table]} post={post[table]}"
print("DB_COUNTS_PRESERVED_OK")
PY
fi

docker rm -f "$OLD_CONTAINER" >/dev/null 2>&1 || true

if [[ "$KEEP_BACKUPS" -gt 0 ]]; then
  mapfile -t backups < <(ls -1t "${BACKUP_DIR}"/backup-before-deploy-*.tar.gz 2>/dev/null || true)
  if [[ "${#backups[@]}" -gt "$KEEP_BACKUPS" ]]; then
    for old_backup in "${backups[@]:KEEP_BACKUPS}"; do
      rm -f "$old_backup"
      echo "Pruned old backup: $(basename "$old_backup")"
    done
  fi
fi

# Keep only the 3 newest version tags of IMAGE_REPO, always preserving latest, rollback-prev, and APP_VERSION.
export IMAGE_REPO APP_VERSION
python3 - <<'PY'
import os
import subprocess

image_repo = os.environ["IMAGE_REPO"]
app_version = os.environ["APP_VERSION"]
protected = {"latest", "rollback-prev", app_version, "<none>", ""}

proc = subprocess.run(
    ["docker", "images", image_repo, "--format", "{{.Tag}}\t{{.CreatedAt}}"],
    capture_output=True,
    text=True,
    check=True,
)
tags = []
seen = set()
for line in proc.stdout.splitlines():
    if "\t" not in line:
        continue
    tag, _ = line.split("\t", 1)
    tag = tag.strip()
    if tag in protected or tag in seen:
        continue
    seen.add(tag)
    tags.append(tag)

for old_tag in tags[3:]:
    ref = f"{image_repo}:{old_tag}"
    res = subprocess.run(["docker", "rmi", ref], capture_output=True, text=True)
    if res.returncode == 0:
        print(f"Pruned old image tag: {ref}")
PY

echo "Deployment completed: ${IMAGE_TAG}"
