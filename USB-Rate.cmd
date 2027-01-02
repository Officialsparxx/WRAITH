@echo off
setlocal
echo WRAITH - USB only. Disconnect the vehicle and close all scan tools.
echo Local USB header trace, no packet payloads. Requires Run as administrator.
echo Requests 38400 directly from the Windows serial driver without GetCommState.
echo If successful, sends ATZ to the adapter and ATI only after a valid prompt.
echo No vehicle queries. Leave this window open until the trace stops.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0scripts\trace-usb.ps1" -ProbeAdapter -Request38400
set "result=%errorlevel%"
echo.
pause
exit /b %result%
