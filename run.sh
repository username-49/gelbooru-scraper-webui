#!/bin/sh
# Gelbooru Scraper launcher.
# Interpreter lookup order: $PYTHON, ./.venv/bin/python, python3, python.
# Arguments (e.g. --private / --public / --port N) are passed to app.py.
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1
if [ -n "$PYTHON" ]; then
  PY="$PYTHON"
elif [ -x "$DIR/.venv/bin/python" ]; then
  PY="$DIR/.venv/bin/python"
elif command -v python3 >/dev/null 2>&1; then
  PY="python3"
elif command -v python >/dev/null 2>&1; then
  PY="python"
else
  echo "Python 3 was not found. Install Python 3.10+ or set PYTHON=/path/to/python3." >&2
  exit 1
fi
echo $$ > "$DIR/server.pid"
exec "$PY" app.py "$@"
