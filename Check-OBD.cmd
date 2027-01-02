@echo off
setlocal
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0scripts\check-obd.ps1" -Interactive
set "result=%errorlevel%"
echo.
pause
exit /b %result%
