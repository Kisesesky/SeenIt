# AI 회사

여러 AI가 한 회사처럼 함께 일하는 채팅방입니다. 내 컴퓨터에서 실행하고 브라우저로 씁니다.

- **다 같이 답하기**: 같은 질문을 켜져 있는 모든 AI에게 보내고, 답을 나란히 비교합니다.
- **팀장 위임**: 팀장 AI(기본값: 클로드)가 일을 나눠 직원 AI에게 맡기고, 결과를 모아 최종 답을 정리합니다.

오른쪽 **팀 현황**에서 누가 작업 중인지, 누가 끝났거나 실패했는지 볼 수 있습니다.

![화면](docs/screenshot.png)

## 1. API 키 준비

AI마다 그 회사의 API 키가 있어야 합니다. 키가 없는 AI는 "(키 없음)"으로 표시되고 일하지 않습니다. 가진 키만 넣어도 됩니다.

| 직원 | 회사 | 키 이름 | 받는 곳 |
|---|---|---|---|
| 클로드 | Anthropic | `ANTHROPIC_API_KEY` | platform.claude.com |
| GPT, 코덱스 | OpenAI | `OPENAI_API_KEY` | platform.openai.com |
| 제미나이 | Google | `GEMINI_API_KEY` | aistudio.google.com |
| 그록 | xAI | `XAI_API_KEY` | console.x.ai |
| 딥시크 | DeepSeek | `DEEPSEEK_API_KEY` | platform.deepseek.com |
| 키미 | Moonshot | `MOONSHOT_API_KEY` | platform.moonshot.ai |

키는 프로그램 폴더의 `.env` 파일에 넣습니다. 처음 실행하면 빈 `.env` 파일이 자동으로 만들어지니, 텍스트 편집기(Mac: 텍스트 편집기, Windows: 메모장)로 열어 `=` 뒤에 키를 붙여넣고 저장한 다음 프로그램을 다시 실행하세요.

```
ANTHROPIC_API_KEY=sk-ant-...
OPENAI_API_KEY=sk-...
```

> 키는 이 컴퓨터의 `.env` 파일에만 저장되고, 화면이나 대화 기록에는 나오지 않습니다. `.env` 파일은 다른 사람에게 보내지 마세요.

## 2. 실행하기

### Mac

1. Node.js 22 이상이 필요합니다. (이미 설치되어 있으면 넘어가세요. 확인: 터미널에서 `node -v`)
2. 이 폴더의 **`start.command`** 를 더블클릭합니다.
   - 처음에 "확인되지 않은 개발자" 경고가 뜨면, 파일을 **우클릭 → 열기 → 열기**를 누르세요.
   - 처음 실행할 때는 필요한 파일을 1~2분 동안 설치합니다.
3. 브라우저에 채팅방이 열립니다. 끝내려면 터미널 창을 닫으세요.

터미널에 익숙하면 `npm install` 후 `npm start`로 실행해도 됩니다.

### Windows

1. `ai-company-windows.zip` 의 압축을 풉니다. (만드는 법은 아래 "개발자용" 참고)
2. **`ai-company.exe`** 를 더블클릭합니다. Node.js 설치는 필요 없습니다.
   - "Windows의 PC 보호" 창이 뜨면 **추가 정보 → 실행**을 누르세요.
3. 처음 실행하면 같은 폴더에 `.env` 가 생깁니다. 메모장으로 열어 키를 넣고, 다시 실행합니다.

대화 기록은 프로그램 폴더의 `data` 폴더에 저장됩니다.

## 3. 사용법

- 아래 입력창에 일을 적고 **보내기** (Enter). 줄바꿈은 Shift+Enter.
- 보내기 전에 **다 같이 답하기 / 팀장 위임** 중 하나를 고릅니다. 팀장을 쓸 수 없으면 "팀장 위임"이 꺼지고 이유가 표시됩니다.
- 작업 중에는 버튼이 **중단**으로 바뀝니다. 중단해도 그때까지 받은 답은 남습니다.
- **설정**에서 직원을 바꿀 수 있습니다.
  - 이름, 회사, 모델 ID, 담당 업무, 일하기(켜기/끄기)
  - **팀장으로** 버튼으로 팀장 바꾸기
  - **+ 직원 추가**로 직원 늘리기 (예: 같은 클로드로 "검토 담당" 한 명 더)
- AI 회사들은 모델 이름을 자주 바꿉니다. 어떤 직원이 "오류: model not found" 같은 실패를 보이면, 그 회사 문서에서 최신 모델 이름을 찾아 설정의 **모델 ID**를 고치세요.

### 비용 주의

"다 같이 답하기"는 켜진 AI 모두에게 동시에 요청을 보내고, "팀장 위임"은 팀장을 두 번 이상 부릅니다. 질문 한 번에 여러 번 요금이 나가니, 필요 없는 직원은 설정에서 꺼 두세요.

### 초대 주소 (2단계 준비)

상단 **초대 주소**는 외부 비서 AI가 이 방에 들어오는 문입니다. 지금은 이 컴퓨터 안에서만 열리므로 외부 서비스는 들어올 수 없습니다. 인터넷에 올리고 외부 비서(하크, 부이 등)를 연결하는 일은 2단계에서 합니다.

## 개발자용

```bash
npm install
npm start              # http://127.0.0.1:4317 (사용 중이면 다음 포트)
npm test               # 단위·서버 테스트
npm run test:e2e       # 브라우저 테스트 (Playwright 필요)
npm run smoke          # .env 키로 각 AI에 실제로 한 번씩 물어보기
npm run build:win      # dist/ai-company-windows.zip 만들기 (zip/unzip 필요, nodejs.org 에서 node.exe 를 받음)
```

환경변수: `PORT` (기본 4317), `NO_BROWSER=1` (브라우저 자동으로 열지 않기), `AI_COMPANY_DATA_DIR` (기록 저장 위치).

설계: `docs/superpowers/specs/2026-12-06-ai-company-design.md` · 계획: `docs/superpowers/plans/2026-12-06-ai-company.md`
