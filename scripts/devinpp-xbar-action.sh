#!/bin/bash
set -u
_src="$0"
while [ -L "$_src" ]; do
  _dir=$(CDPATH= cd -P -- "$(dirname -- "$_src")" && pwd)
  _src=$(readlink "$_src")
  case "$_src" in /*) ;; *) _src="$_dir/$_src" ;; esac
done
_repo_root=$(CDPATH= cd -- "$(dirname -- "$_src")/.." && pwd)
_ledger="${DEVINPP_LEDGER_DIR:-${DEVINPP_DATA_DIR:+$DEVINPP_DATA_DIR/ledger}}"
_ledger="${_ledger:-$_repo_root/.devinpp}"
_port=$(sed -n 's/.*"port":[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$_ledger/daemon.json" 2>/dev/null | head -n 1)
BASE="http://127.0.0.1:${_port:-${DEVINPP_PORT:-3426}}"
action="$1"
id="${2:-}"

confirm() {
  osascript -e "display dialog \"$1\" buttons {\"取消\",\"继续\"} default button \"继续\" cancel button \"取消\"" >/dev/null 2>&1 || exit 0
}
post_json() {
  curl -sS -m 8 -X POST "$1" -H 'content-type: application/json' -d "$2" >/dev/null
}

case "$action" in
  queue)
    post_json "$BASE/api/queue" "{\"sessionId\":\"$id\"}"
    ;;
  dispatch)
    confirm "立即恢复 $id？这会发送一次免费模型救援 prompt。"
    post_json "$BASE/api/queue" "{\"sessionId\":\"$id\"}"
    post_json "$BASE/api/queue/dispatch" "{\"sessionId\":\"$id\"}"
    ;;
  watch)
    confirm "接管 $id 会取消当前回合。确认继续？"
    curl -sS -m 15 -X POST "$BASE/api/watch?force=1&session=$id" >/dev/null
    ;;
  unwatch)
    curl -sS -m 8 -X POST "$BASE/api/unwatch?session=$id" >/dev/null
    ;;
  probe)
    confirm "探测限流会发送一次最小免费模型 prompt（OK）。确认继续？"
    post_json "$BASE/api/probe" '{"confirm":true}'
    ;;
  cancel-all)
    confirm "全部取消待跑恢复队列？已发送或正在发送的 prompt 不会撤回。"
    post_json "$BASE/api/queue/cancel" '{"all":true}'
    ;;
  policy-warn)
    post_json "$BASE/api/policy" '{"mode":"warn"}'
    ;;
  policy-enforce)
    post_json "$BASE/api/policy" '{"mode":"enforce"}'
    ;;
  *) exit 1 ;;
esac
