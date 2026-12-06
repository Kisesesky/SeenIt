#!/bin/bash
# Mac에서 더블클릭하면 AI 회사를 실행합니다.
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js가 없습니다. https://nodejs.org 에서 22(LTS) 버전을 설치한 뒤 다시 실행하세요."
  read -r -p "Enter 키를 누르면 창이 닫힙니다."
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "처음 실행이라 필요한 파일을 설치합니다 (1~2분)..."
  npm install --no-audit --no-fund || { read -r -p "설치에 실패했습니다. Enter 키를 누르면 닫힙니다."; exit 1; }
fi

npm start
