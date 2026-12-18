# 一键启动 #02 车流统计与穿行识别本地离线工作台（Windows PowerShell）
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

$Port = if ($env:BOARD_PORT) { $env:BOARD_PORT } else { "3048" }
$DataDir = if ($env:BOARD_DIR) { $env:BOARD_DIR } else { Join-Path $Root "data" }
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

$VenvPy = Join-Path $Root ".venv\Scripts\python.exe"
if (-not (Test-Path $VenvPy)) {
    Write-Host "[1/4] 创建 Python 虚拟环境 (.venv)..."
    python -m venv .venv
    Write-Host "[2/4] 安装推理依赖 (requirements.txt)..."
    & $VenvPy -m pip install --upgrade pip | Out-Null
    & $VenvPy -m pip install -r requirements.txt
}

Write-Host "[3/4] 校验 19.21 MiB 双 ONNX 模型 SHA-256..."
$meta = Get-Content "item46-vision\models\traffic.json" -Raw | ConvertFrom-Json
$got = (Get-FileHash -Algorithm SHA256 "item46-vision\models\traffic.onnx").Hash.ToLower()
if ($got -ne $meta.sha256) { throw "主模型 SHA-256 校验失败" }
if ($meta.aux_sha256) {
    $gotAux = (Get-FileHash -Algorithm SHA256 "item46-vision\models\traffic_aux.onnx").Hash.ToLower()
    if ($gotAux -ne $meta.aux_sha256) { throw "辅助模型 SHA-256 校验失败" }
}
Write-Host "[OK] 模型校验通过：$($meta.model)"

Write-Host "[4/4] 启动服务 -> http://127.0.0.1:$Port/vision.html"
$env:BOARD_DIR = $DataDir
$env:BOARD_PORT = $Port
$env:PYTHON = $VenvPy
node "$Root\item47-board\server.js"
