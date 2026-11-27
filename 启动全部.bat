@echo off
setlocal
cd /d "%~dp0"
if exist "%~dp0temp\startup.lock" (
  powershell -NoProfile -Command "if ((Test-Path '%~dp0temp\startup.lock') -and ((Get-Date) - (Get-Item '%~dp0temp\startup.lock').LastWriteTime -lt (New-TimeSpan -Minutes 5))) { exit 1 } else { exit 0 }"
  if errorlevel 1 (
    echo [提示] 5 分钟内启动过 启动全部.bat（temp\startup.lock），要重启请先运行 停止全部.bat
    pause
    exit /b 0
  )
)
if not exist "%~dp0temp" mkdir "%~dp0temp"
echo.> "%~dp0temp\startup.lock"
set "PY=%~dp0python_embeded\python.exe"
set "NEO4J_HOME=%~dp0neo4j-comfyui"
if not exist "%PY%" ( echo [错误] 未找到 %PY% & pause & exit /b 1 )

rem 本机局域网 IP（三个服务都只监听 127.0.0.1，此地址用于标识机器）
set "LANIP="
for /f "usebackq delims=" %%A in (`powershell -NoProfile -Command "$r = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Sort-Object RouteMetric, ifIndex | Select-Object -First 1; if ($r) { (Get-NetIPAddress -InterfaceIndex $r.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Select-Object -First 1).IPAddress }"`) do set "LANIP=%%A"
if not defined LANIP set "LANIP=127.0.0.1"

rem ---- MySQL（便携版优先：comfyui\mysql8 或同级 tool\mysql8）----
powershell -NoProfile -Command "exit [int][bool](Get-NetTCPConnection -LocalPort 3306 -State Listen -ErrorAction SilentlyContinue)"
if errorlevel 1 (
  echo MySQL: 已在运行  127.0.0.1:3306
  rem 便携版和安装版各有一份 datadir；只探端口不辨身份的话，换机后连到另一份库会像「素材库全空」
  for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "$c=Get-NetTCPConnection -LocalPort 3306 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { (Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue).Path }"`) do echo MySQL: 进程 %%P
  echo MySQL: 便携版数据目录 %~dp0mysql8\data 或 %~dp0..\tool\mysql8\data；安装版是 C:\ProgramData\MySQL\MySQL Server 8.0\Data
  goto mysql_done
)
set "MYSQLROOT=%~dp0mysql8"
if not exist "%MYSQLROOT%\server\bin\mysqld.exe" set "MYSQLROOT=%~dp0..\tool\mysql8"
set "MB=%MYSQLROOT%\server\bin\"
if not exist "%MB%mysqld.exe" (
  echo MySQL: 未找到便携版 mysql8（comfyui\mysql8 或 tool\mysql8），跳过
  goto mysql_done
)
if exist "%MYSQLROOT%\vcredist\VC_redist.x64.exe" "%MYSQLROOT%\vcredist\VC_redist.x64.exe" /install /quiet /norestart
if not exist "%MYSQLROOT%\data" (
  echo MySQL: 首次运行，初始化数据目录（约 10-30 秒）...
  "%MB%mysqld.exe" --no-defaults --initialize-insecure --basedir="%MYSQLROOT%\server" --datadir="%MYSQLROOT%\data" --console
  if errorlevel 1 ( echo MySQL: 初始化失败，详见上方输出 & goto mysql_done )
)
start "MySQL 便携服务（日志 mysql.log）请勿关闭" /min cmd /c ""%MB%mysqld.exe" --no-defaults --basedir="%MYSQLROOT%\server" --datadir="%MYSQLROOT%\data" --port=3306 --bind-address=127.0.0.1 --default_authentication_plugin=mysql_native_password --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci --lower_case_table_names=1 > "%~dp0mysql.log" 2>&1"
echo MySQL: 启动中  127.0.0.1:3306  数据目录 %MYSQLROOT%\data  日志 mysql.log
powershell -NoProfile -Command "$ok=$false; foreach ($i in 1..60) { if (Get-NetTCPConnection -LocalPort 3306 -State Listen -ErrorAction SilentlyContinue) { $ok=$true; break }; Start-Sleep -Seconds 1 }; if ($ok) { Write-Host 'MySQL: 就绪' } else { Write-Host 'MySQL: 60 秒内未就绪，请看 mysql.log' }"
"%MB%mysql.exe" -h 127.0.0.1 -P 3306 -u root -p123456 -N -B -e "SELECT 1" >nul 2>&1
if errorlevel 1 (
  "%MB%mysql.exe" -h 127.0.0.1 -P 3306 -u root -N -B -e "SELECT 1" >nul 2>&1
  if not errorlevel 1 (
    "%MB%mysql.exe" -h 127.0.0.1 -P 3306 -u root -e "ALTER USER 'root'@'localhost' IDENTIFIED WITH mysql_native_password BY '123456'; FLUSH PRIVILEGES;" >nul 2>&1
    echo MySQL: root 密码已设为 123456
  )
)
"%MB%mysql.exe" -h 127.0.0.1 -P 3306 -u root -p123456 -N -B -e "SHOW DATABASES LIKE 'comfyui_assets'" 2>nul | findstr /c:"comfyui_assets" >nul
if errorlevel 1 (
  "%MB%mysql.exe" -h 127.0.0.1 -P 3306 -u root -p123456 -e "CREATE DATABASE IF NOT EXISTS comfyui_assets CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
  "%MB%mysql.exe" -h 127.0.0.1 -P 3306 -u root -p123456 --default-character-set=utf8mb4 comfyui_assets < "%MYSQLROOT%\comfyui_assets.sql" 2>nul
  if errorlevel 1 ( echo MySQL: 素材库导入失败，导演台会自动建表，可稍后重导 ) else ( echo MySQL: 素材库 comfyui_assets 已导入 )
) else (
  echo MySQL: 素材库 comfyui_assets 已存在
)
:mysql_done
rem ---- Neo4j ----
powershell -NoProfile -Command "exit [int][bool](Get-NetTCPConnection -LocalPort 7690 -State Listen -ErrorAction SilentlyContinue)"
if errorlevel 1 (
  echo Neo4j: 已在运行  bolt://127.0.0.1:7690
  goto neo4j_done
)
sc.exe query neo4j-comfyui >nul 2>&1
if not errorlevel 1 (
  sc.exe start neo4j-comfyui >nul 2>&1
  echo Neo4j: 服务 neo4j-comfyui 启动中  bolt://127.0.0.1:7690
  goto neo4j_done
)
start "neo4j-comfyui" /min cmd /c "set JAVA_HOME=%NEO4J_HOME%\jdk && set NEO4J_CONF=%NEO4J_HOME%\conf && "%NEO4J_HOME%\bin\neo4j.bat" console"
echo Neo4j: console 模式启动  bolt://127.0.0.1:7690
:neo4j_done

rem ---- Ollama（优先使用便携迁移包 ollama-portable，其次本机安装）----
powershell -NoProfile -Command "exit [int][bool](Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue)"
if errorlevel 1 (
  echo Ollama: 已在运行  http://127.0.0.1:11434
  goto ollama_done
)
set "OLLAMA_EXE="
if exist "%~dp0ollama-portable\ollama\ollama.exe" (
  set "OLLAMA_EXE=%~dp0ollama-portable\ollama\ollama.exe"
  if not defined OLLAMA_MODELS if exist "%~dp0ollama-portable\models" set "OLLAMA_MODELS=%~dp0ollama-portable\models"
)
if not defined OLLAMA_EXE if exist "%~dp0..\ollama-portable\ollama\ollama.exe" (
  set "OLLAMA_EXE=%~dp0..\ollama-portable\ollama\ollama.exe"
  if not defined OLLAMA_MODELS if exist "%~dp0..\ollama-portable\models" set "OLLAMA_MODELS=%~dp0..\ollama-portable\models"
)
if not defined OLLAMA_EXE if exist "%LOCALAPPDATA%\Programs\Ollama\ollama.exe" set "OLLAMA_EXE=%LOCALAPPDATA%\Programs\Ollama\ollama.exe"
if not defined OLLAMA_EXE if exist "%ProgramFiles%\Ollama\ollama.exe" set "OLLAMA_EXE=%ProgramFiles%\Ollama\ollama.exe"
if not defined OLLAMA_MODELS if exist "E:\fromD\model" set "OLLAMA_MODELS=E:\fromD\model"
if not defined OLLAMA_MODELS set "OLLAMA_MODELS=%USERPROFILE%\.ollama\models"
if not defined OLLAMA_EXE (
  echo Ollama: 本机没装也没有便携版，跳过（素材匹配、AI 拆分镜会走规则回退）
  echo         Ollama 在另一台电脑上时，改 web\.env 这一行指向它：
  echo            OLLAMA_URL=http://那台电脑的IP:11434
  echo         那台电脑还要允许外部访问：set OLLAMA_HOST=0.0.0.0:11434 后重启 Ollama
  goto ollama_done
)
start "Ollama 服务（日志 ollama.log）请勿关闭" /min cmd /c "set OLLAMA_MODELS=%OLLAMA_MODELS% & "%OLLAMA_EXE%" serve > "%~dp0ollama.log" 2>&1"
echo Ollama: 启动中  http://127.0.0.1:11434  模型目录 %OLLAMA_MODELS%
:ollama_done

rem ---- ComfyUI ----
powershell -NoProfile -Command "$c = Get-NetTCPConnection -LocalPort 8188 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue; if ($p) { $newer = Get-ChildItem -Path '%~dp0' -Recurse -Filter '*.py' -File -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notlike '*\python_embeded\*' -and $_.LastWriteTime -gt $p.StartTime } | Select-Object -First 1; if ($newer) { Write-Host '注意: ComfyUI 运行中的代码早于磁盘最新修改，建议重启以加载最新代码' } } }; exit [int][bool]($c -ne $null)"
if errorlevel 1 (
  echo ComfyUI: 已在运行  http://127.0.0.1:8188
  goto comfyui_done
)
powershell -NoProfile -Command "$root = '%~dp0'; $py = Join-Path $root 'python_embeded\python.exe'; $out = Join-Path $root 'comfyui.out.log'; $errout = Join-Path $root 'comfyui.err.log'; Start-Process -FilePath $py -ArgumentList '-s','main.py','--disable-pinned-memory','--use-sage-attention','--verbose','INFO','comfyui.log' -WorkingDirectory $root -RedirectStandardOutput $out -RedirectStandardError $errout -WindowStyle Hidden"
echo ComfyUI: 启动中（后台无窗口）  http://127.0.0.1:8188  日志 comfyui.log / comfyui.out.log
:comfyui_done

rem ---- 导演台 ----
rem 启动前检查：若端口已被旧进程占用（运行代码早于磁盘最新代码），自动重启加载最新代码
powershell -NoProfile -Command "$root = '%~dp0'; $env:MYSQL_PASSWORD = '123456'; $app = Join-Path $root 'web\app.py'; $py = Join-Path $root 'python_embeded\python.exe'; $log = Join-Path $root 'director.log'; $errlog = Join-Path $root 'director.err.log'; $c = Get-NetTCPConnection -LocalPort 9081 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; $stale = $false; if ($c) { $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue; if ($p -and (Test-Path $app) -and $p.StartTime -lt (Get-Item $app).LastWriteTime) { $stale = $true; Write-Host '导演台: 检测到代码更新，自动重启...'; Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2 } else { Write-Host '导演台: 已在运行且代码最新  http://127.0.0.1:9081'; exit 0 } }; $env:FONT = ($root -replace '\\','/') + 'web/fonts/simhei.ttf'; Start-Process -FilePath $py -ArgumentList '-s','-u','web/app.py' -WorkingDirectory $root -RedirectStandardOutput $log -RedirectStandardError $errlog -WindowStyle Hidden; if ($stale) { Write-Host '导演台: 已用最新代码重启  http://127.0.0.1:9081  日志 director.log' } else { Write-Host '导演台: 启动中  http://127.0.0.1:9081  日志 director.log' }"
:director_done

echo.
echo 本机 IP  : %LANIP%   （三个服务都只监听本机 127.0.0.1，未开放局域网访问）
echo 提示: ComfyUI 与导演台都在后台无窗口运行，关闭本窗口不影响服务。ComfyUI 日志 comfyui.log，导演台日志 director.log。
echo 等待服务就绪（首次启动约 30-90 秒）...
powershell -NoProfile -Command "$ok1=$false; $ok2=$false; foreach ($i in 1..60) { if (-not $ok1) { try { $r=Invoke-WebRequest -Uri 'http://127.0.0.1:8188/system_stats' -UseBasicParsing -TimeoutSec 3; if ($r.StatusCode -eq 200) { $ok1=$true; Write-Host '[OK] ComfyUI ready  http://127.0.0.1:8188' } } catch {} }; if (-not $ok2) { try { $r=Invoke-WebRequest -Uri 'http://127.0.0.1:9081/api/status' -UseBasicParsing -TimeoutSec 3; if ($r.StatusCode -eq 200) { $ok2=$true; Write-Host '[OK] Director ready  http://127.0.0.1:9081' } } catch {} }; if ($ok1 -and $ok2) { break }; Start-Sleep -Seconds 2 }; if (-not $ok1) { Write-Host '[WARN] ComfyUI 未就绪，comfyui.err.log / comfyui.log 尾部:'; if (Test-Path 'comfyui.err.log') { Get-Content 'comfyui.err.log' -Tail 15 -ErrorAction SilentlyContinue }; if (Test-Path 'comfyui.log') { Get-Content 'comfyui.log' -Tail 15 -ErrorAction SilentlyContinue } }; if (-not $ok2) { Write-Host '[WARN] Director 未就绪，director.err.log 尾部:'; if (Test-Path 'director.err.log') { Get-Content 'director.err.log' -Tail 15 -ErrorAction SilentlyContinue } }"
powershell -NoProfile -Command "exit [int][bool](Get-NetTCPConnection -LocalPort 9081 -State Listen -ErrorAction SilentlyContinue)"
if errorlevel 1 (
  start "" http://127.0.0.1:9081
) else (
  echo [警告] 导演台没起来（9081 没监听），先不打开浏览器。看 director.err.log 末尾几行
)
set "BROWSER="
if not defined BROWSER if exist "C:\Program Files\Google\Chrome\Application\chrome.exe" set "BROWSER=C:\Program Files\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe" set "BROWSER=C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe" set "BROWSER=%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "%LOCALAPPDATA%\ComfyUIPortableBrowser\chrome-win64\chrome.exe" set "BROWSER=%LOCALAPPDATA%\ComfyUIPortableBrowser\chrome-win64\chrome.exe"
if not defined BROWSER if exist "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" set "BROWSER=C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
if not defined BROWSER if exist "C:\Program Files\Microsoft\Edge\Application\msedge.exe" set "BROWSER=C:\Program Files\Microsoft\Edge\Application\msedge.exe"
rem 内置便携浏览器放最后：只有本机没有任何浏览器时才用它
if not defined BROWSER if exist "%~dp0chrome-win64\chrome.exe" set "BROWSER=%~dp0chrome-win64\chrome.exe"
if defined BROWSER start "" "%BROWSER%" --user-data-dir="%~dp0comfyui_browser" --no-first-run --new-window http://127.0.0.1:8188
echo.
echo ===== 启动完成 =====
echo 导演台  http://127.0.0.1:9081
echo ComfyUI http://127.0.0.1:8188
echo 浏览器已打开。关闭本窗口不影响后台服务；停止请双击 停止全部.bat
del "%~dp0temp\startup.lock" >nul 2>&1
pause
