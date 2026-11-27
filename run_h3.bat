@echo off
chcp 65001 >nul
cd /d "%~dp0"
"%~dp0python_embeded\python.exe" -s main.py --disable-pinned-memory --use-sage-attention > comfyui.log 2>&1
pause
