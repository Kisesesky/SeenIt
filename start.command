#!/bin/bash
# Mac에서 더블클릭하면 SeenIt을 실행합니다.
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js가 없습니다. https://nodejs.org 에서 22(LTS) 버전을 설치한 뒤 다시 실행하세요."
  read -r -p "Enter 키를 누르면 창이 닫힙니다."
  exit 1
fi

# npm 이 설치를 끝까지 마치면 node_modules/.package-lock.json 이 생긴다. 없으면 (중간에 끊긴 경우 포함) 다시 설치한다.
if [ ! -f node_modules/.package-lock.json ]; then
  echo "필요한 파일을 설치합니다 (1~2분)..."
  npm install --no-audit --no-fund || { read -r -p "설치에 실패했습니다. Enter 키를 누르면 닫힙니다."; exit 1; }
fi

# .env 는 Finder 에서 보이지 않는 파일이라, 처음 한 번 텍스트 편집기로 직접 열어 준다.
if [ ! -f .env ]; then
  cp .env.example .env
  echo "API 키를 넣을 파일(.env)을 텍스트 편집기로 열었습니다. 키를 붙여넣고 저장한 뒤, 이 창을 닫고 다시 실행하세요."
  open -e .env
fi

npm start
