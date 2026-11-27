@echo off
cd /d %~dp0..
set "ROOT=%~dp0.."
set "PY=%ROOT%\python_embeded\python.exe"
set "PORT=8188"

powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort %PORT% -State Listen -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }" >nul 2>nul
if not errorlevel 1 (
  echo ComfyUI already running on port %PORT%.
  exit /b 0
)

if not exist "%PY%" (
  echo [ERROR] python not found: %PY%
  exit /b 1
)

echo Starting ComfyUI on port %PORT% ...
powershell -NoProfile -Command "Start-Process -FilePath '%PY%' -ArgumentList '-s','main.py','--disable-pinned-memory','--use-sage-attention','--verbose','INFO','comfyui.log' -WorkingDirectory '%ROOT%' -RedirectStandardOutput '%ROOT%\comfyui.out.log' -RedirectStandardError '%ROOT%\comfyui.err.log' -WindowStyle Hidden"

echo Waiting for port %PORT% ...
powershell -NoProfile -Command "for ($i=0; $i -lt 240; $i++) { if (Get-NetTCPConnection -LocalPort %PORT% -State Listen -ErrorAction SilentlyContinue) { exit 0 }; Start-Sleep -Milliseconds 500 }; exit 1" >nul 2>nul
if errorlevel 1 (
  echo [WARN] ComfyUI did not open port %PORT% within 120 seconds. See comfyui.out.log
  exit /b 1
)
echo ComfyUI is ready: http://127.0.0.1:%PORT%
echo Note: the first generation also loads models, so the first image is slow.