@echo off
setlocal
echo WRAITH - QBD 0918:7104 on COM3 only. No serial commands or vehicle queries.
echo This takes up to 15 seconds. Results go to WRAITH-QBD.log in this folder.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0scripts\check-obd.ps1" -Standalone -OpenOnly -UsbId 0918:7104 -CheckAdapter COM3 -BaudRate 38400 > "%~dp0WRAITH-QBD.log" 2>&1
set "result=%errorlevel%"
type "%~dp0WRAITH-QBD.log"
echo.
pause
exit /b %result%
