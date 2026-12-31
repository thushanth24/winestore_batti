@echo off
powershell.exe -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0start-receipt-pos.ps1"
if errorlevel 1 pause
