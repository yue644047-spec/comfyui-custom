@echo off
cd /d "%~dp0"
echo ===== 环境验证 ======
echo [1/3] Python + torch + CUDA ...
"%~dp0python_embeded\python.exe" -s -c "import torch,sys; print('torch', torch.__version__, '| cuda', torch.version.cuda, '| 可用:', torch.cuda.is_available()); print('python', sys.version.split()[0])"
if errorlevel 1 ( echo [失败] torch 检查 & pause & exit /b 1 )
echo [2/3] Neo4j 7690 ...
powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort 7690 -State Listen -ErrorAction SilentlyContinue) { 'Neo4j 7690 已监听' } else { 'Neo4j 未运行 - 角色图功能不可用，不影响生成' }"
echo [3/3] ComfyUI 启动探测 - 在 8189 端口试启动并访问 /system_stats，约 30-60 秒 ...
powershell -NoProfile -Command "$p = Start-Process -FilePath '%~dp0python_embeded\python.exe' -ArgumentList '-s','main.py','--cpu','--port','8189','--disable-pinned-memory' -WorkingDirectory '%~dp0' -PassThru -WindowStyle Hidden; $ok = $false; foreach ($i in 1..60) { Start-Sleep -Seconds 2; try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:8189/system_stats' -UseBasicParsing -TimeoutSec 3; if ($r.StatusCode -eq 200) { $ok = $true; break } } catch {} }; if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }; if ($ok) { 'ComfyUI 启动正常' } else { 'ComfyUI 启动失败，请查看 comfyui.log'; exit 1 }"
if errorlevel 1 ( echo [失败] ComfyUI 启动探测 & pause & exit /b 1 )
echo.
echo ===== 全部通过 ===== 可执行 启动全部.bat
pause
