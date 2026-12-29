@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
pushd "%~dp0"

set "REBUILD=0"
set "OPEN_FLAG=-open"
for %%A in (%*) do (
    if /i "%%A"=="--rebuild" set "REBUILD=1"
    if /i "%%A"=="--no-browser" set "OPEN_FLAG="
)

rem Auto-detect standard Go and Node.js install locations if not yet in PATH
where go >nul 2>nul
if errorlevel 1 (
    if exist "C:\Program Files\Go\bin\go.exe" set "PATH=C:\Program Files\Go\bin;!PATH!"
    if exist "C:\Go\bin\go.exe" set "PATH=C:\Go\bin;!PATH!"
)

where npm >nul 2>nul
if errorlevel 1 (
    if exist "C:\Program Files\nodejs\npm.cmd" set "PATH=C:\Program Files\nodejs;!PATH!"
)

where go >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Go is not installed or not in PATH.
    echo Run this command in cmd to install:
    echo   winget install -e --id GoLang.Go
    echo Or download from https://go.dev/dl/
    pause
    popd
    exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js / npm is not installed or not in PATH.
    echo Run this command in cmd to install:
    echo   winget install -e --id OpenJS.NodeJS.LTS
    echo Or download from https://nodejs.org/
    pause
    popd
    exit /b 1
)

rem Stop any previous running instance so rebuilt binaries always take effect
tasklist /FI "IMAGENAME eq drawserver.exe" 2>nul | find /I "drawserver.exe" >nul
if not errorlevel 1 (
    echo Stopping previous Draw Chill server instance...
    taskkill /F /IM drawserver.exe >nul 2>nul
    timeout /t 1 /nobreak >nul
)

if not exist "client\node_modules" (
    echo [1/3] Installing frontend packages...
    call npm --prefix client install
    if errorlevel 1 (
        echo [ERROR] npm install failed.
        pause
        popd
        exit /b 1
    )
)

set "NEED_WEB_BUILD=0"
if "!REBUILD!"=="1" set "NEED_WEB_BUILD=1"
if not exist "server\static\index.html" set "NEED_WEB_BUILD=1"

if "!NEED_WEB_BUILD!"=="1" (
    echo [2/3] Building frontend...
    call npm --prefix client run build
    if errorlevel 1 (
        echo [ERROR] Frontend build failed.
        pause
        popd
        exit /b 1
    )
)

set "NEED_GO_BUILD=0"
if "!REBUILD!"=="1" set "NEED_GO_BUILD=1"
if "!NEED_WEB_BUILD!"=="1" set "NEED_GO_BUILD=1"
if not exist "server\drawserver.exe" set "NEED_GO_BUILD=1"

if "!NEED_GO_BUILD!"=="1" (
    echo [3/3] Building Go server binary...
    pushd server
    go build -o drawserver.exe .
    set "BUILD_ERR=!ERRORLEVEL!"
    popd
    if not "!BUILD_ERR!"=="0" (
        echo [ERROR] Go build failed.
        pause
        popd
        exit /b 1
    )
)

echo Starting Draw Chill server...
server\drawserver.exe !OPEN_FLAG!
set "RUN_ERR=!ERRORLEVEL!"

if not "!RUN_ERR!"=="0" (
    echo [ERROR] Server exited with code !RUN_ERR!.
    pause
)

popd
exit /b !RUN_ERR!
