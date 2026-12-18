<#
.SYNOPSIS
  江岸街区公安视觉安防总平台（SAIG #01-#10）Windows 11 值班机 / NVIDIA GPU 一键部署脚本
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\edge\deploy-windows.ps1
  powershell -ExecutionPolicy Bypass -File scripts\edge\deploy-windows.ps1 -TinyMode
#>
param(
  [switch]$TinyMode
)

$ErrorActionPreference = "Stop"
$RootDir = (Resolve-Path "$PSScriptRoot\..\..").Path
$LogDir = Join-Path $env:TEMP "saig-police-suite-logs"
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  江岸街区公安视觉安防总平台 (SAIG #01-#10) Windows 一键部署" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan

$env:HF_HUB_OFFLINE = "1"
$env:TRANSFORMERS_OFFLINE = "1"
$env:DFINE_XL_DIR = Join-Path $RootDir "models\dfine-xl"

if ($TinyMode) {
  $env:USE_TINY_ONNX = "1"
  Write-Host "[MODE] TinyMode 已开启：使用随库内置 <=20MB 轻量权重（纯 CPU 流畅运行）" -ForegroundColor Yellow
} else {
  Write-Host "[STEP 1/4] 检测高精度模型权重（如未下载请使用 Git Bash 运行 bash scripts/download-models.sh）..."
  if (-not (Test-Path (Join-Path $RootDir "models\dfine-xl\model.safetensors"))) {
    Write-Host "  未检测到 models\dfine-xl，自动降级为内置轻量权重；如需 240MB D-FINE-XL 请先运行 download-models.sh" -ForegroundColor Yellow
    $env:USE_TINY_ONNX = "1"
  }
}

Write-Host "[STEP 2/4] 构建前端 web-v2 与 bigscreen-v2 ..."
foreach ($app in @("web-v2", "bigscreen-v2")) {
  $appDir = Join-Path $RootDir "core\$app"
  if (-not (Test-Path (Join-Path $appDir "dist"))) {
    Push-Location $appDir
    npm install
    npm run build
    Pop-Location
  }
}

Write-Host "[STEP 3/4] 编译 Rust VMS 核心中枢 (saig-vms-core.exe) ..."
$vmsDir = Join-Path $RootDir "core\vms-rust"
$vmsExe = Join-Path $vmsDir "target\release\saig-vms-core.exe"
if (-not (Test-Path $vmsExe)) {
  Push-Location $vmsDir
  cargo build --release
  Pop-Location
}

Write-Host "[STEP 4/4] 后台拉起 9 路推理引擎与 Rust VMS (:3000 / :3147) ..."
$pyServices = @(
  @{ Id="01"; Dir="services\01-crowd-flow"; Port="3171"; Args="app.py" },
  @{ Id="03"; Dir="services\03-fall-detection"; Port="4303"; Args="app.py" },
  @{ Id="04"; Dir="services\04-fight-detection"; Port="4304"; Args="app.py" },
  @{ Id="05"; Dir="services\05-crowd-gathering"; Port="3175"; Args="app.py" },
  @{ Id="06"; Dir="services\06-knife-detection"; Port="3046"; Args="-m uvicorn server.app:app --host 127.0.0.1 --port 3046" },
  @{ Id="07"; Dir="services\07-cross-camera-track"; Port="3177"; Args="app.py" },
  @{ Id="08"; Dir="services\08-mask-parcel"; Port="4308"; Args="app.py" },
  @{ Id="09"; Dir="services\09-visual-search"; Port="3146"; Args="app.py" }
)

foreach ($s in $pyServices) {
  $wd = Join-Path $RootDir $s.Dir
  $env:PORT = $s.Port
  Start-Process -FilePath "python" -ArgumentList $s.Args -WorkingDirectory $wd -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $LogDir "svc-$($s.Id).log") `
    -RedirectStandardError (Join-Path $LogDir "svc-$($s.Id).err.log")
}

$env:PORT = "3048"
Start-Process -FilePath "node" -ArgumentList "server.js" `
  -WorkingDirectory (Join-Path $RootDir "services\02-traffic-speed\item47-board") -WindowStyle Hidden `
  -RedirectStandardOutput (Join-Path $LogDir "svc-02.log")

$env:SUITE_PORT = "3000"
$env:PUBLIC_SCREEN_PORT = "3147"
$env:VMS_STATIC_DIR = Join-Path $RootDir "core\web-v2\dist"
$env:BIGSCREEN_STATIC_DIR = Join-Path $RootDir "core\bigscreen-v2\dist"
$env:VMS_DB_PATH = Join-Path $RootDir "data\vms.sqlite"
New-Item -ItemType Directory -Force -Path (Join-Path $RootDir "data") | Out-Null

Start-Process -FilePath $vmsExe -WorkingDirectory $vmsDir -WindowStyle Hidden `
  -RedirectStandardOutput (Join-Path $LogDir "vms-core.log")

Write-Host ""
Write-Host "已全部启动！" -ForegroundColor Green
Write-Host "  • 总控台:         http://127.0.0.1:3000/"
Write-Host "  • 无图大屏编辑器: http://127.0.0.1:3147/"
Write-Host "  • 纯净投屏模式:   http://127.0.0.1:3147/?kiosk=1"
