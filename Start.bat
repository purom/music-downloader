@echo off
rem Music Downloader for Windows: double-click to start.
rem  - First start: if Python 3.11 to 3.15 isn't installed, installs Python 3.14 for your user account
rem    (from python.org, no admin rights), then yt-dlp, Deno and ffmpeg into a private .venv folder.
rem  - Later starts take a few seconds. The libraries are updated once a day, so yt-dlp keeps up with YouTube.
rem Keep this window open while you use the app: closing it stops the app.
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0" || goto notunzipped
title Music Downloader

set "PY_VER=3.14.11"
set "PY_URL=https://www.python.org/ftp/python/%PY_VER%/python-%PY_VER%-amd64.exe"
set "VPY=.venv\Scripts\python.exe"
set "PROBE_OUT=%TEMP%\music-downloader-python.txt"
rem A usable Python: 3.11 to 3.15 (yt-dlp needs 3.11+; newer versions may lack ready-made builds of some
rem libraries at first), 64-bit, the regular build. It prints its version, which this script shows.
set "PROBE=import sys, struct, venv; print('.'.join(map(str, sys.version_info[:3]))); raise SystemExit(0 if (3, 11) <= sys.version_info[:2] <= (3, 15) and struct.calcsize('P') == 8 and getattr(sys, '_is_gil_enabled', lambda: True)() else 1)"

echo.
echo   Music Downloader
echo   ----------------
if not exist "app.py" goto notunzipped
if not exist "requirements.txt" goto notunzipped

rem ---------- 1. Python ----------
set "FOUND="
set "FRESH="
set "RETRIED="
if exist "%VPY%" call :probe "%VPY%"
if defined FOUND goto venv_ok
if exist ".venv" (
  echo   The app's Python environment in .venv no longer works - making a new one.
  rmdir /s /q ".venv"
)
for %%V in (3.14 3.13 3.15 3.12 3.11) do if not defined FOUND call :probe py -%%V
if not defined FOUND call :probe python
for %%V in (314 313 315 312 311) do if not defined FOUND call :probe "%LOCALAPPDATA%\Programs\Python\Python%%V\python.exe"
for %%V in (314 313 315 312 311) do if not defined FOUND call :probe "%ProgramFiles%\Python%%V\python.exe"
if not defined FOUND call :install_python
if not defined FOUND goto nopython
set /p PYVER=<"%PROBE_OUT%"
echo   Python %PYVER% - making a private environment for the app in .venv
call %FOUND% -m venv .venv <nul
if not "%ERRORLEVEL%"=="0" goto venvfailed
if not exist "%VPY%" goto venvfailed
set "FRESH=1"
goto libs

:venv_ok
set /p PYVER=<"%PROBE_OUT%"
echo   Python %PYVER%

rem ---------- 2. Libraries: on the first start, when requirements.txt changes, and once a day ----------
:libs
if not exist ".venv\stamp" set "FRESH=1"
>".venv\stamp.new" echo(%DATE%
>>".venv\stamp.new" type requirements.txt
fc /b ".venv\stamp.new" ".venv\stamp" >nul 2>nul
if "%ERRORLEVEL%"=="0" goto libs_check
if defined FRESH goto libs_first
echo   Checking for library updates - once a day...
"%VPY%" -m pip install -q --disable-pip-version-check --no-warn-script-location --upgrade -r requirements.txt <nul
if "%ERRORLEVEL%"=="0" goto libs_done
echo   Couldn't check for updates - no internet? Starting with the libraries already installed.
goto libs_check

:libs_first
echo   Installing the libraries: yt-dlp, Deno and ffmpeg. The first time takes a minute or two...
echo.
"%VPY%" -m pip install -q --disable-pip-version-check --upgrade pip <nul
"%VPY%" -m pip install --disable-pip-version-check --no-warn-script-location --upgrade -r requirements.txt <nul
if not "%ERRORLEVEL%"=="0" goto libsfailed
echo.

:libs_done
move /y ".venv\stamp.new" ".venv\stamp" >nul

:libs_check
"%VPY%" -c "import yt_dlp, imageio_ffmpeg" <nul >nul 2>nul
if "%ERRORLEVEL%"=="0" goto launch
if defined RETRIED goto libsfailed
set "RETRIED=1"
del ".venv\stamp" >nul 2>nul
goto libs_first

rem ---------- 3. Start ----------
:launch
set "MUSIC_LAUNCHER=1"
rem Deno from pip lives in .venv\Scripts; yt-dlp looks for it on PATH
set "PATH=%CD%\.venv\Scripts;%PATH%"
set "ARGS=%*"
echo   Starting the app - the page opens in your browser.
echo   Keep this window open while you use it: closing the window stops the app.
echo.
:run
"%VPY%" app.py %ARGS%
set "RC=%ERRORLEVEL%"
rem exit code 3 = "restart me", after updating yt-dlp from the page
if "%RC%"=="3" goto restart
popd
if "%RC%"=="0" exit /b 0
echo.
echo   The app stopped with an error, code %RC% - see the messages above.
echo.
pause
exit /b %RC%

:restart
set "ARGS=%* --no-browser --restarted"
goto run

rem ---------- helpers ----------
:probe
rem Usable Python? Sets FOUND to the command that runs it. Input comes from nul, so nothing can wait for a key;
rem "call" also handles .bat shims such as pyenv-win's python.bat (without it, this script would end there).
call %* -c "%PROBE%" <nul >"%PROBE_OUT%" 2>nul
if not "%ERRORLEVEL%"=="0" exit /b 1
set "FOUND=%*"
exit /b 0

:install_python
echo.
echo   No Python 3.11 to 3.15 found. Installing Python %PY_VER% for your user account
echo   from python.org: about 30 MB, no admin rights needed. This happens only once.
echo.
set "PY_EXE=%TEMP%\python-%PY_VER%-amd64.exe"
set "GOT="
curl.exe -fL --retry 2 --progress-bar -o "%PY_EXE%" "%PY_URL%" && set "GOT=1"
if not defined GOT powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference = 'SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -UseBasicParsing -Uri $env:PY_URL -OutFile $env:PY_EXE" && set "GOT=1"
if not defined GOT goto install_python_nodownload
rem run the installer only if it's signed by the Python Software Foundation
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s = Get-AuthenticodeSignature -LiteralPath $env:PY_EXE; if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notlike '*Python Software Foundation*') { exit 1 }"
if not "%ERRORLEVEL%"=="0" goto install_python_unsigned
echo   Installing Python %PY_VER% - a progress window opens for a minute...
start "" /wait "%PY_EXE%" /passive InstallAllUsers=0 PrependPath=0 Include_launcher=0 Include_test=0 Include_doc=0 Shortcuts=0
set "RC=%ERRORLEVEL%"
del "%PY_EXE%" >nul 2>nul
if "%RC%"=="3010" set "RC=0"
if not "%RC%"=="0" goto install_python_failed
call :probe "%LOCALAPPDATA%\Programs\Python\Python314\python.exe"
exit /b 0

:install_python_nodownload
echo   Couldn't download the Python installer.
del "%PY_EXE%" >nul 2>nul
exit /b 1

:install_python_unsigned
echo   The downloaded installer isn't signed by the Python Software Foundation, so it wasn't run.
del "%PY_EXE%" >nul 2>nul
exit /b 1

:install_python_failed
echo   The Python installer stopped with code %RC%.
exit /b 1

rem ---------- problems ----------
:notunzipped
echo.
echo   Start.bat needs the rest of the app next to it, and app.py isn't here.
echo   If you opened Start.bat from inside the zip, extract the whole zip first:
echo   right-click it, Extract All, then double-click Start.bat in the extracted folder.
echo.
pause
exit /b 1

:nopython
echo.
echo   Python couldn't be installed automatically.
echo   Install Python %PY_VER% from https://www.python.org/downloads/release/python-31411/
echo   then double-click Start.bat again.
echo.
pause
popd
exit /b 1

:venvfailed
echo.
echo   Couldn't make the app's Python environment in .venv - see the messages above.
echo   If this folder is somewhere synced or protected, move it to a normal folder such as Documents and try again.
echo.
pause
popd
exit /b 1

:libsfailed
echo.
echo   Couldn't install the libraries - see the messages above.
echo   Check the internet connection, then double-click Start.bat again.
echo.
pause
popd
exit /b 1
