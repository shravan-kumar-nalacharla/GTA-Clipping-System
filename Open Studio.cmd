@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
    echo Install GTA Clipping Studio using the Windows steps in README.md.
    pause
    exit /b 1
)
where ffmpeg >nul 2>nul
if errorlevel 1 if exist "C:\ffmpeg\bin\ffmpeg.exe" set "PATH=C:\ffmpeg\bin;%PATH%"
".venv\Scripts\python.exe" -m studio %*
if errorlevel 1 pause
