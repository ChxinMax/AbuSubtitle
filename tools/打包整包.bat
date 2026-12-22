@echo off
chcp 936 >nul
cd /d "%~dp0.."
title AbuSubtitle · 工业级字幕工作站 V1.0 - 整包封装
echo ============================================================
echo   AbuSubtitle · 工业级字幕工作站 V1.0 整包封装（生成解压即用的便携包）
echo ============================================================
echo.
where python >nul 2>&1
if errorlevel 1 (
  echo [错误] 未找到系统 Python，请先安装 Python 3.13 或运行 tools\setup-backend.bat。
  pause
  exit /b 1
)
python "%~dp0pack.py" %*
if errorlevel 1 (
  echo.
  echo [失败] 封装未完成，请查看上方错误信息。
  pause
  exit /b 1
)
echo.
echo [完成] 便携包已生成在 dist-package 目录，将 AbuSubtitle-Portable.zip 拷到目标机解压即可。
pause
exit /b 0
