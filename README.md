# Even NotebookLM

Even Realities G2 스마트글래스에서 **내 NotebookLM 노트북에 질문하고, 근거가 붙은 답변을 안경 화면에 정리해 보는 앱**입니다.

- **폰**: 노트북 선택 + 질문 입력 (WebView 컴패니언 UI)
- **안경**: 답변 요약 + 출처. 탭하면 출처 목록, 출처를 다시 탭하면 인용된 발췌문
- **서버**: NotebookLM 세션을 보관하는 로컬 Node 프록시 (`notebooklm` CLI 구동)

```
폰 WebView ──POST /ask────────▶ 프록시(Node) ──▶ notebooklm CLI ──▶ NotebookLM
     │                              (세션 쿠키 보관)        (Google 비공개 RPC)
     └── Even SDK ──▶ G2 안경 (576×288)
```

> NotebookLM은 2026년 7월 **Gemini Notebook**으로 이름이 바뀌었지만 같은 서비스입니다.
> 공개 REST API가 없어서, 웹 UI와 같은 비공개 RPC를 쓰는 커뮤니티 CLI
> [`notebooklm-py`](https://github.com/teng-lin/notebooklm-py)를 프록시에서 구동합니다.

---

## 맥에서 클론하기

```bash
git clone https://github.com/dikafryo/evenrealities.git
cd evenrealities
```

기본 브랜치는 `evenrealities`이고, 이 앱이 저장소 루트에 있습니다.
맥에서는 로그인만 필요하므로 CLI를 전역 설치해도 됩니다.

```bash
uv tool install "notebooklm-py[browser]"
notebooklm login
```

이 저장소의 `npm run login`을 쓰려면 프로젝트 venv에 browser extra를 넣으세요.

```bash
uv venv .venv
uv pip install --python .venv/bin/python "notebooklm-py[browser]"
npm run login
```

로그인 후 `~/.notebooklm/profiles/default/storage_state.json`을 vm1으로 복사하면 됩니다
(아래 "실제 NotebookLM 연결" 참고).

---

## 빠른 시작 (인증 없이 UI 확인)

```bash
# 이 저장소 루트에서 (vm1: /var/services/web/apps/evenrealities/notebooklm)
cd <이 저장소 루트>

# 1) 프론트 의존성
npm install

# 2) NotebookLM CLI (프로젝트 로컬 venv)
uv venv .venv
uv pip install --python .venv/bin/python notebooklm-py

# 3) 터미널 1: 가짜 NotebookLM
npm run proxy:mock

# 4) 터미널 2: Vite
npm run dev
```

<http://localhost:5174> 을 열면 폰 패널과 안경 프리뷰가 나란히 뜹니다.
질문을 입력하고 **질문하기**를 누르면 가짜 답변이 양쪽에 표시됩니다.
패널 상단에 **MOCK** 배지가 뜨면 실제 NotebookLM을 호출하지 않는 상태입니다.

- `?notebook=mock` : 프록시 없이 브라우저 안에서만 가짜 백엔드
- `?bridge=real` / `?mock=1` : Even 브리지 강제 선택

---

## 실제 NotebookLM 연결

### 1. CLI 준비

```bash
# 이 저장소 루트에서
cd <이 저장소 루트>
uv venv .venv
uv pip install --python .venv/bin/python notebooklm-py
npm run auth        # 세션 설정 후 "status": "ok" 확인 (아직이면 AUTH_REQUIRED)
```

`npm run auth`가 `"status": "ok"`를 보여주면 준비 완료입니다.
프록시는 `NOTEBOOKLM_BIN` → `.venv/bin/notebooklm` → `PATH` 순으로 CLI를 찾습니다.

### 2. Google 세션 (택 1)

NotebookLM은 공개 API 키가 없고 **로그인된 브라우저 세션**이 필요합니다.
세션 파일은 `~/.notebooklm/profiles/default/storage_state.json` (기본 프로필)에 저장됩니다.

**A. 화면이 있는 PC에서 로그인 후 복사 (권장)**

```bash
# 로컬 PC(맥/윈도우)에서
uv tool install "notebooklm-py[browser]"
notebooklm login
notebooklm auth check --test

# vm1으로 복사
ssh dikafryo@192.168.123.100 'mkdir -p ~/.notebooklm/profiles/default'
scp ~/.notebooklm/profiles/default/storage_state.json \
    dikafryo@192.168.123.100:~/.notebooklm/profiles/default/storage_state.json
```

**B. vm1에서 직접 로그인 (X/브라우저가 있는 경우)**

```bash
uv pip install --python .venv/bin/python "notebooklm-py[browser]"
.venv/bin/playwright install chromium
npm run login
```

**C. master token (무인 운용)**

```bash
uv pip install --python .venv/bin/python "notebooklm-py[headless]"
npm run login -- --master-token --account you@example.com
```

> `storage_state.json`과 master token은 **구글 계정 전체 권한을 가진 자격증명**입니다.
> 프로젝트에 커밋하지 말고, 파일 권한 `600`을 유지하세요. 이 앱은 세션을
> `.ehpk`에 넣지 않고 서버에만 둡니다.

### 3. 프록시 실행

```bash
npm run proxy
```

부팅 로그에 `mode: live`가 보이면 실제 연결입니다.
`npm run dev` 페이지를 새로고침하면 **MOCK** 배지가 사라지고 노트북 목록이 뜹니다.

### 4. (선택) `.env.local`

프록시는 `--env-file-if-exists=.env.local`로 실행되지만, 이 저장소는 비밀값 보호를 위해
`.env*` 파일을 만들지 않습니다. 필요하면 직접 만들고 `chmod 600` 하세요.

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `PORT` | `8788` | 프록시 포트 (Vite가 `/api`를 여기로 넘김) |
| `HOST` | `127.0.0.1` | 바인딩. 직접 노출 구성에서만 `0.0.0.0` |
| `NOTEBOOKLM_BIN` | 자동 | CLI 경로. 비우면 `.venv` → `PATH` |
| `NOTEBOOKLM_HOME` | `~/.notebooklm` | 인증 파일 위치를 바꿀 때 |
| `NOTEBOOKLM_PROFILE` | `default` | 여러 Google 계정 프로필을 쓸 때 CLI 프로필 이름 |
| `ASK_SUFFIX` | 내장 문장 | NotebookLM에 덧붙이는 "안경용으로 짧게" 지시. 빈 값이면 질문만 전송 |
| `ASK_TIMEOUT_MS` | `120000` | 질문 1회 타임아웃 |
| `LIST_TIMEOUT_MS` | `60000` | 노트북·소스 목록 타임아웃 |
| `RATE_LIMIT` | `20` | IP당 분당 질문 수 |
| `ALLOWED_ORIGIN` | `*` | CORS 허용 오리진 |
| `PROXY_MOCK` | — | `1`이면 실제 호출 없이 가짜 답변 |

---

## 실기기(G2)에서 실행

```bash
npm run proxy
npm run dev
npx evenhub qr --url "http://192.168.123.100:5174"
```

폰의 Even Realities 앱 → Even Hub 탭 → **Scan QR** 로 스캔합니다.

이 구성에서 폰은 **Vite(5174)에만** 접속하고, Vite가 서버 내부에서 프록시(8788)로
넘깁니다. 그래서 CORS와 화이트리스트가 단순합니다. `app.json`의 화이트리스트는
현재 LAN IP 기준이니 IP가 바뀌면 함께 수정하세요.

### Tailscale (집 밖에서)

```bash
npx evenhub qr --url "http://vm1.taila677f1.ts.net:5174"
```

- `vite.config.ts`의 `allowedHosts`에 `vm1.taila677f1.ts.net`과 `.ts.net`이 등록되어 있습니다.
- 폰은 5174만 접속합니다. 프록시(8788)는 `127.0.0.1`에만 바인딩되어 테일넷에 노출되지 않습니다.
- `app.json` 화이트리스트에 테일넷 오리진이 들어 있습니다.

---

## 안경 화면과 조작

```
┌──────────────────────────────┐
│ 데모: 연구 노트         MOCK │  헤더 (밝기 3)
├──────────────────────────────┤
│ 제공된 자료에 따르면 ...      │  답변 요약 (밝기 4)
│ ...                          │  스크롤 가능
├──────────────────────────────┤
│ Tap: sources (2)  Hold: retry│  푸터 (밝기 1)
└──────────────────────────────┘
```

| 입력 | 동작 |
| --- | --- |
| 스크롤 | 답변 본문 스크롤 (펌웨어) |
| 탭 | 출처 목록 (인용이 있을 때) / 없으면 재질문 |
| 길게 누르기 | 같은 질문 다시 |
| 더블탭 | 뒤로 / 루트에서는 종료 확인 |

출처 목록에서 한 줄을 탭하면 그 인용문 발췌가 뜹니다.

레이아웃은 세션 내내 고정이라, 답변이 도착할 때는 `textContainerUpgrade`로만
갱신합니다(깜빡임 없음).

---

## 프록시 API

| 메서드 | 경로 | 응답 |
| --- | --- | --- |
| `GET` | `/health` | `{ ok, mock, cli, auth: "ok" \| "missing" \| "unknown" }` |
| `GET` | `/notebooks` | `{ notebooks: [{ id, title, role }] }` |
| `POST` | `/ask` | `{ answer, citations, provider, elapsedMs }` |

```bash
curl -s localhost:8788/health
curl -s localhost:8788/notebooks
curl -s -X POST localhost:8788/ask \
  -H 'Content-Type: application/json' \
  -d '{"notebookId":"<id>","question":"핵심을 정리해 줘"}'
```

`citations[]`는 `{ citationNumber, sourceId, title, citedText, score }`입니다.
NotebookLM 응답에는 출처 제목이 없어서, 프록시가 `source list` 결과를 5분 캐시해
`sourceId → title`을 붙입니다.

질문은 셸 인자로 넘기지 않고 임시 파일(`--prompt-file`)로 전달합니다. 선행 `-`나
따옴표가 옵션으로 해석될 여지가 없고, 질문 본문은 로그에 남기지 않습니다(길이만 기록).

NotebookLM 채팅은 세션 기반이라 프록시가 질문을 **한 번에 하나씩** 직렬화합니다.

---

## 구조

```
notebooklm/
├─ src/
│  ├─ main.ts                     부트: 브리지 → 컨트롤러 → 패널
│  ├─ core/                       Even SDK 어댑터·페이지 라우터·이벤트 정규화
│  ├─ features/ask/
│  │  ├─ state.ts                 공유 상태 + localStorage(노트북·최근 질문)
│  │  ├─ render.ts                안경 문구 빌더 (마크다운 제거·시각폭 정렬)
│  │  ├─ page.ts                  루트 답변 페이지 + 탭/길게
│  │  ├─ sources-page.ts          출처 목록
│  │  ├─ citation-page.ts         인용 발췌
│  │  ├─ controller.ts            질문 오케스트레이션 + 안경 푸시
│  │  ├─ panel.ts                 폰 UI
│  │  └─ panel.css
│  ├─ services/notebook.ts        Http/Mock 백엔드
│  ├─ ui/tokens.ts                캔버스·타이포·밝기·시각폭
│  └─ mock/                       개발용 브라우저 프리뷰 (.ehpk 제외)
├─ server/notebook-proxy.mjs      CLI 구동·세션 보관·레이트리밋·CORS
├─ scripts/notebooklm.sh          로컬 venv CLI 래퍼
├─ scripts/preview-shot.mjs       헤드리스 스크린샷
├─ app.json / vite.config.ts
└─ .venv/                         notebooklm-py (gitignore)
```

---

## 스크립트

| 명령 | 설명 |
| --- | --- |
| `npm run dev` | Vite 개발 서버 (5174, 목 프리뷰 포함) |
| `npm run proxy` | 실제 NotebookLM 프록시 (8788) |
| `npm run proxy:mock` | 인증 없이 가짜 답변 |
| `npm run auth` | `notebooklm auth check --test` |
| `npm run login` | Google 로그인 (화면 필요) |
| `npm run notebooks` | 터미널에서 노트북 목록 확인 |
| `npm test` | 렌더·상태·백엔드 테스트 (vitest) |
| `npm run build` | `tsc --noEmit` + Vite 빌드 |
| `npm run pack` | `.ehpk` 패키징 (`even-notebooklm.ehpk`) |
| `npm run shot -- --question "..."` | 헤드리스 스크린샷 (`shots/`) |

---

## 주의사항

**비공식 API**: 이 앱은 Google이 공개하지 않은 NotebookLM 웹 RPC를 사용합니다.
Google이 내부 엔드포인트를 바꾸면 `notebooklm-py` 업데이트가 필요할 수 있습니다.
프로토타입·개인용에는 적합하지만, 서비스 수준 보장은 없습니다.

**요금·한도**: NotebookLM 계정의 채팅 한도(특히 무료 티어)를 그대로 씁니다.
프록시 자체 제한은 `RATE_LIMIT`(기본 분당 20회)입니다.

**프라이버시**: 질문과 답변은 NotebookLM(Google)으로 전송됩니다. 민감한 자료에는
주의하세요. 프록시는 질문 본문을 로그에 남기지 않습니다.

**한글 글리프**: G2 펌웨어 폰트에 한글이 있는지는 실기기에서 확인해야 합니다.
없으면 답변이 조용히 사라집니다. 가장 먼저 한국어 노트북 제목과 한국어 답변을
안경에서 확인하세요. 헤더·푸터 상태 문구는 일부러 ASCII만 씁니다.

**다중 사용자**: 이 프록시는 **한 사람의 Google 계정**을 전제로 합니다. 여러 명이
쓰려면 사용자별 세션·인증을 별도로 설계해야 합니다. 프록시를 외부에 직접 노출하지
말고, 필요하면 리버스 프록시 앞단에 인증을 두세요.

**배포**: `.ehpk`에는 세션이 들어가지 않습니다. 공개 배포 시 프록시를 HTTPS 도메인에
올리고 `VITE_NOTEBOOK_API=https://...`로 빌드한 뒤 `app.json` 화이트리스트에 그
도메인을 추가하세요. `package_id`도 배포 전에 고유값으로 바꾸고
`evenhub create even-notebooklm.ehpk --name "..." --tagline "..."`로 등록합니다.

---

## 문제 해결

| 증상 | 확인 |
| --- | --- |
| 배지가 `NO AUTH` | `npm run auth` → `npm run login` 또는 storage_state 복사 |
| 배지가 `OFFLINE` | `npm run proxy` 실행 여부, 포트 8788 충돌 |
| 노트북이 안 보임 | NotebookLM 웹에서 노트북이 있는 계정인지 확인 |
| 답변이 안경에 안 보임 | 한글 글리프 문제 또는 답변이 비어 있음. 폰 패널의 답변 확인 |
| `CLI_MISSING` | `.venv` 설치 또는 `NOTEBOOKLM_BIN` 지정 |
| 질문이 자꾸 실패 | NotebookLM 웹에서 같은 질문을 해보고 한도·세션 확인 |

---

## 참고

- Even Hub 문서: <https://hub.evenrealities.com/docs/get-started/overview>
- 디스플레이: <https://hub.evenrealities.com/docs/build/display>
- 네트워킹: <https://hub.evenrealities.com/docs/build/networking>
- notebooklm-py: <https://github.com/teng-lin/notebooklm-py>
