# 0005. Solana는 reference 폴링으로 시작

- 상태: 채택 (규모가 커지면 재검토)

## 맥락

Solana Pay는 결제 요청마다 고유한 `reference` 공개키를 전송 명령의 읽기 전용 계정으로 붙이도록 정의합니다. 공식 문서도 이 reference로 `getSignaturesForAddress`를 호출해 결제를 찾도록 안내합니다.

## 결정

- 최근 3일 이내 주문(결제 완료 주문 포함 — 다른 체인에서 이미 결제된 주문에 Solana로 또 들어온 중복 결제를 잡기 위해)의 reference를 JSON-RPC 배치로 조회합니다.
- 트랜잭션은 직접 파싱합니다. 마지막 명령이 SPL `TransferChecked`인지, reference가 읽기 전용·비서명 계정인지, 민트와 수신자가 맞는지, **명령 금액과 수신 계정의 잔액 변화가 일치하는지** 확인합니다. 금액이 주문과 달라도 결제로 기록해 `wrong-amount`로 리뷰 큐에 올립니다.
- `confirmed`에서 기록하고 `getSignatureStatuses`가 `finalized`를 주면 확정합니다.

## 결과와 한계

- 주문 수에 비례해 RPC 호출이 늘어납니다. 공개 Devnet RPC는 요청 한도가 있어 폴링 간격을 EVM보다 길게(5초) 잡았습니다.
- 대안: 가맹점 USDC 토큰 계정(ATA)의 서명 목록을 `before`/`until` 커서로 따라가면 주문 수와 무관하게 체인당 호출 수가 일정해집니다. 주문이 많아지면 이 방식으로 바꿀 계획입니다.
- 공개 Devnet RPC의 `getSlot`은 commitment별 값을 정확히 구분하지 않는 경우가 있어, 확정 여부는 슬롯이 아니라 트랜잭션별 상태로 판단합니다.
