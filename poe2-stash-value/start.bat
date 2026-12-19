@echo off
cd /d "%~dp0"
if not exist node_modules call npm install
start "" http://localhost:5177
call npm start
pause
