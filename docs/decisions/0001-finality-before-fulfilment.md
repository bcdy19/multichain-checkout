# 0001. 가맹점 통지는 finality 이후에만

- 상태: 채택

## 맥락

블록에 포함된 결제도 reorg로 사라질 수 있습니다. 결제를 보자마자 가맹점에 "결제 완료"를 보내면, 상품은 나갔는데 돈은 없는 상황이 생깁니다. 반대로 확정까지 아무것도 보여주지 않으면 고객과 가맹점은 수십 초~수 분 동안 아무 반응 없는 화면을 봅니다.

v0는 체인마다 고정 확인 블록 수(Polygon 5, Ethereum 3, Avalanche 2)를 기다렸습니다. 숫자의 근거가 약했고, 그보다 깊은 reorg가 나면 이미 `paid`로 표시된 주문을 되돌릴 방법이 없었습니다.

## 결정

1. 결제를 두 단계로 다룹니다. 처음 보면 `observed`(주문은 `confirming`), 블록이 finality 기준선 아래로 내려가면 `finalized`(주문은 `paid`).
2. 기준선은 노드가 알려주는 `finalized` 블록 태그를 기본으로 씁니다. Ethereum은 Casper FFG 체크포인트, Polygon PoS는 Heimdall 마일스톤, Avalanche는 즉시 확정 블록이 이 태그에 해당합니다. Anvil처럼 태그 의미가 약한 체인은 `*_FINALITY=<깊이>`로 고정 깊이를 씁니다.
3. 가맹점이 상품을 내보내도 되는 신호(`order.paid`)는 `finalized`에서만 보냅니다. `order.payment_detected`는 "곧 확정될 것 같다"는 정보성 이벤트입니다.
4. 이미 확정된 블록이 바뀌는 일(깊이 설정이 너무 얕은 경우)이 생기면 숨기지 않습니다. `order.payment_reverted`를 보내고 `chain_cursors.last_error`에 기록합니다.

## 결과

- 고객 화면은 결제 직후 "확인 중"으로 바뀌고, 확정되면 "결제 완료"로 바뀝니다.
- 처음 볼 때 이미 확정된 결제(예: 인덱서가 꺼져 있던 동안의 결제)는 `confirming` 없이 바로 `paid`가 되고, 이벤트도 `order.paid` 하나만 나갑니다. 통합 테스트 `catches up on payments made while it was stopped…`가 검증합니다.
- Sepolia는 확정까지 약 13분이 걸립니다. 실서비스라면 금액에 따라 기준을 달리하는 정책(소액은 `safe` 태그 등)을 고려할 수 있습니다.
