@echo off
setlocal enabledelayedexpansion

echo ==========================================
echo   TRACE ERP - KDE Android Dialer Setup
echo   (Windows kdedial:// Zero-RAM Handler)
echo ==========================================

set "DIR=%LOCALAPPDATA%\TraceKdeDialer"
if not exist "%DIR%" mkdir "%DIR%"

(
echo @echo off
echo setlocal
echo set "RAW=%%~1"
echo set "RAW=%%RAW:kdedial://=%%"
echo set "RAW=%%RAW:kdedial:=%%"
echo set "RAW=%%RAW:/=%%"
echo set "CLI="
echo if exist "C:\Program Files\KDE Connect\bin\kdeconnect-cli.exe" set "CLI=C:\Program Files\KDE Connect\bin\kdeconnect-cli.exe"
echo if not defined CLI if exist "%%LOCALAPPDATA%%\Programs\KDE Connect\bin\kdeconnect-cli.exe" set "CLI=%%LOCALAPPDATA%%\Programs\KDE Connect\bin\kdeconnect-cli.exe"
echo if not defined CLI for /f "delims=" %%%%I in ('where kdeconnect-cli.exe 2^>nul'^) do if not defined CLI set "CLI=%%%%I"
echo if not defined CLI exit /b 1
echo set "DEVID="
echo for /f "delims=" %%%%D in ('"%%CLI%%" -a --id-only 2^>nul'^) do if not defined DEVID set "DEVID=%%%%D"
echo if not defined DEVID exit /b 1
echo "%%CLI%%" -d "%%DEVID%%" --share "tel:%%RAW%%" ^>nul 2^>^&1
) > "%DIR%\dial.bat"

(
echo Set WshShell = CreateObject("WScript.Shell"^)
echo arg = ""
echo If WScript.Arguments.Count ^> 0 Then arg = WScript.Arguments(0^)
echo WshShell.Run Chr(34^) ^& "%DIR%\dial.bat" ^& Chr(34^) ^& " " ^& Chr(34^) ^& arg ^& Chr(34^), 0, False
) > "%DIR%\run-silent.vbs"

reg add "HKCU\Software\Classes\kdedial" /ve /d "URL:TRACE KDE Android Dialer" /f >nul
reg add "HKCU\Software\Classes\kdedial" /v "URL Protocol" /d "" /f >nul
reg add "HKCU\Software\Classes\kdedial\shell\open\command" /ve /d "wscript.exe //B \"%DIR%\run-silent.vbs\" \"%%1\"" /f >nul

echo.
echo [OK] Registered kdedial:// protocol on Windows!
echo [OK] Scripts installed in: %DIR%
echo.
echo Make sure KDE Connect for Windows is installed and your Android phone is paired.
echo Tip: First time Chrome asks "Open with wscript.exe?", check "Always allow"!
pause
