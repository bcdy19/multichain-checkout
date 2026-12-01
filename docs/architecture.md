# 아키텍처

## 한눈에 보기

```mermaid
flowchart LR
  subgraph Chains
    EVM[(EVM 테스트넷 / Anvil<br/>PaymentRouter)]
    SOL[(Solana Devnet<br/>Solana Pay reference)]
  end

  subgraph Server[Node.js 서버 · 단일 프로세스]
    IDX[EVM 인덱서<br/>체인별 1개]
    SW[Solana 워처]
    SET[정산 settleOrder]
    API[Fastify API]
    DSP[Webhook 디스패처]
  end

  DB[(PostgreSQL)]
  WEB[React 콘솔 · 결제 페이지]
  M[가맹점 서버]

  EVM -- eth_getLogs / 블록 헤더 --> IDX
  SOL -- getSignaturesForAddress<br/>getSignatureStatuses --> SW
  IDX -- 한 트랜잭션 --> DB
  SW -- 한 트랜잭션 --> DB
  IDX & SW --> SET --> DB
  WEB <--> API <--> DB
  DB -- outbox --> DSP -- 서명된 POST --> M
```

- **체인 → DB**: 인덱서가 체인의 결제 이벤트를 읽어 `payments`에 기록하고, 같은 DB 트랜잭션 안에서 주문 상태(`settlement`)를 다시 계산합니다.
- **DB → 가맹점**: 상태가 바뀌면 같은 트랜잭션에서 `outbox_events`에 이벤트를 쓰고, 디스패처가 따로 전달합니다.
- **API는 읽기 전용에 가깝습니다.** 예전 버전은 화면을 새로고침할 때 RPC를 호출해 결제를 찾았지만, 지금은 아무도 화면을 보지 않아도 워커가 결제를 확정합니다.

## 결제 한 건의 상태

```mermaid
stateDiagram-v2
  [*] --> observed: 블록에 포함된 이벤트 발견
  observed --> finalized: 블록이 finality 기준선 아래로 내려감
  observed --> orphaned: reorg로 블록 교체
  orphaned --> observed: 같은 트랜잭션이 새 블록에 재포함
  orphaned --> finalized: 재포함된 블록이 이미 final
  finalized --> [*]
```

주문 상태는 결제들의 상태에서 **파생**됩니다 (`src/domain/settlement.ts`의 순수 함수 `classify`).

| 주문 상태 | 조건 |
| --- | --- |
| `pending` | 유효한 결제 없음 |
| `confirming` | 금액·기한이 맞는 첫 결제가 `observed` |
| `paid` | 그 결제가 `finalized` — **가맹점에 `order.paid`를 보내는 유일한 시점** |
| `expired` | 결제 없이 기한 경과 |

같은 주문에 들어온 두 번째 이후 결제는 `duplicate`, 기한 이후 블록에 담긴 결제는 `late`, 금액이 다르면 `wrong-amount`로 분류되어 리뷰 큐로 갑니다. 이 분류는 결제가 바뀔 때마다 처음부터 다시 계산하므로, 승인된 결제가 reorg로 사라지면 다음 유효 결제가 자동으로 승격됩니다.

## EVM 인덱서 한 틱

`src/chains/evm/indexer.ts`

1. `latest`와 finality 기준(`finalized` 태그, L2의 `safe` 태그, 또는 고정 깊이)을 읽습니다. L2 기준은 [ADR 0006](decisions/0006-l2-finality-base.md).
2. **reorg 확인**: 커서에 저장한 블록 해시와 체인의 같은 높이 해시를 비교합니다. 다르면 `chain_blocks`에 저장해 둔 최근 블록 해시를 거꾸로 따라가며 **공통 조상**을 찾고, 그 위의 결제를 모두 `orphaned`로 돌린 뒤 커서를 조상으로 되돌립니다.
3. **다음 구간 스캔**: `eth_getLogs`로 라우터의 `PaymentReceived` 이벤트를 읽고, 같은 구간의 블록 헤더를 배치로 받아 
   - 첫 블록의 `parentHash`가 커서 해시와 이어지는지,
   - 구간 안 블록끼리 이어지는지,
   - 각 로그의 `blockHash`가 방금 읽은 헤더와 같은지 확인합니다. 하나라도 어긋나면 RPC 호출 사이에 체인이 바뀐 것이므로 이번 틱을 버리고 다시 시작합니다.
4. **한 DB 트랜잭션**으로: 결제 기록 → 미확정 구간 블록 해시 저장 → 기준선 아래 결제 확정 → 주문 재정산(+outbox) → 커서 이동.

4번이 원자적이라서 프로세스가 어느 시점에 죽어도 "커서는 앞으로 갔는데 결제는 저장 안 됨" 상태가 생기지 않습니다. 또한 2번은 매 틱 저장된 해시와 비교하므로, **인덱서가 꺼져 있는 동안 일어난 reorg**도 다음 시작 때 찾아냅니다. 웹소켓 구독의 `removed: true` 알림에 의존하면 이 경우를 놓칩니다.

여러 인스턴스가 같은 체인을 돌려도 안전하도록 커서는 낙관적 동시성으로 갱신합니다. 틱 시작 때 읽은 커서와 트랜잭션 안에서 `FOR UPDATE`로 다시 읽은 커서가 다르면 그 틱은 버립니다.

## Solana 워처

`src/chains/solana/watcher.ts`

Solana Pay는 주문마다 고유한 `reference` 공개키를 전송 명령에 붙입니다. 워처는 최근 주문의 reference로 `getSignaturesForAddress`를 배치 호출하고, 트랜잭션을 파싱해 수신자·민트·금액(잔액 변화와 명령 금액이 일치하는지)을 검증합니다. `confirmed`에서 `observed`로 기록하고, `getSignatureStatuses`가 `finalized`를 돌려주면 확정합니다. 확정되지 않은 채 클러스터에서 사라진 트랜잭션은 `orphaned`로 처리합니다.

트레이드오프: 열린 주문 수만큼 RPC를 부릅니다. 주문이 많아지면 가맹점 토큰 계정의 서명 목록을 커서로 따라가는 방식이 낫습니다 ([ADR 0005](decisions/0005-solana-reference-polling.md)).

## Webhook

`src/webhooks/dispatcher.ts`

- 상태 변경과 **같은 트랜잭션**에서 `outbox_events` + `webhook_deliveries` 행을 씁니다. "상태는 바뀌었는데 알림이 유실" 또는 "알림은 갔는데 상태 변경은 롤백"이 생기지 않습니다.
- 디스패처는 `FOR UPDATE SKIP LOCKED`로 전달 건을 **임대(lease)** 합니다. 여러 프로세스가 돌아도 같은 이벤트를 동시에 보내지 않고, 보내던 프로세스가 죽으면 임대가 만료되어 다른 프로세스가 이어받습니다.
- 실패하면 10초부터 두 배씩, 최대 1시간 간격(±20% 지터)으로 12번까지 재시도하고, 이후 `dead`로 두어 콘솔에서 수동 재전송합니다.
- 헤더: `Checkout-Event-Id`, `Checkout-Signature: t=<unix>,v1=<HMAC-SHA256(secret, "t.body")>`. 타임스탬프를 서명에 포함해 오래된 요청의 재전송(replay)을 거부할 수 있습니다.
- 전달 보장은 **at-least-once**입니다. 수신 측은 이벤트 ID로 중복을 거릅니다 (`scripts/webhook-receiver.ts` 예시).

## 데이터 모델

| 테이블 | 역할 |
| --- | --- |
| `orders` | 금액(원자 단위 `numeric(78,0)`), Solana/EVM reference, 파생 상태 `settlement` |
| `payments` | 체인 결제 1건. 식별자 `(network, tx_id, tx_event_ordinal)` — reorg 후 재포함돼도 같은 행 |
| `payment_events` | 결제 생애주기 append-only 이력 (observed / reorged-out / reincluded / finalized / reclassified) |
| `chain_cursors` | 체인별 처리 높이·해시, head/finalized, reorg 횟수·깊이, 마지막 오류 |
| `chain_blocks` | 미확정 구간 블록 해시 (공통 조상 탐색용, 확정되면 삭제) |
| `outbox_events`, `webhook_deliveries` | 트랜잭셔널 아웃박스와 전달 상태 |
| `idempotency_keys` | `POST /api/orders`의 `Idempotency-Key` |

DB 제약으로도 불변식을 지킵니다.
- `payments_one_accepted_per_order` 부분 유니크 인덱스: 주문 하나에 승인된 결제는 최대 1건.
- `CHECK (state <> 'orphaned' OR disposition IS NULL)`: 체인에서 사라진 결제는 분류를 가질 수 없음.

## 스마트 컨트랙트

`contracts/src/PaymentRouter.sol`

- 결제 대금은 라우터를 거치지 않고 **결제자 → 가맹점으로 바로** 이동합니다. 라우터는 자금을 보관하지 않습니다.
- 전송 전후 가맹점 잔액 차이가 정확히 `amount`일 때만 이벤트를 냅니다. 수수료를 떼는 토큰이나 `false`를 반환하는 토큰은 되돌립니다(revert). 인덱서는 이 이벤트만 신뢰합니다.
- `payWithPermit`: EIP-2612 서명 한 번 + 트랜잭션 한 번으로 결제합니다 (approve 트랜잭션 생략). 다른 사람이 mempool에서 서명을 가로채 `permit`을 먼저 제출해도 결제가 실패하지 않도록 `permit` 호출을 `try/catch`로 감쌌습니다. Foundry 테스트 `test_PayWithPermit_StillPaysWhenPermitWasFrontRun`이 이 경우를 검증합니다.
