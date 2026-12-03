#!/usr/bin/env bash
# 프로젝트 로컬 venv 의 notebooklm CLI 를 실행한다.
# 로그인·상태 확인처럼 사람이 직접 돌리는 명령에 쓴다.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ -n "${NOTEBOOKLM_BIN:-}" ]]; then
  exec "$NOTEBOOKLM_BIN" "$@"
fi

if [[ -x "$DIR/.venv/bin/notebooklm" ]]; then
  exec "$DIR/.venv/bin/notebooklm" "$@"
fi

if command -v notebooklm >/dev/null 2>&1; then
  exec notebooklm "$@"
fi

echo "notebooklm CLI를 찾지 못했습니다." >&2
echo "  cd $DIR && uv venv .venv && uv pip install --python .venv/bin/python notebooklm-py" >&2
exit 127
