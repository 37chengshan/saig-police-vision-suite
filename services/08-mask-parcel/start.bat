@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  python -m venv .venv
)
.venv\Scripts\pip.exe install --quiet -r requirements.txt
set PORT=4308
echo [慧眼巡检] 启动离线服务: http://127.0.0.1:%PORT%
.venv\Scripts\python.exe app.py
