$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path ".venv")) {
  Write-Host "[1/3] 创建 Python 虚拟环境..."
  python -m venv .venv
}
& .\.venv\Scripts\Activate.ps1

Write-Host "[2/3] 安装依赖..."
pip install -q -r requirements.txt

Write-Host "[3/3] 校验本地模型权重..."
if (-not (Test-Path "models\fall03\yolox_s_int8bq.onnx")) { Write-Error "缺少模型文件 models\fall03\yolox_s_int8bq.onnx"; exit 1 }
if (-not (Test-Path "models\fall03\rtmpose_t_fp16.onnx")) { Write-Error "缺少模型文件 models\fall03\rtmpose_t_fp16.onnx"; exit 1 }
if (-not (Test-Path "models\fall03\fall03_head.json")) { Write-Error "缺少模型文件 models\fall03\fall03_head.json"; exit 1 }

if (-not $env:PORT) { $env:PORT = "4303" }
if (-not $env:BOARD_DIR) { $env:BOARD_DIR = ".\data" }
Write-Host "访问地址: http://127.0.0.1:$($env:PORT)"
python app.py
