@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动 BYOK 学习沙盒...
python server.py
echo.
echo 服务已退出，按任意键关闭窗口。
pause >nul
