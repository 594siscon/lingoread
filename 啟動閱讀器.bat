@echo off
pushd "%~dp0"
if not exist "%~dp0ReaderServer.exe" (
    "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize+ /r:System.Web.Extensions.dll /out:"%~dp0ReaderServer.exe" "%~dp0server\ReaderServer.cs"
)
if not exist "%~dp0ReaderServer.exe" (
    echo Failed to compile ReaderServer.exe
    pause
    exit /b 1
)
"%~dp0ReaderServer.exe" %*
if errorlevel 1 pause
popd
