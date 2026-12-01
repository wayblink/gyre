#!/usr/bin/env bash
#
# 文件库路径迁移工具（云上）。
#
# 背景：产品文件的目录从「一堆平铺的根目录」换成三根结构（input/ · ledger/ · output/）。
# 迁移会把生效数据搬到新路径，退役产物与重复副本直接删除（没有 archive 根）。新代码只认新路径，
# 所以数据必须先就位——否则继承链会静默从零开始，表现为「历史数据没了」。
#
# 本脚本在服务器上按「构建 → 停服 → 预演 → 迁移 → 启动 → 校验」的顺序执行。目标路径被占用时：
# 内容相同则合并（引用改指规范行、删除副本）；占用者是冷启动种子则让真实文件接管；两者都是真实
# 文件且内容不同则**中止**并列出，由人工决定。
#
# 用法：
#   ./scripts/migrate-paths.sh --dry-run     # 只预演并打印清单（默认）
#   ./scripts/migrate-paths.sh --apply       # 停服 → 迁移 → 启动 → 校验
#   ./scripts/migrate-paths.sh --apply --keep-running   # 不停服（仅当确认没有月度任务在跑）
#
# 前置：镜像里要带迁移脚本，所以先构建（脚本默认会构建，--no-build 可跳过）。

set -euo pipefail

PROJECT_DIR="${PROJECT_DIR:-/root/workspace/code/gyre}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
SERVICE_NAME="${SERVICE_NAME:-app}"
DB_SERVICE="${DB_SERVICE:-postgres}"
MIGRATE_SCRIPT="dist/src/server/tools/migrateProductPaths.js"
PG_USER="${PG_USER:-captable}"
PG_DB="${PG_DB:-captable}"
RUN_NAME="${RUN_NAME:-gyre-path-migration}"
# 校验继承链时用的月份；默认当前月（"最近一份更早的快照"就是下个月运行会读到的那份）。
CHECK_MONTH="${CHECK_MONTH:-$(date +%Y_%m)}"

MODE="dry-run"
DO_BUILD=true
KEEP_RUNNING=false
for arg in "$@"; do
  case "$arg" in
    --dry-run) MODE="dry-run" ;;
    --apply) MODE="apply" ;;
    --no-build) DO_BUILD=false ;;
    --keep-running) KEEP_RUNNING=true ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "✘ 未知参数：$arg（用 --help 看用法）"; exit 1 ;;
  esac
done

# compose 在解析文件时就会校验 AUTH_BOOTSTRAP_SECRET，缺了连 run 都起不来。
if [ -z "${AUTH_BOOTSTRAP_SECRET:-}" ] && ! grep -q '^AUTH_BOOTSTRAP_SECRET=' .env 2>/dev/null; then
  echo "✘ 未设置 AUTH_BOOTSTRAP_SECRET（导出环境变量，或在项目根目录 .env 里配置）"
  exit 1
fi

if docker compose version >/dev/null 2>&1; then
  DC="docker compose"
else
  DC="docker-compose"
fi

cd "$PROJECT_DIR"

echo "=== [1/6] 检查工作区 ==="
git log --oneline -1
if [ "$DO_BUILD" = true ]; then
  echo "=== [2/6] 构建镜像（迁移脚本随镜像发布） ==="
  $DC -f "$COMPOSE_FILE" build "$SERVICE_NAME"
else
  echo "=== [2/6] 跳过构建（--no-build） ==="
fi

if ! $DC -f "$COMPOSE_FILE" exec -T "$DB_SERVICE" pg_isready -U "$PG_USER" -d "$PG_DB" >/dev/null 2>&1; then
  echo "数据库未就绪，先启动依赖服务"
  $DC -f "$COMPOSE_FILE" up -d "$DB_SERVICE"
  for _ in $(seq 1 30); do
    $DC -f "$COMPOSE_FILE" exec -T "$DB_SERVICE" pg_isready -U "$PG_USER" -d "$PG_DB" >/dev/null 2>&1 && break
    sleep 2
  done
fi

run_migration() {
  # 一次性容器：与 app 同镜像、同数据卷、同网络，但不接端口也不启动应用。
  # 复用固定名字，避免 compose run 与 `container_name: gyre` 撞名；先在前面清理。
  docker rm -f "$RUN_NAME" >/dev/null 2>&1 || true
  local passthrough=()
  # 逃生开关要显式传进容器：compose run 只继承 compose 文件里的 environment。
  [ "${ALLOW_PATH_AUDIT_FAILURE:-}" = "1" ] && passthrough=(-e ALLOW_PATH_AUDIT_FAILURE=1)
  $DC -f "$COMPOSE_FILE" run --rm --no-deps -T --name "$RUN_NAME" \
    ${passthrough[@]+"${passthrough[@]}"} "$SERVICE_NAME" node "$MIGRATE_SCRIPT" "$@"
}

echo "=== [3/6] 预演（只读，不改任何数据） ==="
run_migration --dry-run | tee /tmp/gyre-path-migration-plan.log | tail -20
PLANNED=$(sed -n 's/.*\([0-9][0-9]*\) file(s) to process.*/\1/p' /tmp/gyre-path-migration-plan.log | head -1)

if [ "$MODE" = "dry-run" ]; then
  echo
  echo "预演完成：计划迁移 ${PLANNED} 个文件（完整清单见 /tmp/gyre-path-migration-plan.log）"
  echo "确认无误后执行：./scripts/migrate-paths.sh --apply"
  exit 0
fi

if [ "$KEEP_RUNNING" = false ]; then
  echo "=== [4/6] 停止应用（避免旧代码在迁移过程中读写旧路径） ==="
  $DC -f "$COMPOSE_FILE" stop "$SERVICE_NAME"
else
  echo "=== [4/6] 保持运行（--keep-running），请确认当前没有月度任务在跑 ==="
fi

echo "=== [5/6] 执行迁移（物理文件与元数据一起搬迁） ==="
set +e
run_migration | tee /tmp/gyre-path-migration-apply.log | tail -30
MIGRATE_STATUS=${PIPESTATUS[0]}
set -e
if [ "$MIGRATE_STATUS" -ne 0 ]; then
  echo
  if [ "$KEEP_RUNNING" = true ]; then $DC -f "$COMPOSE_FILE" stop "$SERVICE_NAME"; fi
  echo "✘ 迁移未通过自检，应用已停止。原因见上面的 move/done/audit 输出。"
  echo "  · 只是有几行不在 input/ledger/output 下（audit 列出）：在文件中心把它们移进正确目录，"
  echo "    或在确认它们是无关遗留文件后用 ALLOW_PATH_AUDIT_FAILURE=1 重跑本脚本。"
  echo "  · 其它错误：修好后直接重跑本脚本即可（脚本幂等，已迁移的文件会被跳过）。"
  echo "  完整日志：/tmp/gyre-path-migration-apply.log"
  exit 1
fi

echo "=== [6/6] 启动应用并校验 ==="
$DC -f "$COMPOSE_FILE" up -d "$SERVICE_NAME"
CID="$($DC -f "$COMPOSE_FILE" ps -q "$SERVICE_NAME")"
HEALTHY=false
for _ in $(seq 1 60); do
  if docker exec "$CID" node -e "fetch('http://127.0.0.1:60628/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" >/dev/null 2>&1; then
    HEALTHY=true
    break
  fi
  sleep 2
done
if [ "$HEALTHY" != true ]; then
  echo "✘ 应用启动后健康检查未通过，请查看日志"
  $DC -f "$COMPOSE_FILE" logs --tail=80 "$SERVICE_NAME"
  exit 1
fi
echo "health OK"

echo "--- 目录根（应只有 input / ledger / output）"
$DC -f "$COMPOSE_FILE" exec -T "$DB_SERVICE" psql -U "$PG_USER" -d "$PG_DB" -c \
  "select split_part(logical_path,'/',1) as root, count(*) from product_files group by 1 order by 2 desc;"

echo "--- 继承链查找（以 ${CHECK_MONTH} 为例：每条链都应命中更早的最近一份快照）"
CHAIN_OUTPUT="$($DC -f "$COMPOSE_FILE" exec -T "$DB_SERVICE" psql -U "$PG_USER" -d "$PG_DB" -t -c "
with chains(folder, name) as (values
  ('ledger/control-book','EQ_Control_Book_Base'),
  ('ledger/futu-exercises','Futu_Exercises_Base'),
  ('ledger/cancel-restore','Gyre_Therapeutics_Cancel_Restore_Base'),
  ('ledger/series-b','SeriesB_Control_Book_Base'),
  ('ledger/sold-shares','Futu_Sold_Shares_Base'),
  ('ledger/grant-record','Futu_Grants_Base'),
  ('ledger/grant-record','Shareworks_Grants_Base'),
  ('ledger/exercise-record','Futu_Exercises_Base'),
  ('ledger/exercise-record','Shareworks_Exec_Base'))
select c.name || ' -> ' || coalesce((
  select p.logical_path from product_files p
   where p.logical_path like c.folder || '/' || c.name || '\_%.xlsx'
     and p.logical_path < c.folder || '/' || c.name || '_${CHECK_MONTH}.xlsx'
   order by p.logical_path desc limit 1), '(无)')
from chains c;")"
printf '%s\n' "$CHAIN_OUTPUT"
if printf '%s\n' "$CHAIN_OUTPUT" | grep -q '(无)'; then
  echo "✘ 有继承链找不到更早的快照，请检查上表"
  exit 1
fi

echo "--- 迁移幂等性（应输出 0 file(s) to process）"
run_migration --dry-run > /tmp/gyre-path-migration-recheck.log
head -3 /tmp/gyre-path-migration-recheck.log
if ! grep -q '^\[dry-run\] 0 file(s) to process$' /tmp/gyre-path-migration-recheck.log; then
  echo "✘ 迁移复跑仍有待处理文件"
  exit 1
fi

echo "✔ 迁移完成"
