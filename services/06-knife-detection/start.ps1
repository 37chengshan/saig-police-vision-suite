# 一键启动 #06 管制刀具类物品识别离线服务（Windows PowerShell 5.1+ / 7+）
# 用法：powershell -ExecutionPolicy Bypass -File .\start.ps1
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

if (Test-Path ".env") {
    Get-Content ".env" | ForEach-Object {
        if ($_ -match "^\s*([^#=]+)=(.*)$") {
            [Environment]::SetEnvironmentVariable($Matches[1].Trim(), $Matches[2].Trim(), "Process")
        }
    }
}

$Port = if ($env:KNIFE_PORT) { $env:KNIFE_PORT } else { "3046" }
$HostBind = if ($env:KNIFE_HOST) { $env:KNIFE_HOST } else { "0.0.0.0" }
$VenvPy = Join-Path $Root ".venv\Scripts\python.exe"

if (-not (Test-Path $VenvPy)) {
    Write-Host "[1/4] 创建 Python 虚拟环境 (.venv)..."
    python -m venv .venv
    Write-Host "[2/4] 安装离线依赖 (requirements.txt)..."
    & $VenvPy -m pip install --upgrade pip | Out-Null
    & $VenvPy -m pip install -r requirements.txt
} else {
    Write-Host "[1/4] 复用已有虚拟环境：$VenvPy"
}

Write-Host "[3/4] 校验 10.32 MiB 本地双段模型 SHA-256..."
$expected = @{
    "models\dfine_nano_knife\model.safetensors" = "6580e120624c21cdbd1f313c15ef3b848edf95148b74f272c5f520f41e65b394"
    "models\knife_crop_verifier.pt"             = "8329b0a5052d36083da3d1c674ad9ad502acc3e2a2af5665e50ad071d96cb3cf"
}
foreach ($rel in $expected.Keys) {
    if (-not (Test-Path $rel)) { throw "缺少模型文件: $rel" }
    $got = (Get-FileHash -Algorithm SHA256 $rel).Hash.ToLower()
    if ($got -ne $expected[$rel]) { throw "SHA-256 校验失败: $rel" }
}
Write-Host "[OK] 模型校验通过 (10.32 MiB)"

Write-Host "[4/4] 启动服务 -> http://127.0.0.1:$Port"
& $VenvPy -m uvicorn server.app:app --host $HostBind --port $Port
