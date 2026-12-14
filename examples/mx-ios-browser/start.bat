@echo off
chcp 65001 >nul
title MXIOS - iPhone Mexico
cd /d "%~dp0"
if not exist package.json (
  echo.
  echo LOI: Ban dang chay start.bat ben trong file ZIP chua giai nen.
  echo Hay dong cua so nay, chuot phai file MXIOS-iPhone-Mexico.zip
  echo chon "Extract All" roi mo start.bat trong thu muc vua giai nen.
  pause
  exit /b 1
)
echo Thu muc: %CD%

rem ===== 1. Node.js: tu cai neu chua co =====
where node >nul 2>nul
if not errorlevel 1 goto have_node
if exist "%ProgramFiles%\nodejs\node.exe" goto add_path
echo.
echo [1/3] Chua co Node.js - dang tu cai dat (khoang 1-3 phut)...
echo       Neu Windows hoi quyen, hay bam YES.
where winget >nul 2>nul
if errorlevel 1 goto manual_node
winget install --id OpenJS.NodeJS.LTS -e --silent --accept-package-agreements --accept-source-agreements
:add_path
set "PATH=%ProgramFiles%\nodejs;%APPDATA%\npm;%PATH%"
where node >nul 2>nul
if errorlevel 1 goto manual_node
:have_node
echo [1/3] Node.js: OK

rem ===== 2. Thu vien =====
if exist node_modules\playwright goto have_modules
echo [2/3] Lan dau: dang cai thu vien, vui long cho...
call npm install
if errorlevel 1 goto fail
:have_modules
echo [2/3] Thu vien: OK

rem ===== 3. Trinh duyet =====
if exist .browsers-ok goto run
echo [3/3] Lan dau: dang tai trinh duyet (3-5 phut), dung tat cua so nay...
call npx playwright install webkit chromium
if errorlevel 1 goto fail
echo ok> .browsers-ok
:run
echo [3/3] Trinh duyet: OK
echo.
node src\menu.mjs
pause
exit /b 0

:manual_node
echo.
echo Khong tu cai duoc Node.js. Trang tai se mo ra:
echo   bam nut LTS, cai dat (Next den het), roi nhap dup lai file nay.
start https://nodejs.org/en/download
pause
exit /b 1

:fail
echo.
echo Co loi. Chup man hinh cua so nay gui cho Claude de duoc ho tro.
pause
exit /b 1
