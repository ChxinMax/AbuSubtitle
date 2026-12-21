@echo off
chcp 936 >nul
cd /d "%~dp0"
title AbuSubtitle - 后端环境初始化
echo ============================================================
echo   AbuSubtitle 后端环境初始化
echo   创建独立 Python 环境并安装 GPU 推理依赖
echo ============================================================
echo.

set "PYEXE="
where python >nul 2>&1 && set "PYEXE=python"
if not defined PYEXE (
  where py >nul 2>&1 && set "PYEXE=py -3"
)
if not defined PYEXE (
  echo [错误] 未找到 Python。请先安装 Python 3.10+ 并勾选"Add to PATH"。
  pause
  exit /b 1
)

echo 使用 Python: %PYEXE%
echo.

if not exist "backend\.venv\Scripts\python.exe" (
  echo [1/3] 创建独立虚拟环境...
  %PYEXE% -m venv backend\.venv
  if errorlevel 1 goto :err
) else (
  echo [1/3] 虚拟环境已存在，跳过。
)

echo [2/3] 准备 pip...
backend\.venv\Scripts\python.exe -m ensurepip --upgrade >nul 2>&1

echo [3/3] 安装推理依赖（逐个安装，避免依赖回溯卡死）...
backend\.venv\Scripts\python.exe -m pip install --upgrade pip -q
rem 逐项安装：整体安装 faster-whisper 会因某个依赖在慢速网络上反复回溯而卡住
for %%P in (numpy tokenizers huggingface_hub onnxruntime ctranslate2 av faster-whisper) do (
  echo   安装 %%P ...
  backend\.venv\Scripts\python.exe -m pip install %%P --timeout 120 --retries 5
)
echo.
echo 校验推理环境...
backend\.venv\Scripts\python.exe -c "import ctranslate2, faster_whisper; print('GPU 设备数:', ctranslate2.get_cuda_device_count())"
if errorlevel 1 (
  echo [警告] 部分依赖未装好，可稍后手动重跑本脚本。
  pause
  exit /b 1
)

echo.
echo [完成] 后端环境已就绪。现在可以双击 启动工作站.bat。
backend\.venv\Scripts\python.exe -c "import ctranslate2; print('GPU 设备数:', ctranslate2.get_cuda_device_count())"
pause
exit /b 0

:err
echo [错误] 虚拟环境创建失败。
pause
exit /b 1
