@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"

if "%PORT%"=="" set PORT=3146
if "%RETRIEVAL_MODE%"=="" set RETRIEVAL_MODE=chinese_clip
set MODEL_DIR=models\chinese_clip_vit_b16_fp16
set MODEL_PATH=%MODEL_DIR%\model.safetensors
set MODEL_PART=%MODEL_PATH%.part
set MODEL_URL=https://github.com/37chengshan/saig-09-text-image-search/releases/download/v1.1-chinese-clip/model.safetensors
set MODEL_SHA256=693513f8dae6babae16dab74971002ea7af8eb4304eb156ec2bdd2496600ef63

if not exist .venv\Scripts\python.exe (
  echo [1/3] 正在创建 Python 虚拟环境并安装依赖...
  python -m venv .venv
  .venv\Scripts\python.exe -m pip install --upgrade pip
  .venv\Scripts\python.exe -m pip install -r requirements.txt
) else (
  echo [1/3] Python 虚拟环境已就绪：.venv\Scripts\python.exe
)

echo [2/3] 正在准备本地离线模型权重...
if /I not "%RETRIEVAL_MODE%"=="tiny" (
  if not exist "%MODEL_DIR%" mkdir "%MODEL_DIR%"
  if not exist "%MODEL_PATH%" (
    echo        未检测到默认中文高精档权重（Chinese-CLIP ViT-B/16 FP16，376.57 MB），正在从 GitHub Release 自动下载...
    echo        下载地址：%MODEL_URL%
    if exist "%MODEL_PART%" del /f /q "%MODEL_PART%"
    powershell -NoProfile -ExecutionPolicy Bypass -Command ^
      "$ErrorActionPreference='Stop'; " ^
      "try { " ^
      "  if (Get-Command curl.exe -ErrorAction SilentlyContinue) { " ^
      "    $cArgs = @('-fL', '--connect-timeout', '15', '--retry', '3', '--retry-delay', '2', '--progress-bar'); " ^
      "    if ((Test-Path '%MODEL_PART%') -and ((Get-Item '%MODEL_PART%').Length -gt 0)) { $cArgs += @('-C', '-') } " ^
      "    & curl.exe @cArgs '%MODEL_URL%' -o '%MODEL_PART%'; " ^
      "    if (($LASTEXITCODE -ne 0) -or -not (Test-Path '%MODEL_PART%') -or ((Get-Item '%MODEL_PART%').Length -eq 0)) { throw 'curl download failed' } " ^
      "  } else { " ^
      "    Invoke-WebRequest -Uri '%MODEL_URL%' -OutFile '%MODEL_PART%' -UseBasicParsing; " ^
      "  } " ^
      "  $hash = (Get-FileHash -Path '%MODEL_PART%' -Algorithm SHA256).Hash.ToLower(); " ^
      "  if ($hash -ne '%MODEL_SHA256%') { throw ('SHA256 mismatch: ' + $hash) } " ^
      "  Move-Item -Force '%MODEL_PART%' '%MODEL_PATH%'; " ^
      "  Write-Host ('       SHA-256 校验通过（' + $hash.Substring(0,16) + '...），已就绪。'); " ^
      "  exit 0 " ^
      "} catch { " ^
      "  if (Test-Path '%MODEL_PART%') { Remove-Item -Force '%MODEL_PART%' } " ^
      "  Write-Warning ('自动下载或校验中文高精档权重失败：' + $_.Exception.Message + '，将自动退回 13.64 MiB 轻量蒸馏档。'); " ^
      "  exit 1 " ^
      "}"
    if errorlevel 1 (
      set RETRIEVAL_MODE=tiny
    )
  )
)

if /I not "%RETRIEVAL_MODE%"=="tiny" if exist "%MODEL_PATH%" (
  echo        当前启用：默认中文高精档 Chinese-CLIP ViT-B/16 FP16（359.55 MiB，Top-5 19/20，完全离线）
) else (
  if not exist models\tiny_siglip_student.pt (
    echo [ERROR] 缺少兜底轻量模型 models\tiny_siglip_student.pt
    exit /b 1
  )
  set RETRIEVAL_MODE=tiny
  echo        当前启用：轻量蒸馏档 Tiny-SigLIP（13.64 MiB，完全离线；如需高精档请手动下载 model.safetensors 放至 %MODEL_DIR%\）
)

echo [3/3] 启动服务（语图快搜，模式：%RETRIEVAL_MODE%）：http://127.0.0.1:%PORT%/
.venv\Scripts\python.exe app.py
