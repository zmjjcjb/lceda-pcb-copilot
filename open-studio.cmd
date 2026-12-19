@echo off
setlocal
chcp 65001 >nul 2>&1
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] 未检测到 Node.js，请先安装 Node.js 20+: https://nodejs.org/
  pause
  exit /b 1
)
node "%~dp0scripts\studio-server.mjs" --workspace "%~dp0." --daemon %*
if errorlevel 1 (
  echo.
  echo [ERROR] 启动 PCB Copilot Studio 失败，请检查上方错误信息。
  pause
  exit /b 1
)
