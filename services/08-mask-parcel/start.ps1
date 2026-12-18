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
if (-not (Test-Path "models\mask08\yolox_s_int8bq.onnx")) { Write-Error "缺少模型文件 models\mask08\yolox_s_int8bq.onnx"; exit 1 }
if (-not (Test-Path "models\mask08\mv3_large_im1k_fp16.safetensors")) { Write-Error "缺少模型文件 models\mask08\mv3_large_im1k_fp16.safetensors"; exit 1 }
if (-not (Test-Path "models\mask08\mask08_head.json")) { Write-Error "缺少模型文件 models\mask08\mask08_head.json"; exit 1 }

if (-not $env:PORT) { $env:PORT = "4308" }
if (-not $env:BOARD_DIR) { $env:BOARD_DIR = ".\data" }
Write-Host "访问地址: http://127.0.0.1:$($env:PORT)"
python app.py
