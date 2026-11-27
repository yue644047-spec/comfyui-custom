@echo off
chcp 936 >nul
net session >nul 2>&1
if %errorlevel% neq 0 ( echo [错误] 请右键-以管理员身份运行 & pause & exit /b 1 )
setlocal
set "SRC=%~dp0mysql8\"
if not exist "%SRC%server" set "SRC=%~dp0"
set "BASEDIR=C:\Program Files\MySQL\MySQL Server 8.0"
set "CFGDIR=C:\ProgramData\MySQL\MySQL Server 8.0"
set "DATADIR=%CFGDIR%\Data"
set "BIN=%BASEDIR%\bin"

echo ===== MySQL 8.0.13 离线安装（root 密码 123456，素材库 comfyui_assets） =====

echo [1/5] 复制 MySQL 程序 ...
if not exist "%BIN%\mysqld.exe" (
  robocopy "%SRC%server" "%BASEDIR%" /E /MT:16 /NFL /NDL /NJH /NJS /NP /R:2 /W:2
  if errorlevel 8 ( echo [错误] 复制失败 & pause & exit /b 1 )
)

echo [2/5] 安装 VC++ 运行库 ...
if exist "%SRC%vcredist\VC_redist.x64.exe" "%SRC%vcredist\VC_redist.x64.exe" /install /quiet /norestart

echo [3/5] 初始化数据目录 ...
if not exist "%DATADIR%" (
  if not exist "%CFGDIR%" mkdir "%CFGDIR%"
  copy /y "%SRC%my.ini" "%CFGDIR%\my.ini" >nul
  "%BIN%\mysqld.exe" --defaults-file="%CFGDIR%\my.ini" --initialize-insecure --console
  if errorlevel 1 ( echo [错误] 初始化失败 & pause & exit /b 1 )
)

echo [4/5] 安装并启动服务 MySQL80 ...
sc.exe query MySQL80 >nul 2>&1
if errorlevel 1 "%BIN%\mysqld.exe" --install MySQL80 --defaults-file="%CFGDIR%\my.ini"
sc.exe config MySQL80 start= auto >nul
sc.exe query MySQL80 | findstr /i "RUNNING" >nul
if errorlevel 1 (
  net start MySQL80 >nul 2>&1
  if errorlevel 1 ( echo [错误] 服务启动失败 & pause & exit /b 1 )
) else (
  echo MySQL80 已在运行
)

echo [5/5] 设置 root 密码并导入素材库 ...
"%BIN%\mysql.exe" -h 127.0.0.1 -P 3306 -u root -e "ALTER USER 'root'@'localhost' IDENTIFIED WITH mysql_native_password BY '123456'; FLUSH PRIVILEGES;" >nul 2>&1
if errorlevel 1 "%BIN%\mysql.exe" -h 127.0.0.1 -P 3306 -u root -p123456 -e "ALTER USER 'root'@'localhost' IDENTIFIED WITH mysql_native_password BY '123456'; FLUSH PRIVILEGES;" >nul 2>&1
if errorlevel 1 ( echo [错误] 设置密码失败 & pause & exit /b 1 )
"%BIN%\mysql.exe" -h 127.0.0.1 -P 3306 -u root -p123456 -e "SELECT COUNT(*) FROM comfyui_assets.assets" >nul 2>&1
if errorlevel 1 (
  "%BIN%\mysql.exe" -h 127.0.0.1 -P 3306 -u root -p123456 -e "CREATE DATABASE IF NOT EXISTS comfyui_assets CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
  "%BIN%\mysql.exe" -h 127.0.0.1 -P 3306 -u root -p123456 --default-character-set=utf8mb4 comfyui_assets < "%SRC%comfyui_assets.sql"
  if errorlevel 1 ( echo [警告] 素材库导入失败，可稍后手动导入 & pause & exit /b 1 )
  echo 素材库 comfyui_assets 已导入
) else (
  echo 素材库 comfyui_assets 已存在，跳过导入
)

echo ===== 完成：MySQL80 服务运行中，root/123456，库 comfyui_assets 就绪 =====
pause
