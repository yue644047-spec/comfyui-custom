@echo off
echo Stopping director server on ports 9081 and 9083 ...
powershell -NoProfile -Command "$ports = 9081,9083; foreach ($p in $ports) { $c = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue; if ($c) { Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue; Write-Host ('  stopped pid ' + $c.OwningProcess + ' on port ' + $p) } else { Write-Host ('  nothing listening on port ' + $p) } }"
echo.
echo Note: ComfyUI 8188, MySQL and Neo4j are not touched by this script.
pause