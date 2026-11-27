@echo off
del "%~dp0temp\startup.lock" >nul 2>&1
powershell -NoProfile -Command "foreach ($p in 8188,9081) { Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue } }"
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'python.exe' -and $_.CommandLine -match 'D:.app.comfyui.(main|web.app).py' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
echo ComfyUI 与导播台已停止
sc.exe stop neo4j-comfyui >nul 2>&1 && echo Neo4j 服务已停止 || echo Neo4j 服务未安装，跳过
taskkill /FI "WINDOWTITLE eq neo4j-comfyui*" /T /F >nul 2>&1
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'mysqld.exe' -and $_.CommandLine -like '*mysql8\server\bin\mysqld.exe*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
powershell -NoProfile -Command "$c = Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue; if ($p -and $p.ProcessName -eq 'ollama') { Stop-Process -Id $p.Id -Force; Write-Host 'Ollama 已停止' } else { Write-Host '11434 端口被其它程序占用，未处理' } } else { Write-Host 'Ollama 未运行' }"
pause
