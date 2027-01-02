@echo off
setlocal
echo WRAITH - Local USB header trace. Requires Run as administrator.
echo Close scan programs. Use USB alone with the car disconnected.
echo Records USB device metadata and transfer timing. No packet payloads.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0scripts\trace-usb.ps1"
set "result=%errorlevel%"
echo.
pause
exit /b %result%
