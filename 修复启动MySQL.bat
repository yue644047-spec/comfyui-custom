@echo off
chcp 936 >nul
net session >nul 2>&1
if %errorlevel% neq 0 ( echo [错误] 请右键-以管理员身份运行 & pause & exit /b 1 )
setlocal
set "CFGDIR=C:\ProgramData\MySQL\MySQL Server 8.0"
set "BIN=C:\Program Files\MySQL\MySQL Server 8.0\bin"

echo ===== MySQL80 启动修复 =====

echo [1/3] 修正 my.ini（去掉 secure-file-priv，补建 Uploads 目录） ...
if not exist "%CFGDIR%\Uploads" mkdir "%CFGDIR%\Uploads"
powershell -NoProfile -Command "(Get-Content -LiteralPath '%CFGDIR%\my.ini' -Raw) -replace '(?m)^secure-file-priv=.*\r?\n','' | Set-Content -LiteralPath '%CFGDIR%\my.ini' -NoNewline -Encoding Default"

echo [2/3] 启动服务 MySQL80 ...
sc.exe query MySQL80 | findstr /i "RUNNING" >nul
if errorlevel 1 net start MySQL80
if errorlevel 1 (
  echo [失败] 服务未能启动，错误日志尾部：
  sc.exe query MySQL80
  for %%f in ("%CFGDIR%\Data\*.err") do (
    echo ---- %%f ----
    powershell -NoProfile -Command "Get-Content -LiteralPath '%%f' -Tail 25"
  )
) else (
  echo MySQL80 运行中
)

echo [3/3] 检查素材库 ...
"%BIN%\mysql.exe" -h 127.0.0.1 -P 3306 -u root -p123456 -N -B -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='comfyui_assets'" 2>nul
if errorlevel 1 ( echo 素材库不存在（可重跑 安装MySQL.bat 导入） ) else ( echo 素材库 comfyui_assets 存在 )
pause
