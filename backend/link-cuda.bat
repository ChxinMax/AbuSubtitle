@echo off
chcp 936 >nul
cd /d "%~dp0"
rem 把 pip 安装的 CUDA DLL 目录写入 backend/cuda-paths.txt，供 server.py 加载
set "SP=%~dp0.venv\Lib\site-packages"
if exist "%~dp0cuda-paths.txt" del "%~dp0cuda-paths.txt"
for /d %%D in ("%SP%\nvidia\*\lib") do (
  if exist "%%D" echo %%~fD >> "%~dp0cuda-paths.txt"
)
echo 已写入 CUDA DLL 路径:
type "%~dp0cuda-paths.txt" 2>nul
if errorlevel 1 echo （尚未安装 CUDA 运行库）
