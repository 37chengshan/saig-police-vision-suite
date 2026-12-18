@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (
  echo [ERROR] 请先安装 Node.js 22.5 或更高版本
  exit /b 1
)
if not exist node_modules (
  echo [1/3] 正在安装依赖...
  call npm install --no-audit --no-fund
)
if not exist .env if exist .env.example copy .env.example .env >nul
echo [2/3] 正在启动平安街区统一预警看板...
echo [3/3] 值班看板: http://127.0.0.1:3047/  ^|  无图大屏: http://127.0.0.1:3147/
node server.js
