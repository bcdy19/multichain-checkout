# Multichain Checkout

Solana와 EVM 테스트넷에서 스테이블코인(USDC) 결제를 받는 결제 서비스입니다. 가맹점은 주문마다 결제 링크를 만들고, 고객은 원하는 체인에서 결제합니다.

이 프로젝트가 집중하는 질문은 하나입니다.

> **"화면에 '결제 완료'라고 뜬 이 주문, 왜 믿을 수 있나요?"**

블록에 포함된 결제도 체인 재구성(reorg)으로 사라질 수 있고, 인덱서는 언제든 꺼질 수 있으며, 가맹점 서버는 webhook을 못 받을 수 있습니다. 이 서비스는 그런 상황에서도 **결제 한 건이 정확히 한 번, 확정된 뒤에만** 주문을 완료시키도록 설계했습니다.

![결제가 reorg로 빠졌다가 같은 트랜잭션으로 재포함되어 한 번만 확정되는 주문 상세 화면](docs/images/order-reorg-timeline.jpg)

## 시연: reorg가 일어나도 한 번만 결제 처리

로컬 Anvil 체인에서 실제 reorg를 일으키는 스크립트입니다 (`npm run demo:reorg`).

```text
Order 72da4cb0-… — 10 USDC

1. Pay the order
   tx 0xe958f7f3… mined in block 5
   order: confirming  payment: observed @ block 5

2. Reorg: replace block 5 with a block that does not contain the payment
   order: pending     payment: orphaned @ block 5

3. The same signed transaction is included again in a later block
   same tx hash — now in block 6
   order: confirming  payment: observed @ block 6

4. Mine 3 more blocks so the payment's block is final
   order: paid        payment: finalized @ block 6

Payment history:
   observed     block 5
   reorged-out  block 5
   reincluded   block 6
   finalized    block 6

Payments recorded for this order: 1  (one transaction, counted once)
```

같은 시간 가맹점 서버(`npm run demo:receiver`)는 서명이 검증된 이벤트 4개를 순서대로 받습니다.

```text
✓ order.payment_detected   order 72da4cb0-…  10 USDC
✓ order.payment_reverted   order 72da4cb0-…  10 USDC
✓ order.payment_detected   order 72da4cb0-…  10 USDC
✓ order.paid               order 72da4cb0-…  10 USDC
```

상품을 내보내도 되는 신호인 `order.paid`는 블록이 확정된 뒤 **한 번만** 나갑니다.

## 실결제 검증

시뮬레이션이나 스크립트가 아니라 **실제 브라우저 지갑으로 결제해 끝까지 확인한 기록**입니다.

| 체인 | 지갑 | 결제 방식 | 결과 |
| --- | --- | --- | --- |
| Solana Devnet (퍼블릭 테스트넷) | Phantom 브라우저 확장 | Solana Pay 트랜잭션 요청. 서버가 주문 reference를 넣은 USDC 전송 트랜잭션을 만들고, 지갑은 서명·전송만 | 감지 → finalized → `order.paid` webhook · [Solana Explorer에서 보기](https://explorer.solana.com/tx/38jreUxdA5NEDLXtGb1f9KUrxD1HGvVKeXdjRUg4waW4CpLY4dC9KzaVc5HN9de2p5Svfc1ZKiHdAMEKZ9njLMLk?cluster=devnet) |
| 로컬 Anvil (chain 31337) | MetaMask | EIP-2612 permit 서명 1번 + `payWithPermit` 트랜잭션 1번. approve 트랜잭션 없음 | 블록 91에서 감지 → 3블록 뒤 finalized → `order.payment_detected`, `order.paid` webhook |

**Solana Devnet** — 1 USDC. 누구나 위 Explorer 링크로 체인 기록을 확인할 수 있습니다.

![Solana Devnet에서 Phantom으로 결제한 주문 상세: 블록 527894941에서 감지·확정](docs/images/devnet-payment.jpg)

**로컬 Anvil + MetaMask** — 5 USDC. 감지와 확정이 별도 단계로 기록됩니다.

![로컬 Anvil에서 MetaMask로 결제한 주문 상세: 블록 91에서 감지 후 확정](docs/images/anvil-metamask-payment.jpg)

같은 시간 가맹점 서버가 받은 서명된 이벤트입니다.

```text
✓ order.payment_detected   order d27b72b1-…  5 USDC
✓ order.paid               order d27b72b1-…  5 USDC
```

### 실제 지갑을 붙이며 고친 것

테스트 코드로는 드러나지 않던 문제들입니다.

| 증상 | 원인 | 해결 |
| --- | --- | --- |
| Phantom: `Transaction message version 107 deserialization is not supported` | 서명 영역 없이 메시지만 보냄 | 빈 서명 슬롯을 포함한 **전체 직렬화 트랜잭션**을 base58로 전달 ([solana.ts](web/src/solana.ts)) |
| 결제 버튼을 누르면 MetaMask 대신 Phantom이 뜸 | Phantom도 `window.ethereum`을 차지함 | **EIP-6963** 지갑 탐색으로 설치된 지갑 목록을 받아 MetaMask 우선 ([wallet.ts](web/src/wallet.ts)) |
| `could not coalesce error` | ethers가 분류하지 못한 지갑 오류를 감싼 문구 | 안쪽의 지갑 원본 메시지를 꺼내 화면에 표시 |
| `The requested account and/or method has not been authorized` (4100) | MetaMask는 사이트 권한을 **체인별로** 줌. 새로 추가된 체인에는 권한이 없음 | 체인 전환 뒤 권한 재확인, 4100이면 권한을 다시 요청하고 한 번 재시도 |
| Solana에서 `order.payment_detected` 없이 `order.paid`만 옴 | 워처가 결제를 처음 발견했을 때 이미 finalized 상태 | 정상 동작. 감지와 확정이 같은 주기에 처리됨 (EVM은 두 단계로 분리되어 이벤트 2개) |

**아직 하지 못한 것**: 퍼블릭 EVM 테스트넷(Amoy·Sepolia·Fuji) 실결제. 가스용 네이티브 토큰 faucet 대부분이 메인넷 잔액을 요구해 라우터를 배포하지 못했습니다. 읽기 경로(`finalized` 태그, `eth_getLogs` 범위 제한, Circle USDC의 permit 도메인)는 각 체인 RPC에서 확인했고, 배포는 `npm run deploy:router -- polygon` 한 번이면 됩니다.

## 무엇을 어떻게 해결했나

| 문제 | 해결 | 코드 | 검증 |
| --- | --- | --- | --- |
| 블록에 포함된 결제가 reorg로 사라짐 | 결제를 `observed → finalized` 두 단계로 관리. `order.paid`는 finality 이후에만 | [settlement.ts](src/domain/settlement.ts) | [ADR 0001](docs/decisions/0001-finality-before-fulfilment.md) |
| 인덱서가 꺼진 사이 reorg가 일어나면 알림(`removed` 로그)을 못 받음 | 미확정 구간 블록 해시를 저장하고 매 틱 비교 → 공통 조상까지 되돌림 | [indexer.ts](src/chains/evm/indexer.ts) | `detects a reorg that happened while the indexer was not running` |
| 재포함된 트랜잭션이 두 번 합산됨 | 결제 식별자 = `(network, tx_hash, tx 내 순번)`. 블록이 바뀌어도 같은 행 | [payments.ts](src/domain/payments.ts) | `reverts a payment whose block is replaced, then counts it once…` |
| 저장 실패에도 수집 커서가 앞서감 | 결제 저장·블록 해시·확정·정산·커서 이동을 **한 DB 트랜잭션**으로 | [indexer.ts](src/chains/evm/indexer.ts) | `catches up… re-reading a range never double counts` |
| 같은 주문에 여러 번/여러 체인으로 결제 | 첫 유효 결제만 승인, 나머지는 `duplicate`. DB 부분 유니크 인덱스로도 강제 | [001_init.sql](src/db/migrations/001_init.sql) | `keeps one accepted payment per order…` |
| 늦게 발견한 정상 결제를 "기한 초과"로 오판 | 기한은 인덱서가 본 시각이 아니라 **블록 타임스탬프**로 판정 | [settlement.ts](src/domain/settlement.ts) | `classifies a payment mined after the deadline as late…` |
| 상태 변경과 webhook 발송 사이에 장애 | 트랜잭셔널 아웃박스 + `SKIP LOCKED` 임대 + 지수 백오프 + HMAC 서명 | [dispatcher.ts](src/webhooks/dispatcher.ts) | [webhooks.test.ts](test/integration/webhooks.test.ts) |
| 주문 생성 API 재시도로 주문 중복 생성 | `Idempotency-Key` + advisory lock으로 동시 요청 직렬화 | [orders.ts](src/domain/orders.ts) | `serializes concurrent requests that share an Idempotency-Key` |
| approve + pay, 서명 두 번 | EIP-2612 `payWithPermit`. 서명을 가로챈 선제 `permit`에도 결제가 실패하지 않음 | [PaymentRouter.sol](contracts/src/PaymentRouter.sol) | `test_PayWithPermit_StillPaysWhenPermitWasFrontRun` |
| 수수료를 떼는 토큰으로 금액보다 적게 입금 | 라우터가 가맹점 잔액 변화를 확인한 뒤에만 이벤트 발생 | [PaymentRouter.sol](contracts/src/PaymentRouter.sol) | `test_RevertWhen_TokenTakesAFee` |

자세한 설계는 [아키텍처 문서](docs/architecture.md)와 [설계 결정 기록(ADR)](docs/decisions/)에 정리했습니다.

## 구성

```mermaid
flowchart LR
  EVM[(EVM 테스트넷 / Anvil)] -- eth_getLogs + 블록 헤더 --> IDX[EVM 인덱서]
  SOL[(Solana Devnet)] -- reference 조회 --> SW[Solana 워처]
  IDX & SW -- 한 트랜잭션 --> DB[(PostgreSQL)]
  DB -- outbox --> DSP[Webhook 디스패처] -- 서명된 POST --> M[가맹점 서버]
  WEB[React 콘솔 / 결제 페이지] <--> API[Fastify API] <--> DB
```

| 영역 | 기술 |
| --- | --- |
| 서버 | Node.js 22, TypeScript, Fastify, zod, PostgreSQL(`pg`, SQL 마이그레이션) |
| 체인 | ethers v6 (EVM), Solana JSON-RPC 직접 파싱, Solidity 0.8.28 |
| 웹 | React 19, React Router, TanStack Query, Vite |
| 테스트 | Vitest(단위·통합), Foundry(컨트랙트·퍼징), Anvil, Docker Compose |
| 지원 체인 | Solana Devnet, Polygon Amoy, Ethereum Sepolia, Avalanche Fuji, 로컬 Anvil |

![가맹점 콘솔 개요](docs/images/overview.jpg)

## 빠른 시작 (로컬, 지갑·테스트 토큰 불필요)

Node.js 22 이상과 Docker가 필요합니다.

```bash
npm ci
docker compose up -d --wait postgres anvil
npm run local:setup        # Anvil에 MockUSDC·PaymentRouter 배포, .env 작성
npm run build && npm start # http://127.0.0.1:3000
```

다른 터미널에서 시연을 실행합니다.

```bash
npm run demo:reorg
```

webhook까지 보려면 `.env`에 `WEBHOOK_URL=http://127.0.0.1:4000/webhooks`와 16자 이상의 `WEBHOOK_SECRET`을 넣고 서버를 다시 시작한 뒤, `npm run demo:receiver`를 띄워 둡니다. `npm run demo:receiver -- --fail`로 띄우면 수신 실패와 재시도를 콘솔의 **Webhooks** 화면에서 볼 수 있습니다.

브라우저 지갑(MetaMask)으로 직접 결제해 보려면 내 주소에 테스트 ETH와 USDC를 넣습니다. 개인키를 가져올 필요는 없습니다.

```bash
npm run local:fund -- 0x내지갑주소   # 10 ETH + 100 테스트 USDC
```

결제 페이지에서 **Anvil (local)**을 고르면 지갑에 네트워크가 추가됩니다. Anvil은 트랜잭션이 들어올 때만 블록을 만들므로, 결제 후 `npm run local:mine`으로 블록 3개를 쌓으면 결제가 확정됩니다.

개발 중에는 `npm run dev`(서버)와 `npm run dev:web`(Vite, http://127.0.0.1:5173)을 함께 씁니다.

## 테스트

```bash
npm test                   # 단위 테스트 (Solana 파싱, 정산 규칙, 금액, 서명)
npm run test:integration   # Postgres + Anvil 통합 테스트 (reorg, 재시작, webhook, API)
npm run test:contracts     # Foundry 테스트 (Docker로 실행, 호스트 설치 불필요)
npm run typecheck
```

통합 테스트는 `checkout_test` 데이터베이스를 따로 만들어 쓰고, Anvil의 `evm_snapshot`/`evm_revert`로 실제 reorg를 일으킵니다. GitHub Actions에서 세 가지가 모두 돕니다 ([ci.yml](.github/workflows/ci.yml)).

## 퍼블릭 테스트넷에서 실제 결제받기

모든 설정은 [.env.example](.env.example)에 있습니다. 실제 자금은 쓰지 않습니다.

**Solana Devnet** — `SOLANA_RECIPIENT`에 내 Devnet 지갑 주소를 넣으면 켜집니다. 결제자는 [Devnet SOL](https://faucet.solana.com/)과 [테스트 USDC](https://faucet.circle.com/)가 필요하고, 가맹점 주소에도 테스트 USDC를 한 번 받아 토큰 계정을 만들어 둡니다. 결제 페이지에서 Phantom 같은 브라우저 확장 지갑으로 바로 결제하거나, QR을 Solana Pay를 지원하는 모바일 지갑으로 스캔합니다. 모바일 지갑도 Devnet으로 설정되어 있어야 합니다.

**EVM 테스트넷** — `EVM_MERCHANT_ADDRESS`를 정하고 체인마다 라우터를 배포합니다. 배포 키는 테스트넷 전용 키를 셸에만 잠깐 올립니다.

```bash
read -r -s EVM_DEPLOYER_PRIVATE_KEY && export EVM_DEPLOYER_PRIVATE_KEY
npm run deploy:router -- polygon      # ethereum, avalanche도 같은 방식
unset EVM_DEPLOYER_PRIVATE_KEY
```

배포 결과는 `.env`에 저장되고, 서버를 다시 시작하면 해당 체인 인덱싱이 시작됩니다. 결제 페이지에서 브라우저 지갑으로 서명 한 번(permit) + 트랜잭션 한 번으로 결제합니다.

## API

가맹점 API는 콘솔 세션 쿠키 또는 `Authorization: Bearer $MERCHANT_API_KEY`로 인증합니다.

| 메서드 | 경로 | 설명 |
| --- | --- | --- |
| `POST` | `/api/orders` | 주문 생성. `Idempotency-Key` 헤더 지원 |
| `GET` | `/api/orders?status=&q=` | 주문 목록 (`pending`/`confirming`/`paid`/`expired`/`review`) |
| `GET` | `/api/orders/:id` | 주문 상세, 결제 생애주기 이력, webhook 전달 상태 |
| `POST` | `/api/orders/:id/review` | 리뷰 대상 결제 처리 기록 |
| `GET` | `/api/networks/status` | 체인별 head·finalized·인덱싱 높이·reorg 횟수 |
| `GET` | `/api/webhooks` · `POST /api/webhooks/:id/retry` | 전달 목록 · 재전송 |
| `GET` | `/api/checkout/:id` · `/api/checkout/:id/qr` | 고객용 공개 결제 정보 · Solana Pay QR |
| `GET` · `POST` | `/api/checkout/:id/solana-pay` | Solana Pay 트랜잭션 요청 (지갑이 서명할 전송 트랜잭션 생성) |

Webhook 이벤트: `order.payment_detected`, `order.paid`, `order.payment_reverted`, `payment.requires_review`. 서명 검증 예시는 [webhook-receiver.ts](scripts/webhook-receiver.ts)에 있습니다.

## 디렉터리

```text
contracts/      PaymentRouter, MockUSDC, Foundry 테스트
src/
  chains/       EVM 인덱서, Solana 워처, JSON-RPC 클라이언트, 워커 루프
  domain/       주문, 결제 기록, 정산(classify) 규칙
  webhooks/     아웃박스 디스패처, HMAC 서명
  http/         Fastify 앱, 가맹점 인증
  db/           커넥션 풀, SQL 마이그레이션
web/            React 가맹점 콘솔과 고객 결제 페이지
scripts/        로컬 셋업·지갑 충전, 라우터 배포, reorg 시연, webhook 수신 예시
test/           unit/, integration/
docs/           아키텍처, ADR, 스크린샷
```

## 한계와 다음 단계

- **단일 가맹점**: 계정·API 키 관리, 멀티 테넌시는 범위 밖입니다. 콘솔 세션은 메모리에 있어 재시작하면 다시 로그인합니다.
- **Solana 조회 비용**: 열린 주문 수만큼 RPC를 호출합니다. 가맹점 토큰 계정 서명을 커서로 따라가는 방식으로 바꿀 수 있습니다 ([ADR 0005](docs/decisions/0005-solana-reference-polling.md)).
- **체인 간 송금**: 고객은 Solana로 내고 가맹점은 Polygon에서 받는 흐름(Circle CCTP)을 다음 단계로 계획하고 있습니다.
- 감사(audit)받지 않은 테스트넷용 코드입니다.
