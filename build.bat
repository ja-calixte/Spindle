@echo off
setlocal
cd /d "%~dp0"
title Building Spindle

echo.
echo  [1/4] Installing the latest yt-dlp, pywebview and PyInstaller...
py -m pip install --upgrade --disable-pip-version-check -r requirements.txt pyinstaller
if errorlevel 1 goto :fail

echo.
echo  [2/4] Building Spindle.exe (this takes a minute or two)...
py -m PyInstaller --noconfirm --clean --onefile --windowed ^
  --name "Spindle" ^
  --icon "assets\icon.ico" ^
  --add-data "ui;ui" ^
  --collect-submodules yt_dlp ^
  --collect-data yt_dlp_ejs ^
  spindle.py
if errorlevel 1 goto :fail

echo.
echo  [3/4] Writing the third-party license file...
py tools\third_party_licenses.py "dist\THIRD_PARTY_LICENSES.txt"
if errorlevel 1 goto :fail

echo.
echo  [4/4] Cleaning up...
rem A fresh build already has the newest yt-dlp, so drop any older in-app update.
if exist "%LOCALAPPDATA%\Spindle\lib" rmdir /s /q "%LOCALAPPDATA%\Spindle\lib"

echo.
echo  Done! Your app is at: %~dp0dist\Spindle.exe
echo  Tip: on first launch the Home page offers to install ffmpeg and the
echo       YouTube helper (Deno) with one click each.
echo  Publishing a release? Upload Spindle.exe and THIRD_PARTY_LICENSES.txt
echo       from the dist folder together.
echo.
pause
exit /b 0

:fail
echo.
echo  Something went wrong. Scroll up to read the error.
pause
exit /b 1
