# Even NotebookLM

Even Realities G2 스마트글래스에서 **내 NotebookLM 노트북에 질문하고, 근거가 붙은 답변을 안경 화면에 정리해 보는 앱**입니다.

- **폰**: 노트북 선택 + 질문 입력 (WebView 컴패니언 UI)
- **안경**: 답변 요약 + 출처. 탭하면 출처 목록, 출처를 다시 탭하면 인용된 발췌문
- **릴레이**: 앱이 호출하는 고정 도메인. 페어링 코드와 토큰만 다루고 **Google 세션은 저장하지 않음**
- **커넥터**: 각 사용자의 PC에서 실행. 그 PC의 `notebooklm` CLI 세션으로 질문을 처리

```
폰 WebView ──/api/*──▶ 릴레이(Node) ──job──▶ 커넥터(각자 PC) ──▶ notebooklm CLI ──▶ NotebookLM
     │                  (토큰·페어링)          (Google 세션 보관)
     └── Even SDK ──▶ G2 안경 (576×288)
```

> NotebookLM은 2026년 7월 **Gemini Notebook**으로 이름이 바뀌었지만 같은 서비스입니다.
> 공개 REST API가 없어서, 웹 UI와 같은 비공개 RPC를 쓰는 커뮤니티 CLI
> [`notebooklm-py`](https://github.com/teng-lin/notebooklm-py)를 커넥터에서 구동합니다.

---

## 왜 앱 안에서 Google 로그인을 못 하나요?

- NotebookLM은 공개 OAuth/API가 없고 **Google 웹 세션 쿠키**가 필요합니다.
- Even 플러그인은 폰의 WebView에서 도는 웹앱이라 `google.com` 쿠키를 읽을 수 없고,
  Google은 임베디드 WebView 로그인을 막습니다.
- Even Hub 네트워크 화이트리스트는 **빌드마다 고정**이며 와일드카드가 없습니다.
  그래서 공개 앱은 사용자마다 다른 self-hosted 주소를 직접 호출할 수 없습니다.

그래서 **고정 릴레이 + 사용자 커넥터** 구조를 씁니다. 로그인은 각자 PC에서 한 번만 하고,
앱은 릴레이가 발급한 토큰으로 자기 커넥터에 질문만 전달합니다.

---

## 빠른 시작 (인증 없이 UI 확인)

```bash
# 이 저장소 루트에서 (vm1: /var/services/web/sw4u/even/notebooklm)
cd <이 저장소 루트>

npm install

# 터미널 1: 가짜 릴레이 (커넥터 없이 canned 응답)
npm run proxy:mock

# 터미널 2: Vite
npm run dev
```

<http://localhost:5174> 을 열면 바로 질문 UI가 나옵니다(연결 절차 생략).
패널 상단에 **MOCK** 배지가 뜨면 실제 NotebookLM을 호출하지 않는 상태입니다.

- `?notebook=mock` : 릴레이 없이 브라우저 안에서만 가짜 백엔드
- `?bridge=real` / `?mock=1` : Even 브리지 강제 선택

---

## 실제 연결 (릴레이 + 커넥터)

### 1. 커넥터 PC 준비 (Google 로그인이 있는 곳)

```bash
# 이 저장소를 클론한 경우
cd evenrealities
uv venv .venv
uv pip install --python .venv/bin/python "notebooklm-py[browser]"
npm run login          # Google 로그인 창
npm run auth           # status: ok 확인
```

로그인 없이 CLI만 전역 설치해도 됩니다.

```bash
uv tool install "notebooklm-py[browser]"
notebooklm login
notebooklm auth check --test
```

### 2. 릴레이 실행 (서버)

```bash
# 이 저장소 루트에서
npm run relay          # 기본 127.0.0.1:8788
```

커넥터가 **다른 PC**에서 접속한다면 릴레이를 그 PC에서 닿는 주소로 열고,
페어링 명령에 그 주소가 찍히도록 `PUBLIC_URL`을 지정합니다.

```bash
HOST=0.0.0.0 PUBLIC_URL=http://192.168.123.100:8788 npm run relay
```

- `PUBLIC_URL`은 커넥터가 접속할 릴레이 주소입니다.
- Tailscale/LAN/리버스 프록시 중 실제로 닿는 주소를 쓰세요.
- 공개 배포에서는 `PUBLIC_URL=https://relay.example.com` (HTTPS).

### 3. 앱에서 코드 받기

```bash
npm run dev
```

<http://localhost:5174> 을 열면 **NotebookLM 연결** 카드에 8자리 코드와 명령이 뜹니다.
(실기기는 아래 QR 절차로 접속)

### 4. 커넥터 연결

앱에 표시된 명령을 커넥터 PC에서 실행합니다.

```bash
# 저장소를 클론한 PC
npm run connector -- --relay http://192.168.123.100:8788 --code ABCD-EFGH

# 또는 npx (전역 CLI가 PATH에 있는 경우)
npx -y github:dikafryo/evenrealities --relay http://192.168.123.100:8788 --code ABCD-EFGH
```

- 코드는 **10분간 1회용**입니다.
- 커넥터는 성공하면 `~/.config/even-notebooklm/connector.json`에 토큰을 저장합니다.
  다음부터는 `npm run connector`만 실행하면 됩니다.
- 앱은 2초마다 연결 상태를 확인하고, 연결되면 자동으로 질문 화면으로 바뀝니다.

### 5. 연결 해제

앱의 **연결 해제**를 누르면 릴레이에서 사용자 토큰이 삭제되고 커넥터도 다음 poll에서 종료됩니다.
PC에서 커넥터를 끄려면 `Ctrl-C`.

---

## 맥에서 클론하기

```bash
git clone https://github.com/dikafryo/evenrealities.git
cd evenrealities
```

기본 브랜치는 `evenrealities`이고, 이 앱이 저장소 루트에 있습니다.

```bash
uv venv .venv
uv pip install --python .venv/bin/python "notebooklm-py[browser]"
npm run login
```

로그인 후 커넥터를 실행하면 됩니다(위 4번). vm1 릴레이에 접속하려면
`--relay http://192.168.123.100:8788`처럼 vm1에서 닿는 주소를 넣으세요.

---

## 실기기(G2)에서 실행

```bash
npm run relay
npm run dev
npx evenhub qr --url "http://192.168.123.100:5174"
```

폰의 Even Realities 앱 → Even Hub 탭 → **Scan QR** 로 스캔합니다.

- 폰은 **Vite(5174)에만** 접속하고, Vite가 `/api`를 릴레이(8788)로 넘깁니다.
- 커넥터는 폰이 아니라 **로그인한 PC**에서 실행합니다.
- Tailscale: `npx evenhub qr --url "http://vm1.taila677f1.ts.net:5174"`.
  `vite.config.ts`의 `allowedHosts`에 ts.net 이름이 등록되어 있습니다.

> 프로덕션 `app.json`은 `https://even.sw4u.kr`만 허용합니다. 위 QR 개발은 개발용
> 화이트리스트가 있는 별도 빌드에서만 동작합니다. 안경 테스트는 아래 베타 설치를 쓰세요.

### 베타 앱으로 안경에서 테스트

1. Even Hub 테스터 초대를 수락합니다(`evenhub testers` 상태가 `Active`).
2. 폰의 Even 앱 → Even Hub → **Even NotebookLM** 베타 빌드를 설치합니다.
3. 맥에서 커넥터를 실행합니다.
   ```bash
   cd evenrealities
   npm run login        # 아직 안 했다면
   npm run connector -- --relay https://even.sw4u.kr/notebooklm --code <앱에 뜬 코드>
   ```
4. 앱에서 노트북을 고르고 질문하면 안경에 답변과 출처가 표시됩니다.

커넥터가 꺼지면 앱은 `OFFLINE`이 됩니다. `npm run connector`만 다시 실행하면
저장된 토큰으로 재연결됩니다.

### `.ehpk`로 배포할 때

- `app.json`의 네트워크 화이트리스트에 **릴레이 도메인**을 추가합니다.
  (예: `https://even.sw4u.kr` — 와일드카드 불가)
- 앱이 릴레이를 직접 호출하려면 빌드 시 `VITE_NOTEBOOK_API=https://even.sw4u.kr/notebooklm`를 줍니다.
- `VITE_NOTEBOOK_API=... npm run pack` → `even-notebooklm.ehpk`
- `.ehpk`에는 세션·토큰·서버 설정이 들어가지 않습니다. 연결 토큰은 실행 후 localStorage에만 저장됩니다.

이 서버에 배포한 예:

```bash
# 릴레이 (172.18.0.1:8788 → NPM/nginx가 https://even.sw4u.kr/notebooklm 로 노출)
docker run -d --name even-notebooklm-relay --restart unless-stopped \
  -p 172.18.0.1:8788:8788 \
  -v /var/services/web/sw4u/even/notebooklm/server:/app/server:ro \
  -v even-notebooklm-relay-state:/state \
  -e HOST=0.0.0.0 -e PORT=8788 \
  -e PUBLIC_URL=https://even.sw4u.kr/notebooklm \
  -e RELAY_STATE_FILE=/state/relay-state.json \
  node:24-alpine node /app/server/relay.mjs

# 앱 빌드
VITE_NOTEBOOK_API=https://even.sw4u.kr/notebooklm npm run pack
```

nginx `even.sw4u.kr` vhost의 `/notebooklm/` location:

```nginx
location /notebooklm/ {
    proxy_pass http://172.18.0.1:8788/;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_read_timeout 60s;
    proxy_send_timeout 60s;
    proxy_buffering off;
}
```

릴레이 코드를 바꾼 뒤에는 `docker restart even-notebooklm-relay`로 반영합니다.
상태 볼륨(`even-notebooklm-relay-state`)에는 해시된 토큰만 있으므로 삭제하지 않아도 됩니다.

### Even Hub 업로드

```bash
./node_modules/.bin/evenhub login      # 최초 1회, 브라우저/이메일 인증

./node_modules/.bin/evenhub create even-notebooklm.ehpk \
  --package-id com.dikafryo.evennotebooklm \
  --name "Even NotebookLM" \
  --tagline "내 NotebookLM 자료에 질문하고 안경에서 근거와 함께 보기" \
  --description-file assets/store-description.md \
  --icon assets/icon-24.png
```

- 아이콘은 24×24 PNG여야 하고, 보이는 픽셀은 모두 불투명 `#F4F4F4`, 2×2 블록으로 묶여야 합니다.
- `create`는 앱과 초기 Draft 빌드를 만듭니다. 공개 전환은 Even Hub 포털에서 합니다.
- 비공개 테스트는 `evenhub promote <version> --to beta` 후 `evenhub testers add <email>`.
- 새 빌드는 `evenhub upload even-notebooklm.ehpk -m "변경 내용"`.

---

## 안경 화면과 조작

```
┌──────────────────────────────┐
│ 데모: 연구 노트         READY│  헤더 (밝기 3)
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
| 탭 | 출처 목록 (인용이 있을 때) / 오류 시 재질문 |
| 길게 누르기 | 같은 질문 다시 |
| 더블탭 | 뒤로 / 루트에서는 종료 확인 |

연결 전에는 안경에 `LINK`와 페어링 코드가, 커넥터가 꺼져 있으면 `OFFLINE` 안내가 뜹니다.
레이아웃은 세션 내내 고정이라 답변 도착 시 `textContainerUpgrade`로만 갱신합니다.

---

## 릴레이 API

| 메서드 | 경로 | 인증 | 설명 |
| --- | --- | --- | --- |
| `POST` | `/pair` | — | `{ pairId, code, expiresAt, command, localCommand }` |
| `GET` | `/pair/:id` | — | `{ status: waiting\|connected\|expired, token? }` |
| `POST` | `/connector/attach` | 코드 | 커넥터 토큰 발급 |
| `GET` | `/connector/jobs` | 커넥터 Bearer | long-poll (25초) |
| `POST` | `/connector/result` | 커넥터 Bearer | 작업 결과 |
| `GET` | `/notebooks` | 앱 Bearer | 노트북 목록 |
| `POST` | `/ask` | 앱 Bearer | `202 { status: pending, jobId }` |
| `GET` | `/ask/:jobId` | 앱 Bearer | `{ status: pending\|done\|error, ... }` |
| `POST` | `/unlink` | 앱 Bearer | 연결 해제 |
| `GET` | `/health` | — | `{ ok, relay, mock, connectors }` |

- `/ask`는 작업을 큐에 넣고 즉시 `jobId`를 돌려줍니다. 앱은 `/ask/:jobId`를 짧게 폴링하므로
  프록시의 긴 응답 타임아웃에 의존하지 않습니다. 결과는 5분간 보관됩니다.
- 릴레이는 Google 세션을 저장하지 않습니다. 상태 파일에는 **해시된 토큰과 페어링 코드**만 남습니다.
- 질문/답변은 메모리에서 중계되며 질문 본문은 로그에 남기지 않습니다(길이만).
- 페어링 코드는 10분·1회용, `/pair`와 `/connector/attach`는 IP당 분당 10회로 제한합니다.
- 커넥터가 꺼져 있으면 앱은 `CONNECTOR_OFFLINE`을 받고, 45초 이상 poll이 없으면 오프라인으로 판단합니다.

---

## 구조

```
notebooklm/
├─ src/
│  ├─ features/ask/
│  │  ├─ panel.ts            폰 UI: 페어링 카드 + 질문/답변
│  │  ├─ controller.ts       페어링 폴링, 질문 오케스트레이션
│  │  ├─ render.ts           안경 문구 (LINK/OFFLINE 상태 포함)
│  │  └─ ...
│  ├─ services/notebook.ts   릴레이 클라이언트 (토큰·pair API)
│  └─ ...
├─ server/
│  ├─ relay.mjs              공개 릴레이: 페어링·토큰·long-poll
│  └─ notebook-core.mjs      로컬 CLI 실행 (커넥터만 사용)
├─ connector/
│  └─ connect.mjs            사용자 PC에서 실행하는 커넥터
├─ scripts/notebooklm.sh     로컬 venv CLI 래퍼
└─ app.json / vite.config.ts
```

---

## 스크립트

| 명령 | 설명 |
| --- | --- |
| `npm run dev` | Vite 개발 서버 (5174) |
| `npm run relay` | 릴레이 (8788) |
| `npm run proxy` | `relay` 별칭 |
| `npm run proxy:mock` | 커넥터 없이 canned 응답 |
| `npm run connector -- --relay <url> --code <code>` | 커넥터 페어링/실행 |
| `npm run auth` | 커넥터 PC의 `notebooklm auth check --test` |
| `npm run login` | Google 로그인 |
| `npm test` | vitest (렌더·릴레이 클라이언트) |
| `npm run build` | `tsc --noEmit` + Vite 빌드 |
| `npm run pack` | `.ehpk` 패키징 |
| `npm run shot -- --question "..."` | 헤드리스 스크린샷 |

---

## 설정

릴레이 (`npm run relay`):

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `PORT` | `8788` | 릴레이 포트 |
| `HOST` | `127.0.0.1` | 바인딩. 다른 PC의 커넥터를 받으려면 `0.0.0.0` |
| `PUBLIC_URL` | — | 커넥터가 접속할 릴레이 주소. 페어링 명령에 사용 |
| `CONNECTOR_COMMAND` | `npx -y github:dikafryo/evenrealities` | 앱에 표시할 커넥터 명령 |
| `RELAY_STATE_FILE` | `server/.relay-state.json` | 해시된 토큰·페어링 상태 |
| `ALLOWED_ORIGIN` | `*` | CORS |
| `PROXY_MOCK` | — | `1`이면 커넥터 없이 canned 응답 |

커넥터/코어 (`npm run connector`, `server/notebook-core.mjs`):

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `NOTEBOOKLM_BIN` | 자동 | CLI 경로. `.venv/bin/notebooklm` → `PATH` |
| `NOTEBOOKLM_HOME` | `~/.notebooklm` | 인증 파일 위치 |
| `NOTEBOOKLM_PROFILE` | `default` | CLI 프로필 이름 |
| `ASK_SUFFIX` | 내장 문장 | NotebookLM에 덧붙이는 "안경용으로 짧게" 지시 |
| `ASK_TIMEOUT_MS` | `120000` | CLI 질문 타임아웃 |
| `LIST_TIMEOUT_MS` | `60000` | 노트북·소스 목록 타임아웃 |
| `CONNECTOR_CONFIG` | `~/.config/even-notebooklm/connector.json` | 커넥터 토큰 저장 위치 |

`npm run relay`는 `.env.local`을 자동으로 읽습니다(`--env-file-if-exists`).
`.env*` 파일은 저장소에 커밋하지 마세요.

---

## 주의사항

**비공식 API**: Google이 공개하지 않은 NotebookLM 웹 RPC를 사용합니다.
Google이 내부 엔드포인트를 바꾸면 `notebooklm-py` 업데이트가 필요할 수 있습니다.

**릴레이의 신뢰 범위**: 릴레이는 Google 세션을 갖지 않지만, 질문과 답변이 메모리를 거칩니다.
공개 릴레이는 HTTPS로 운영하고, 로그에 본문을 남기지 마세요.

**쿼터**: NotebookLM 계정의 채팅 한도를 그대로 씁니다. 사용자별 분당 20회 제한이 릴레이에 있습니다.

**프라이버시**: 질문과 답변은 사용자의 커넥터 PC에서 NotebookLM(Google)으로 전송됩니다.
릴레이는 중계만 합니다.

**한글 글리프**: G2 펌웨어 폰트에 한글이 있는지는 실기기에서 확인해야 합니다.
없으면 답변이 조용히 사라집니다. 헤더·푸터 상태 문구는 일부러 ASCII만 씁니다.

**공개 배포**: `app.json` 화이트리스트는 빌드마다 고정입니다. 릴레이 도메인을 정한 뒤
`app.json`에 추가하고 `npm run pack`하세요. 사용자별 self-hosted 주소를 자유롭게 받으려면
앱을 사용자별로 빌드해야 합니다(화이트리스트 제약).

---

## 문제 해결

| 증상 | 확인 |
| --- | --- |
| 앱에 코드가 안 뜸 | 릴레이 실행 여부, `/health`의 `relay`, Vite `/api` 프록시 |
| `CONNECTOR_OFFLINE` | 커넥터 PC에서 `npm run connector` 실행, `--relay` 주소 확인 |
| `NO AUTH` | 커넥터 PC에서 `npm run auth` / `npm run login` |
| 코드가 만료됨 | 앱에서 "새 코드 받기" 후 커넥터를 새 코드로 재실행 |
| 커넥터가 401 | 연결이 해제됨. 앱에서 새 코드를 받아 다시 실행 |
| 한글이 안 보임 | G2 글리프 문제. 폰 패널의 답변 텍스트 확인 |
| `CLI_MISSING` | 커넥터 PC에 notebooklm-py 설치 또는 `NOTEBOOKLM_BIN` 지정 |

---

## 참고

- Even Hub 문서: <https://hub.evenrealities.com/docs/get-started/overview>
- 네트워킹(화이트리스트): <https://hub.evenrealities.com/docs/build/networking>
- notebooklm-py: <https://github.com/teng-lin/notebooklm-py>
