param(
  [Parameter(Mandatory=$true)][string]$Target
)
$ErrorActionPreference = "Stop"
$src = (Resolve-Path (Split-Path -Parent $MyInvocation.MyCommand.Path)).Path

$exclDirs = @(
  (Join-Path $src ".venv"),
  (Join-Path $src ".git"),
  (Join-Path $src "_build"),
  (Join-Path $src "temp"),
  (Join-Path $src "input"),
  (Join-Path $src "output"),
  # 迁移包只装「能跑起来的东西」：迁移快照、UI 检查截图、探针目录、随包浏览器与旧副本都不进
  (Join-Path $src "_deploy"),
  (Join-Path $src "_ui-check"),
  (Join-Path $src "_cnet_probe"),
  (Join-Path $src "chrome-win64"),
  (Join-Path $src "comfyui_browser"),
  (Join-Path $src "comfyui"),
  # 便携 Ollama 的模型是 37GB 级，单独成包；迁移包只带程序本体
  (Join-Path $src "ollama-portable\models")
)

# *.db 仍然排除：SQLite 带 WAL 跨机复制容易坏，素材索引请在目标机重建或另行导出。
# 模型目录是 junction（指向 E:\fromD\comfyui-models），/XJ 不跟随，否则 110GB 权重会被拷进包里
robocopy $src $Target /E /XJ /MT:16 /R:1 /W:1 /NFL /NDL /NJH /NP /XD $exclDirs __pycache__ .pytest_tmp_* _backup_cnet_* /XF *.log *.log.* *.zip *.mp4 *.pyc *.pyo *.db *.db.lock *.db-wal *.db-shm
"robocopy exit: $LASTEXITCODE  (0-7 = success, 8+ = failure)"
