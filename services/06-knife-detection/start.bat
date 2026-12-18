@echo off
chcp 65001 >nul
cd /d "%~dp0"
set PORT=3046
if not exist .venv\Scripts\python.exe (
  echo [1/3] 正在创建 Python 虚拟环境并安装依赖...
  python -m venv .venv
  .venv\Scripts\python.exe -m pip install --upgrade pip
  .venv\Scripts\python.exe -m pip install -r requirements.txt
)
echo [2/3] 正在校验本地模型权重...
if not exist models\dfine_nano_knife\model.safetensors (
  echo [ERROR] 缺少 models\dfine_nano_knife\model.safetensors
  exit /b 1
)
if not exist models\knife_crop_verifier.pt (
  echo [ERROR] 缺少 models\knife_crop_verifier.pt
  exit /b 1
)
echo [3/3] 启动服务：http://127.0.0.1:%PORT%/
.venv\Scripts\python.exe -m uvicorn server.app:app --host 0.0.0.0 --port %PORT%
