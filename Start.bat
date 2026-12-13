@echo off
rem Music Downloader - double-click to start. The first start sets everything up (a minute or two).
rem Keep this window open while you use the app; closing it stops the app.
setlocal
cd /d "%~dp0"
title Music Downloader

if exist ".venv\Scripts\python.exe" goto install
set "PY="
where py >nul 2>nul && set "PY=py -3"
if not defined PY (where python >nul 2>nul && set "PY=python")
if not defined PY goto nopython
%PY% -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul || goto nopython
echo Setting up - only the first time...
%PY% -m venv .venv || goto failed

:install
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -q -r requirements.txt || goto failed

set "MUSIC_LAUNCHER=1"
set "ARGS=%*"
:run
".venv\Scripts\python.exe" app.py %ARGS%
rem exit code 3 = "restart me" (after updating yt-dlp from the page)
if errorlevel 3 if not errorlevel 4 (
  set "ARGS=%* --no-browser --restarted"
  goto run
)
exit /b 0

:nopython
echo.
echo   Python 3.10 or newer is needed: https://www.python.org/downloads/
echo   In the installer, tick "Add python.exe to PATH", then double-click Start.bat again.
echo.
pause
exit /b 1

:failed
echo.
echo   Setup failed - see the messages above. Check the internet connection and try again.
echo.
pause
exit /b 1
