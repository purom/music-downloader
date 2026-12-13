#!/bin/sh
# Music Downloader for macOS / Linux:  ./start.sh   (the first start sets everything up)
cd "$(dirname "$0")" || exit 1
if [ ! -x .venv/bin/python ]; then
  PY=$(command -v python3 || command -v python) || { echo "Python 3.11+ is needed: https://www.python.org/downloads/"; exit 1; }
  "$PY" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)' || { echo "Python 3.11 or newer is needed (yt-dlp is dropping 3.10)."; exit 1; }
  echo "Setting up - only the first time..."
  "$PY" -m venv .venv || { echo "Could not make a virtual environment (on Debian / Ubuntu: sudo apt install python3-venv)."; exit 1; }
fi
.venv/bin/python -m pip install --disable-pip-version-check -q -r requirements.txt || exit 1
export MUSIC_LAUNCHER=1
.venv/bin/python app.py "$@"
# exit code 3 = "restart me" (after updating yt-dlp from the page)
while [ $? -eq 3 ]; do .venv/bin/python app.py "$@" --no-browser --restarted; done
