@echo off
REM Double-click to start the Wealth tracker. Close this window to stop it.
cd /d "%~dp0"
python -m tracker serve
pause
