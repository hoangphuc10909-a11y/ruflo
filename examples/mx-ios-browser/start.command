#!/bin/bash
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Chưa cài Node.js. Tải bản LTS tại https://nodejs.org rồi mở lại file này."
  open https://nodejs.org 2>/dev/null; read -r -p "Nhấn Enter để đóng..."; exit 1
fi
if [ ! -d node_modules/playwright ]; then
  echo "Lần đầu: đang cài đặt, vui lòng chờ vài phút..."
  npm install || { read -r -p "Lỗi cài đặt. Nhấn Enter..."; exit 1; }
fi
if [ ! -f .browsers-ok ]; then
  npx playwright install webkit chromium && echo ok > .browsers-ok
fi
node src/menu.mjs
