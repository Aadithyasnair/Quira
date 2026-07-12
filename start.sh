#!/usr/bin/env bash
# ══════════════════════════════════════════════════════════════
#  Quira Launcher — Mac & Linux
#  Double-click in Finder/Files, or run: bash start.sh
#  Everything stays inside this folder (venv is local).
# ══════════════════════════════════════════════════════════════

set -euo pipefail

# Resolve the directory this script lives in (handles symlinks)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV="$SCRIPT_DIR/venv"
PYTHON="$VENV/bin/python3"
SERVER="$SCRIPT_DIR/server.py"

# ── Colour helpers ────────────────────────────────────────────
GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'

echo "  ╔══════════════════════════════════════╗"
echo "  ║             Quira  Server            ║"
echo "  ╚══════════════════════════════════════╝"

# ── Auto-setup venv on first run ─────────────────────────────
if [ ! -f "$PYTHON" ]; then
  echo -e "  ${YELLOW}First run — setting up virtual environment…${NC}"

  # Prefer python3, fall back to python
  PY_BIN=""
  for candidate in python3 python3.12 python3.11 python3.10 python3.9 python; do
    if command -v "$candidate" &>/dev/null; then
      PY_BIN="$candidate"
      break
    fi
  done

  if [ -z "$PY_BIN" ]; then
    echo -e "  ${RED}[ERROR] Python 3 not found.${NC}"
    echo "  Install it from https://python.org (Mac: brew install python)"
    read -rp "  Press Enter to exit…"
    exit 1
  fi

  "$PY_BIN" -m venv "$VENV"
  "$PYTHON" -m pip install --upgrade pip --quiet
  echo -e "  ${GREEN}Setup complete!${NC}"
fi

echo -e "  ${GREEN}✓${NC} venv  : $VENV"
echo -e "  ${GREEN}✓${NC} URL   : http://127.0.0.1:8765"
echo    "  Press Ctrl+C to stop."
echo ""

exec "$PYTHON" "$SERVER"
