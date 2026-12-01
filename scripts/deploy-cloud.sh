#!/usr/bin/env bash
#
# 云上部署 + 工作流定义同步脚本。
#
# 目标：每次部署后，把「镜像里 database/workflows/*.json 的版本」与「线上
# workflow_definitions 的版本」自动对齐——不再维护一份手写的发布清单（清单每轮
# 都会过时，漏发的定义就是线上报错的来源）。规则：
#   - 数据库版本 < 种子版本 → 逐条发布（publishWorkflowSeed，幂等、拒绝降级）
#   - 数据库版本 = 种子版本 → 跳过
#   - 数据库版本 > 种子版本 → 只告警，不降级
#
# 用法：
#   ./deploy-cloud.sh            # 完整部署 + 同步
#   ./deploy-cloud.sh --dry-run  # 完整部署，但定义只做 dry-run（不写库）
#
# 依赖：服务器上有 git、docker / docker compose；compose 文件里的 ${AUTH_BOOTSTRAP_SECRET}
# 等变量由部署环境提供（不要把口令写进本脚本）。

set -euo pipefail

# ===================== 配置区 =====================
PROJECT_DIR="${PROJECT_DIR:-/root/workspace/code/gyre}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
SERVICE_NAME="${SERVICE_NAME:-app}"
PORT="${PORT:-60628}"
PUBLISH_SCRIPT="dist/src/server/workflow/publishWorkflowSeed.js"

DRY_RUN=false
[[ "${1:-}" == "--dry-run" ]] && DRY_RUN=true

# 生产口令必须来自环境变量或项目目录的 .env，不要硬编码在脚本里（compose 两处都能读到）
if [ -z "${AUTH_BOOTSTRAP_SECRET:-}" ] && ! grep -q '^AUTH_BOOTSTRAP_SECRET=' .env 2>/dev/null; then
  echo "✘ 未设置 AUTH_BOOTSTRAP_SECRET（导出环境变量，或在项目根目录的 .env 里配置）"
  exit 1
fi

# docker compose v2 与老版 docker-compose 兼容
if docker compose version >/dev/null 2>&1; then
  DC="docker compose"
else
  DC="docker-compose"
fi

# 输出一行一个 "code<TAB>dbVersion<TAB>seedVersion"；dbVersion=0 表示数据库里还没有该定义
COMPARE_JS='
const fs = require("fs");
const path = require("path");
const { Client } = require("pg");
(async () => {
  const dir = "database/workflows";
  const seeds = {};
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith(".json")) continue;
    const doc = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    if (doc.code && Number.isInteger(doc.version)) seeds[doc.code] = Number(doc.version);
  }
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const { rows } = await client.query("select code, version from workflow_definitions");
  await client.end();
  const db = {};
  for (const row of rows) db[row.code] = Number(row.version);
  for (const code of Object.keys(seeds).sort()) {
    console.log([code, db[code] ?? 0, seeds[code]].join("\t"));
  }
})();
'

echo "=== [1/6] 拉取最新代码 ==="
cd "$PROJECT_DIR"
if [ -n "$(git status --porcelain)" ]; then
  echo "✘ 工作区有未提交改动，先清理再部署："
  git status --short
  exit 1
fi
git fetch origin main
if git symbolic-ref -q HEAD >/dev/null; then
  # 正常的分支状态：只允许快进
  git pull --ff-only
else
  # 之前用「git checkout <sha>」部署过，仓库停在 detached HEAD：
  # 切回 main（没有就基于 origin/main 创建）后再快进。
  echo "检测到 detached HEAD，切回 main 并快进到 origin/main"
  if git show-ref --verify --quiet refs/heads/main; then
    git checkout main
  else
    git checkout -b main origin/main
  fi
  git merge --ff-only origin/main
fi
git log --oneline -1

echo "=== [2/6] 重建镜像，停服后先迁移并发布定义，再启动 ==="
$DC -f "$COMPOSE_FILE" build "$SERVICE_NAME"
$DC -f "$COMPOSE_FILE" stop "$SERVICE_NAME"
# Compare after stopping so an admin edit cannot race the publish plan. Equal versions are owned by
# the DB and must never be overwritten by seeds.
PREPARE_ROWS="$($DC -f "$COMPOSE_FILE" run --rm --no-deps -T "$SERVICE_NAME" node -e "$COMPARE_JS")"
docker rm -f gyre-deploy-prepare >/dev/null 2>&1 || true
$DC -f "$COMPOSE_FILE" run --rm --no-deps -T --name gyre-deploy-prepare "$SERVICE_NAME" \
  node dist/src/server/tools/migrateProductPaths.js
# Publish only definitions that are actually behind, before the new server can serve a request.
# Same-version DB edits and newer DB definitions remain untouched, matching the seed ownership rule.
while IFS=$'\t' read -r code current latest; do
  [ -z "$code" ] && continue
  if [ "$current" -lt "$latest" ]; then
    if [ "$DRY_RUN" = true ]; then
      $DC -f "$COMPOSE_FILE" run --rm --no-deps -T "$SERVICE_NAME" node "$PUBLISH_SCRIPT" "$code" --dry-run
    else
      $DC -f "$COMPOSE_FILE" run --rm --no-deps -T "$SERVICE_NAME" node "$PUBLISH_SCRIPT" "$code"
    fi
  elif [ "$current" -gt "$latest" ]; then
    echo "  ⚠ $code 数据库 v$current 高于种子 v$latest，保留数据库定义"
  fi
done <<< "$PREPARE_ROWS"
$DC -f "$COMPOSE_FILE" up -d --no-build "$SERVICE_NAME"

CID="$($DC -f "$COMPOSE_FILE" ps -q "$SERVICE_NAME")"
if [ -z "$CID" ]; then
  echo "✘ 部署失败：新容器未启动"
  $DC -f "$COMPOSE_FILE" logs --tail=80 "$SERVICE_NAME"
  exit 1
fi
echo "container: $CID"

echo "=== [3/6] 等待服务健康（最多 120s） ==="
HEALTHY=false
for _ in $(seq 1 60); do
  if docker exec "$CID" node -e "fetch('http://127.0.0.1:${PORT}/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" >/dev/null 2>&1; then
    HEALTHY=true
    break
  fi
  sleep 2
done
if [ "$HEALTHY" != true ]; then
  echo "✘ 健康检查未通过"
  $DC -f "$COMPOSE_FILE" logs --tail=80 "$SERVICE_NAME"
  exit 1
fi
echo "health OK"

echo "=== [4/6] 对比种子与数据库，发布落后的工作流定义 ==="
SYNC_ROWS="$(docker exec "$CID" node -e "$COMPARE_JS")"
if [ -z "$SYNC_ROWS" ]; then
  echo "✘ 无法读取镜像内种子或数据库版本"
  exit 1
fi
echo "镜像内种子定义：$(printf '%s\n' "$SYNC_ROWS" | wc -l | tr -d ' ') 个"

PUBLISH_FAILED=0
while IFS=$'\t' read -r code current latest; do
  [ -z "$code" ] && continue
  if [ "$current" -eq "$latest" ]; then
    echo "  ✔ $code v$current（已是最新）"
    continue
  fi
  if [ "$current" -gt "$latest" ]; then
    echo "  ⚠ $code 数据库 v$current 高于种子 v$latest，跳过（不降级）"
    continue
  fi
  if [ "$DRY_RUN" = true ]; then
    echo "  → dry-run $code v$current -> v$latest"
    docker exec "$CID" node "$PUBLISH_SCRIPT" "$code" --dry-run || PUBLISH_FAILED=1
  else
    echo "  → publish $code v$current -> v$latest"
    docker exec "$CID" node "$PUBLISH_SCRIPT" "$code" || PUBLISH_FAILED=1
  fi
done <<< "$SYNC_ROWS"

if [ "$PUBLISH_FAILED" -ne 0 ]; then
  echo "✘ 有工作流定义发布失败，见上方输出"
  exit 1
fi

echo "=== [5/6] 复核：数据库定义不得落后于种子 ==="
VERIFY_ROWS="$(docker exec "$CID" node -e "$COMPARE_JS")"
MISMATCH=0
while IFS=$'\t' read -r code current latest; do
  [ -z "$code" ] && continue
  if [ "$current" -lt "$latest" ]; then
    echo "  ✘ $code 数据库 v$current 落后于种子 v$latest"
    MISMATCH=1
  fi
done <<< "$VERIFY_ROWS"
if [ "$MISMATCH" -ne 0 ]; then
  echo "✘ 仍有定义未对齐"
  exit 1
fi
echo "✔ 数据库定义均不落后于种子（同版本保留 DB 内容）"

# 数据库里有、但镜像种子里已不存在的定义（历史残留）只提示，不自动删除
EXTRA_JS='
const fs = require("fs");
const path = require("path");
const { Client } = require("pg");
(async () => {
  const dir = "database/workflows";
  const seeds = new Set(
    fs
      .readdirSync(dir)
      .filter((file) => file.endsWith(".json"))
      .map((file) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")).code),
  );
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const { rows } = await client.query("select code, version, status from workflow_definitions order by code");
  await client.end();
  for (const row of rows) {
    if (!seeds.has(row.code)) console.log(`  ! ${row.code} v${row.version} (${row.status}) 已不在种子中（历史定义，未自动删除）`);
  }
})();
'
echo "--- 历史残留定义（仅提示） ---"
docker exec "$CID" node -e "$EXTRA_JS" || true

echo "=== [6/6] 路径迁移与目录校验 ==="
# 新镜像启动时会先执行 migrateProductPaths（见 Dockerfile CMD），再启动服务；这里只核对结果。
docker exec "$CID" node -e "
const { Client } = require('pg');
(async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const { rows } = await client.query(\"select split_part(logical_path,'/',1) root, count(*) from product_files group by 1 order by 2 desc\");
  await client.end();
  for (const row of rows) console.log('  ' + row.root + ': ' + row.count);
})();
"
PATHS_STATE="$(docker exec "$CID" node -e "
const { Client } = require('pg');
(async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const { rows } = await client.query(\"select count(*)::int c from product_files where logical_path is not null and split_part(logical_path,'/',1) not in ('input','ledger','output')\");
  await client.end();
  process.stdout.write(String(rows[0].c));
})();
")"
if [ "$PATHS_STATE" != "0" ]; then
  echo "✘ 仍有 ${PATHS_STATE} 个文件不在 input/ledger/output 下，迁移未完成，见容器启动日志"
  docker logs --tail=60 "$CID" | grep -E '\\[paths\\]|moved|merged|deleted|conflict' || true
  exit 1
fi
echo "✔ 全部文件都在 input / ledger / output 之下"

echo "=== 服务状态 ==="
docker inspect --format 'status={{.State.Status}} started={{.State.StartedAt}} image={{.Config.Image}}' "$CID"
echo "✔ 部署完成"
