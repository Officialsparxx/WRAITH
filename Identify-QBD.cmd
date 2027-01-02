@echo off
setlocal
echo WRAITH - QBD 0918:7104 on COM3 only. Close all other scan tools.
echo For the powered comparison, keep the car parked with ignition off.
echo Sends one ATI for identification. No reset, baud change or vehicle query.
echo This takes up to 15 seconds. Results go to WRAITH-ATI.log in this folder.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0scripts\check-obd.ps1" -Standalone -DirectIdentity -UsbId 0918:7104 -CheckAdapter COM3 > "%~dp0WRAITH-ATI.log" 2>&1
set "result=%errorlevel%"
type "%~dp0WRAITH-ATI.log"
echo.
pause
exit /b %result%
