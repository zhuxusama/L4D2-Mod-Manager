@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where python >nul 2>&1
if errorlevel 1 (
    echo [ERR] 未检测到 Python，请先安装 Python 3.10 及以上版本。
    pause
    exit /b 1
)

python -c "import webview" >nul 2>&1
if errorlevel 1 (
    echo [INFO] 首次运行，正在安装轻量依赖 pywebview / Pillow...
    python -m pip install -r requirements.txt
    if errorlevel 1 (
        echo [ERR] 依赖安装失败，请检查网络或手动运行 pip install -r requirements.txt
        pause
        exit /b 1
    )
)

if "%~1"=="--dry-run" (
    echo [OK] run.bat syntax and environment check passed.
    exit /b 0
)

python -X utf8 app.py %*
if errorlevel 1 (
    echo [ERR] 程序异常退出。
    pause
    exit /b 1
)
endlocal
