# Multichain Checkout

Solana와 EVM 테스트넷에서 USDC 결제를 받는 결제 서비스입니다. 가맹점이 주문마다 결제 링크를 만들면, 고객이 원하는 체인을 골라 결제합니다.

블록체인 결제는 트랜잭션이 블록에 들어갔다고 끝나지 않습니다. 블록이 reorg로 바뀌면 결제가 사라질 수 있고, 인덱서가 중간에 꺼질 수도 있고, 가맹점 서버가 webhook을 놓칠 수도 있습니다. 이 프로젝트는 이런 상황에서도 결제 한 건을 한 번만, 블록이 확정된 뒤에만 주문에 반영하는 데 초점을 맞췄습니다.

![결제가 reorg로 빠졌다가 같은 트랜잭션으로 재포함되어 한 번만 확정되는 주문 상세 화면](docs/images/order-reorg-timeline.jpg)

## reorg 시연

`npm run demo:reorg`는 로컬 Anvil에서 실제로 reorg를 일으킵니다. 결제가 들어 있는 블록을 결제가 없는 블록으로 바꾼 뒤, 같은 트랜잭션이 다음 블록에 다시 포함되게 합니다.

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

그동안 가맹점 서버(`npm run demo:receiver`)가 받은 이벤트입니다. 모두 서명 검증을 통과했습니다.

```text
✓ order.payment_detected   order 72da4cb0-…  10 USDC
✓ order.payment_reverted   order 72da4cb0-…  10 USDC
✓ order.payment_detected   order 72da4cb0-…  10 USDC
✓ order.paid               order 72da4cb0-…  10 USDC
```

가맹점이 출고 신호로 쓰는 `order.paid`는 블록이 확정된 뒤 한 번만 나갑니다.

## 실결제 검증

브라우저 지갑으로 직접 결제해서 확정과 webhook 수신까지 확인했습니다.

| 체인 | 지갑 | 결제 방식 | 결과 |
| --- | --- | --- | --- |
| Solana Devnet | Phantom (브라우저 확장) | Solana Pay 트랜잭션 요청. 서버가 reference를 넣은 전송 트랜잭션을 만들고 지갑은 서명만 함 | 감지, 확정, `order.paid` 수신 ([Explorer](https://explorer.solana.com/tx/38jreUxdA5NEDLXtGb1f9KUrxD1HGvVKeXdjRUg4waW4CpLY4dC9KzaVc5HN9de2p5Svfc1ZKiHdAMEKZ9njLMLk?cluster=devnet)) |
| Ethereum Sepolia | MetaMask | permit 서명 1번 + `payWithPermit` 트랜잭션 1번 (approve 없음) | 블록 12248713에서 감지, 약 14분 뒤 `finalized` 태그로 확정, webhook 2건 수신 ([Etherscan](https://sepolia.etherscan.io/tx/0xcd353e93f00b16339225719dc34f053711e789a71613b4e65744e17a3a9e0fc2)) |
| Base Sepolia (L2) | MetaMask | permit 서명 1번 + `payWithPermit` 트랜잭션 1번 (approve 없음) | 블록 65946701에서 감지, 27분 뒤 `finalized` 태그로 확정, webhook 2건 수신 ([Basescan](https://sepolia.basescan.org/tx/0xb665879764fc3f8e1fcdccebb6e977f5c92b029ad314146cc4dc4ffc2fe4d418)) |
| 로컬 Anvil | MetaMask | permit 서명 1번 + `payWithPermit` 트랜잭션 1번 (approve 없음) | 블록 91에서 감지, 3블록 뒤 확정, webhook 2건 수신 |

퍼블릭 테스트넷 결제는 위 Explorer, Basescan, Etherscan 링크에서 누구나 확인할 수 있습니다.

Solana Devnet에서 1 USDC를 결제한 주문입니다.

![Solana Devnet에서 Phantom으로 결제한 주문 상세: 블록 527894941에서 감지·확정](docs/images/devnet-payment.jpg)

Ethereum Sepolia에서 MetaMask로 2 USDC를 결제한 주문입니다. 결제는 몇 초 만에 감지됐고, 블록이 노드의 `finalized` 기준선 아래로 내려간 약 14분 뒤에 확정됐습니다. 그동안 주문은 "확인 중" 상태로 남아 있습니다.

![Ethereum Sepolia에서 MetaMask로 결제한 주문 상세: 블록 12248713에서 감지, 약 14분 뒤 확정](docs/images/sepolia-payment.jpg)

이때 가맹점 서버가 받은 이벤트입니다. 감지와 확정 사이에 14분 간격이 있습니다.

```text
16:09:03  ✓ order.payment_detected   order c75dbc9f-…  2 USDC
16:23:11  ✓ order.paid               order c75dbc9f-…  2 USDC
```

Base Sepolia에서 3 USDC를 결제한 주문입니다. L2의 `finalized`는 batch가 L1에 올라가고 그 L1 블록이 확정될 때까지 기다려야 해서, L1인 Sepolia(14분)보다 긴 27분이 걸렸습니다. 확정 기준을 고른 이유는 [ADR 0006](docs/decisions/0006-l2-finality-base.md)에 있습니다.

![Base Sepolia에서 MetaMask로 결제한 주문 상세: 블록 65946701에서 감지, 27분 뒤 확정](docs/images/base-payment.jpg)

로컬 Anvil에서는 같은 흐름을 블록 3개 깊이로 확정합니다.

![로컬 Anvil에서 MetaMask로 결제한 주문 상세: 블록 91에서 감지 후 확정](docs/images/anvil-metamask-payment.jpg)

### 실제 지갑을 붙이면서 고친 것

단위·통합 테스트에서는 보이지 않던 문제들입니다.

| 증상 | 원인 | 해결 |
| --- | --- | --- |
| Phantom: `Transaction message version 107 deserialization is not supported` | 서명 영역 없이 메시지만 보냄 | 빈 서명 슬롯까지 포함한 직렬화 트랜잭션 전체를 base58로 전달 ([solana.ts](web/src/solana.ts)) |
| 결제 버튼을 누르면 MetaMask 대신 Phantom이 뜸 | Phantom도 `window.ethereum`을 차지함 | EIP-6963으로 설치된 지갑 목록을 받아 MetaMask를 먼저 사용 ([wallet.ts](web/src/wallet.ts)) |
| `could not coalesce error` | ethers가 분류하지 못한 지갑 오류를 감싼 문구 | 감싸진 안쪽의 지갑 오류 메시지를 꺼내 표시 |
| `The requested account and/or method has not been authorized` (4100) | MetaMask는 사이트 권한을 체인마다 따로 줌. 새로 추가한 체인에는 권한이 없음 | 체인 전환 뒤 권한을 다시 확인하고, 4100이면 권한 요청 후 한 번 재시도 |
| Solana에서 `order.payment_detected` 없이 `order.paid`만 옴 | 워처가 결제를 처음 발견했을 때 이미 finalized 상태 | 정상 동작. 감지와 확정이 같은 주기에 처리됨 (EVM은 단계가 나뉘어 이벤트 2건) |

Polygon Amoy와 Avalanche Fuji는 Sepolia·Base와 같은 코드로 동작하지만 아직 실결제는 하지 않았습니다. 가스비용 네이티브 토큰 faucet이 대부분 메인넷 잔액을 요구해서입니다. 두 체인의 `finalized` 태그, `eth_getLogs` 범위 제한, Circle USDC의 permit 도메인은 RPC로 확인해 두었고, 배포는 `npm run deploy:router -- polygon` 한 번이면 됩니다.

## 주요 문제와 해결

| 문제 | 해결 | 코드 | 검증 |
| --- | --- | --- | --- |
| 블록에 포함된 결제가 reorg로 사라짐 | 결제를 `observed → finalized` 두 단계로 관리. `order.paid`는 finality 이후에만 | [settlement.ts](src/domain/settlement.ts) | [ADR 0001](docs/decisions/0001-finality-before-fulfilment.md) |
| L2의 `finalized`는 L1보다 늦음 (batch 게시 + L1 확정) | 체인별 확정 기준 설정. 기본 `finalized`, Base는 `safe`(batch가 L1에 올라간 시점) 선택 가능 | [config.ts](src/config.ts) | [ADR 0006](docs/decisions/0006-l2-finality-base.md) |
| 인덱서가 꺼진 사이 reorg가 일어나면 알림(`removed` 로그)을 못 받음 | 미확정 구간 블록 해시를 저장하고 매 틱 비교 → 공통 조상까지 되돌림 | [indexer.ts](src/chains/evm/indexer.ts) | `detects a reorg that happened while the indexer was not running` |
| 재포함된 트랜잭션이 두 번 합산됨 | 결제 식별자 = `(network, tx_hash, tx 내 순번)`. 블록이 바뀌어도 같은 행 | [payments.ts](src/domain/payments.ts) | `reverts a payment whose block is replaced, then counts it once…` |
| 저장 실패에도 수집 커서가 앞서감 | 결제 저장, 블록 해시, 확정, 정산, 커서 이동을 한 DB 트랜잭션으로 처리 | [indexer.ts](src/chains/evm/indexer.ts) | `catches up… re-reading a range never double counts` |
| 같은 주문에 여러 번/여러 체인으로 결제 | 첫 유효 결제만 승인, 나머지는 `duplicate`. DB 부분 유니크 인덱스로도 강제 | [001_init.sql](src/db/migrations/001_init.sql) | `keeps one accepted payment per order…` |
| 늦게 발견한 정상 결제를 "기한 초과"로 오판 | 기한 초과 여부를 인덱서가 발견한 시각 대신 블록 타임스탬프로 판정 | [settlement.ts](src/domain/settlement.ts) | `classifies a payment mined after the deadline as late…` |
| 상태 변경과 webhook 발송 사이에 장애 | 트랜잭셔널 아웃박스 + `SKIP LOCKED` 임대 + 지수 백오프 + HMAC 서명 | [dispatcher.ts](src/webhooks/dispatcher.ts) | [webhooks.test.ts](test/integration/webhooks.test.ts) |
| 주문 생성 API 재시도로 주문 중복 생성 | `Idempotency-Key` + advisory lock으로 동시 요청 직렬화 | [orders.ts](src/domain/orders.ts) | `serializes concurrent requests that share an Idempotency-Key` |
| approve + pay, 서명 두 번 | EIP-2612 `payWithPermit`. 서명을 가로챈 선제 `permit`에도 결제가 실패하지 않음 | [PaymentRouter.sol](contracts/src/PaymentRouter.sol) | `test_PayWithPermit_StillPaysWhenPermitWasFrontRun` |
| 수수료를 떼는 토큰으로 금액보다 적게 입금 | 라우터가 가맹점 잔액 변화를 확인한 뒤에만 이벤트 발생 | [PaymentRouter.sol](contracts/src/PaymentRouter.sol) | `test_RevertWhen_TokenTakesAFee` |

자세한 설계는 [아키텍처 문서](docs/architecture.md)와 [ADR](docs/decisions/)에 있습니다.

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
| 지원 체인 | Solana Devnet, Ethereum Sepolia, Base Sepolia, Polygon Amoy, Avalanche Fuji, 로컬 Anvil |

![가맹점 콘솔 개요](docs/images/overview.jpg)

## 빠른 시작 (로컬)

지갑이나 테스트 토큰 없이 돌려 볼 수 있습니다. Node.js 22 이상과 Docker가 필요합니다.

```bash
npm ci
docker compose up -d --wait postgres anvil
npm run local:setup        # Anvil에 MockUSDC·PaymentRouter 배포, .env 작성
npm run build && npm start # http://127.0.0.1:3000
```

다른 터미널에서 시연을 돌립니다.

```bash
npm run demo:reorg
```

webhook까지 보려면 `.env`에 `WEBHOOK_URL=http://127.0.0.1:4000/webhooks`와 16자 이상의 `WEBHOOK_SECRET`을 넣고 서버를 다시 시작한 뒤, `npm run demo:receiver`를 띄워 둡니다. `npm run demo:receiver -- --fail`로 띄우면 수신 실패와 재시도를 콘솔의 Webhooks 화면에서 볼 수 있습니다.

MetaMask로 직접 결제해 보려면 지갑 주소에 테스트 ETH와 USDC를 넣어 줍니다. 주소만 있으면 되고 개인키는 필요 없습니다.

```bash
npm run local:fund -- 0x내지갑주소   # 10 ETH + 100 테스트 USDC
```

결제 페이지에서 Anvil (local)을 고르면 지갑에 네트워크가 추가됩니다. Anvil은 트랜잭션이 있을 때만 블록을 만들기 때문에, 결제한 뒤 `npm run local:mine`으로 블록 3개를 쌓아야 확정됩니다.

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

설정 항목은 [.env.example](.env.example)에 있습니다. 모두 테스트넷이라 실제 자금은 들지 않습니다.

### Solana Devnet

`SOLANA_RECIPIENT`에 내 Devnet 지갑 주소를 넣으면 켜집니다. 결제자는 [Devnet SOL](https://faucet.solana.com/)과 [테스트 USDC](https://faucet.circle.com/)가 필요하고, 가맹점 주소에도 테스트 USDC를 한 번 받아 토큰 계정을 만들어 둡니다. 결제는 Phantom 같은 브라우저 확장 지갑으로 바로 하거나, Solana Pay를 지원하는 모바일 지갑으로 QR을 스캔해서 합니다. 모바일 지갑은 Devnet으로 바꿔 두어야 합니다.

### EVM 테스트넷

`EVM_MERCHANT_ADDRESS`에 가맹점 주소를 넣고 체인마다 라우터를 배포합니다. 체인별로 다른 주소를 쓰려면 `ETHEREUM_MERCHANT_ADDRESS`처럼 따로 지정합니다. 배포 키는 테스트넷 전용 키를 셸에만 잠깐 올렸다가 지웁니다. MetaMask에서 내보낸 `0x` 없는 키도 그대로 넣으면 됩니다.

```bash
read -r -s EVM_DEPLOYER_PRIVATE_KEY && export EVM_DEPLOYER_PRIVATE_KEY
npm run deploy:router -- polygon      # ethereum, avalanche, base도 같은 방식
unset EVM_DEPLOYER_PRIVATE_KEY
```

배포 결과는 `.env`에 저장되고, 서버를 다시 시작하면 그 체인의 인덱싱이 시작됩니다. 고객은 결제 페이지에서 permit 서명 한 번과 트랜잭션 한 번으로 결제합니다.

Base Sepolia는 L2라서 `finalized`까지 20~30분이 걸립니다. 몇 분 안에 확정하려면 `BASE_FINALITY=safe`로 바꿉니다. 이유와 위험은 [ADR 0006](docs/decisions/0006-l2-finality-base.md)에 정리했습니다.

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

- 가맹점은 하나만 지원합니다. 계정과 API 키 관리, 멀티 테넌시는 다루지 않았습니다. 콘솔 세션이 메모리에 있어서 서버를 재시작하면 다시 로그인해야 합니다.
- Solana는 열린 주문 수만큼 RPC를 호출합니다. 가맹점 토큰 계정의 서명을 커서로 따라가는 방식으로 바꿀 수 있습니다 ([ADR 0005](docs/decisions/0005-solana-reference-polling.md)).
- 고객은 Solana로 내고 가맹점은 Polygon에서 받는 체인 간 정산(Circle CCTP)을 다음 단계로 생각하고 있습니다.
- 감사(audit)를 받지 않은 테스트넷용 코드입니다.
