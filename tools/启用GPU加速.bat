@echo off
chcp 936 >nul
cd /d "%~dp0.."
title AbuSubtitle · 工业级字幕工作站 V1.0 - 启用 GPU 加速（CUDA 运行库）
echo ============================================================
echo   AbuSubtitle · 工业级字幕工作站 V1.0 · 启用 RTX 显卡加速
echo   安装 CUDA 12 运行库（CTranslate2 GPU 推理所需）
echo ============================================================
echo.
echo 说明：
echo   当前识别默认用 CPU（已可正常工作）。
echo   本脚本安装 NVIDIA CUDA 12 运行库，让识别走你的独立显卡，
echo   速度通常提升 3-10 倍。需要重启工作站后生效。
echo   首次下载约 1.1GB（直连下载，不再走 pip 慢速回溯），视网络情况可能需要十几分钟。
echo.
pause

set "PY=backend\.venv\Scripts\python.exe"
if not exist "%PY%" (
  echo [错误] 后端环境未就绪，请先运行 tools\setup-backend.bat
  pause
  exit /b 1
)

echo.
set "WHLDIR=%TEMP%\abs-cuda-wheels"
if not exist "%WHLDIR%" mkdir "%WHLDIR%"
echo [1/4] 直连下载 CUDA 运行库（约 1.1GB，可比 pip 快很多）...
curl.exe -L --retry 3 --retry-delay 2 -o "%WHLDIR%\nvidia_cuda_runtime_cu12-12.4.127-py3-none-win_amd64.whl" "https://files.pythonhosted.org/packages/a8/8b/450e93fab75d85a69b50ea2d5fdd4ff44541e0138db16f9cd90123ef4de4/nvidia_cuda_runtime_cu12-12.4.127-py3-none-win_amd64.whl"
curl.exe -L --retry 3 --retry-delay 2 -o "%WHLDIR%\nvidia_cublas_cu12-12.4.5.8-py3-none-win_amd64.whl" "https://files.pythonhosted.org/packages/e2/2a/4f27ca96232e8b5269074a72e03b4e0d43aa68c9b965058b1684d07c6ff8/nvidia_cublas_cu12-12.4.5.8-py3-none-win_amd64.whl"
curl.exe -L --retry 3 --retry-delay 2 -o "%WHLDIR%\nvidia_cudnn_cu12-9.1.0.70-py3-none-win_amd64.whl" "https://files.pythonhosted.org/packages/3f/d0/f90ee6956a628f9f04bf467932c0a25e5a7e706a684b896593c06c82f460/nvidia_cudnn_cu12-9.1.0.70-py3-none-win_amd64.whl"
echo [2/4] 安装三个 CUDA wheel...
"%PY%" -m pip install --no-deps --force-reinstall "%WHLDIR%\nvidia_cuda_runtime_cu12-12.4.127-py3-none-win_amd64.whl" "%WHLDIR%\nvidia_cublas_cu12-12.4.5.8-py3-none-win_amd64.whl" "%WHLDIR%\nvidia_cudnn_cu12-9.1.0.70-py3-none-win_amd64.whl"
echo [3/4] 生成 DLL 路径清单（server.py 启动时也会自动注册 bin/ 与 lib/x64/）...
call "%~dp0..\backend\link-cuda.bat"
echo [4/4] 完成。

echo.
echo [完成] 关闭并重新运行 启动工作站.bat 即可启用 GPU。
echo 验证：打开首页看左下角是否显示"GPU 加速就绪"。
pause
