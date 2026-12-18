$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
if (-not $env:PORT) { $env:PORT = "3057" }

Write-Host "[1/3] 初始化虚拟环境并安装依赖..."
if (-not (Test-Path ".venv")) { python -m venv .venv }
& .\.venv\Scripts\Activate.ps1
python -m pip install -q -r requirements.txt

Write-Host "[2/3] 校验本地离线模型权重..."
if (-not (Test-Path "models/appearance_shufflenet_fp16.safetensors")) { Write-Error "缺少模型文件: models/appearance_shufflenet_fp16.safetensors"; exit 1 }
if (-not (Test-Path "models/yolox_s_int8bq.onnx")) { Write-Error "缺少模型文件: models/yolox_s_int8bq.onnx"; exit 1 }

Write-Host "[3/3] 启动服务：http://127.0.0.1:$($env:PORT)/"
python app.py
