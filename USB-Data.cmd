@echo off
setlocal
echo WRAITH - USB only. Disconnect the vehicle and close all scan tools.
echo Local USB header trace, no packet payloads. Requires Run as administrator.
echo Sends ATZ to reset the adapter, then ATI only if ATZ returns an identity.
echo No vehicle queries. Leave this window open until the trace stops.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0scripts\trace-usb.ps1" -ProbeAdapter
set "result=%errorlevel%"
echo.
pause
exit /b %result%
