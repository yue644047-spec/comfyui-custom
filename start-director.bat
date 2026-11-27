@echo off
setlocal
cd /d "%~dp0"
set "PORT=9081"

rem Open the director console: start web/app.py if it is not running, then open the browser.
rem ASCII only on purpose - cmd uses the ANSI code page and would garble UTF-8 text.
rem If the port is held but web\app.py is newer than that process, kill it and fall through
rem to the start branch. Python never hot-reloads, so the old check order meant: edit code,
rem double-click this bat, see nothing change. That cost a whole debugging round.
powershell -NoProfile -Command "$app = Join-Path '%~dp0' 'web\app.py'; $c = Get-NetTCPConnection -LocalPort %PORT% -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if (-not $c) { exit 1 }; $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue; if ($p -and (Test-Path $app) -and ((Get-Item $app).LastWriteTime -gt $p.StartTime)) { Write-Host 'code changed, stopping old process ...'; Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2; exit 1 }; exit 0"
if not errorlevel 1 goto open

echo Director is not running, starting it ...
powershell -NoProfile -Command "$root = '%~dp0'; $app = Join-Path $root 'web\app.py'; $py = Join-Path $root 'python_embeded\python.exe'; if (-not (Test-Path $py)) { Write-Host 'python_embeded\python.exe not found'; exit 1 }; if (-not (Test-Path $app)) { Write-Host 'web\app.py not found'; exit 1 }; $log = Join-Path $root 'director.log'; $err = Join-Path $root 'director.err.log'; $env:MYSQL_PASSWORD = '123456'; foreach ($n in 'http_proxy','https_proxy','all_proxy','no_proxy') { Remove-Item \"Env:$n\" -ErrorAction SilentlyContinue }; $env:FONT = ($root -replace '\\','/') + 'web/fonts/simhei.ttf'; $c = Get-NetTCPConnection -LocalPort %PORT% -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue; if ($p -and $p.StartTime -lt (Get-Item $app).LastWriteTime) { Write-Host 'code changed, restarting old process ...'; Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2 } }; Start-Process -FilePath $py -ArgumentList '-s','-u','web/app.py' -WorkingDirectory $root -RedirectStandardOutput $log -RedirectStandardError $err -WindowStyle Hidden"
if errorlevel 1 ( echo Failed to start, see director.err.log & pause & exit /b 1 )

echo Waiting for http://127.0.0.1:%PORT%/ ...
powershell -NoProfile -Command "$ok = $false; foreach ($i in 1..45) { try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:%PORT%/api/status' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { $ok = $true; break } } catch {}; Start-Sleep -Milliseconds 700 }; if (-not $ok) { Write-Host 'Timed out, see director.err.log'; exit 1 }"
if errorlevel 1 pause

:open
if "%SKIP_BROWSER%"=="1" exit /b 0
start "" http://127.0.0.1:%PORT%/
exit /b 0
