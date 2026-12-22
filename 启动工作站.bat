@echo off
chcp 936 >nul
setlocal EnableDelayedExpansion
cd /d "%~dp0"
title AbuSubtitle · 工业级字幕工作站 V1.0
echo ============================================================
echo   AbuSubtitle · 工业级字幕工作站 V1.0
echo   React 前端 + Python 后端 + GPU 推理
echo ============================================================
echo.

set "PORTABLE=%~dp0runtime\python\python.exe"
set "PY=%~dp0backend\.venv\Scripts\python.exe"
if exist "%PORTABLE%" set "PY=%PORTABLE%"
set "SRV=%~dp0backend\server.py"
set "PORT=18764"
set "URL=http://localhost:%PORT%/#/AbuSubtitle"

rem ---- 先探测服务是否已经在正常提供健康检查 ----
powershell -nop -c "try{$r=Invoke-WebRequest -Uri 'http://127.0.0.1:%PORT%/api/health' -UseBasicParsing -TimeoutSec 2;if($r.StatusCode -eq 200){exit 0}}catch{};exit 1" >nul 2>&1
if not errorlevel 1 (
  echo [检测] 工作站服务已在运行，直接打开浏览器。
  goto :OPEN
)

if exist "%PORTABLE%" (
  echo [环境] 使用内置便携 Python 运行时，无需安装或重建环境。
  goto :PORT_OK
)

if not exist "%PY%" (
  echo [提示] 后端运行环境尚未就绪，正在初始化...
  call "%~dp0tools\setup-backend.bat"
  if errorlevel 1 goto :fallback
) else (
  "%PY%" -c "import ctranslate2, faster_whisper" >nul 2>&1
  if errorlevel 1 (
    echo [提示] 后端环境已失效（可能移动了目录或换了电脑），正在重建...
    call "%~dp0tools\setup-backend.bat"
    if errorlevel 1 goto :fallback
  )
)

:PORT_OK

rem 端口被占用但服务不健康：清理占用进程后重启（排除 PID 0/4 系统进程）
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /r /c:":%PORT% .*LISTENING"') do (
  if not "%%P"=="0" if not "%%P"=="4" taskkill /F /PID %%P >nul 2>&1
)

rem 服务端不再自行开浏览器，统一由本脚本在确认就绪后打开一次
set "ABSUB_NO_BROWSER=1"

echo [启动] 正在启动本地工作站服务（端口 %PORT%）...
start "AbuSubtitle-服务" /min "%PY%" "%SRV%"

echo [等待] 正在等待服务就绪（最多 30 秒）...
set /a TRIES=0
:WAIT
set /a TRIES+=1
powershell -nop -c "try{$r=Invoke-WebRequest -Uri 'http://127.0.0.1:%PORT%/api/health' -UseBasicParsing -TimeoutSec 2;if($r.StatusCode -eq 200){exit 0}}catch{};exit 1" >nul 2>&1
if not errorlevel 1 goto :READY
if !TRIES! GEQ 30 goto :FAILED
timeout /t 1 /nobreak >nul
goto :WAIT

:READY
echo [就绪] 服务已成功启动。

:OPEN
echo [打开] 正在打开工作站: %URL%
start "" "%URL%"
echo.
echo 服务已在后台运行（最小化的"AbuSubtitle-服务"窗口）。
echo 关闭那个窗口即可停止服务。本窗口可以关闭。
timeout /t 4 /nobreak >nul
exit /b 0

:FAILED
echo [失败] 服务在 30 秒内未能就绪，未打开浏览器。
echo        请查看最小化的"AbuSubtitle-服务"窗口中的错误信息。
pause
exit /b 1

:fallback
echo.
echo [降级] 后端环境不可用，改用轻量静态版。
echo   注意：静态版工程存在浏览器本地，不进工程库，也没有 GPU 识别/直播工作台。
echo   建议先运行 tools\setup-backend.bat 修复后端，再用主入口 启动工作站.bat 打开。
start "" "%~dp0home.html"
pause
exit /b 0
