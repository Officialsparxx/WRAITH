@echo off
setlocal
echo WRAITH - QBD 0918:7104 on COM3 only. Use USB alone with the vehicle unplugged.
echo Requests DTR (terminal ready), then at most one ATI. No vehicle query.
echo This takes up to 15 seconds. Results go to WRAITH-DTR.log in this folder.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0scripts\check-obd.ps1" -Standalone -DirectIdentity -AssertDtr -UsbId 0918:7104 -CheckAdapter COM3 > "%~dp0WRAITH-DTR.log" 2>&1
set "result=%errorlevel%"
type "%~dp0WRAITH-DTR.log"
echo.
pause
exit /b %result%
