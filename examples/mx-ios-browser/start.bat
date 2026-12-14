@echo off
chcp 65001 >nul
title MXIOS - iPhone Mexico
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Chua cai Node.js. Dang mo trang tai, cai ban LTS roi mo lai file nay.
  start https://nodejs.org
  pause
  exit /b 1
)
if not exist node_modules\playwright (
  echo Lan dau: dang cai dat, vui long cho vai phut...
  call npm install
  if errorlevel 1 ( pause & exit /b 1 )
)
if not exist .browsers-ok (
  call npx playwright install webkit chromium
  if errorlevel 1 ( pause & exit /b 1 )
  echo ok> .browsers-ok
)
node src\menu.mjs
pause
