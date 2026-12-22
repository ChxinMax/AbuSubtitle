@echo off
chcp 936 >nul
cd /d "%~dp0.."
title AbuSubtitle · 工业级字幕工作站 V1.0 - 后端环境初始化
echo ============================================================
echo   AbuSubtitle · 工业级字幕工作站 V1.0 后端环境初始化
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
  echo [1/3] 虚拟环境已存在，校验关键依赖...
  backend\.venv\Scripts\python.exe -c "import ctranslate2, faster_whisper" >nul 2>&1
  if errorlevel 1 (
    echo   依赖失效（目录被移动或换机），重建虚拟环境...
    rmdir /s /q "backend\.venv"
    %PYEXE% -m venv backend\.venv
    if errorlevel 1 goto :err
  ) else (
    echo   虚拟环境正常，跳过。
  )
)

echo [2/3] 准备 pip...
backend\.venv\Scripts\python.exe -m ensurepip --upgrade >nul 2>&1

echo [3/3] 安装推理依赖（版本锁定于 backend\requirements.txt）...
backend\.venv\Scripts\python.exe -m pip install --upgrade pip -q
rem 优先用锁定文件一次安装；若慢网导致回溯卡住，回退到逐项安装
if exist "backend\requirements.txt" (
  echo   按 requirements.txt 安装...
  backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt --timeout 120 --retries 5
  if errorlevel 1 (
    echo   锁定文件安装失败，回退逐项安装...
    for %%P in (numpy tokenizers huggingface_hub onnxruntime ctranslate2 av faster-whisper) do (
      echo   安装 %%P ...
      backend\.venv\Scripts\python.exe -m pip install %%P --timeout 120 --retries 5
    )
  )
) else (
  rem 兼容旧版：无锁定文件时逐项安装
  for %%P in (numpy tokenizers huggingface_hub onnxruntime ctranslate2 av faster-whisper) do (
    echo   安装 %%P ...
    backend\.venv\Scripts\python.exe -m pip install %%P --timeout 120 --retries 5
  )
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
