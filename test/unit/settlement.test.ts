import { describe, expect, it } from 'vitest';
import { classify, settlementEvent, type ClassifiablePayment } from '../../src/domain/settlement.js';

const order = { amountAtomic: '10000000', expiresAt: new Date('2026-01-01T00:30:00Z') };
let nextId = 1;
const payment = (overrides: Partial<ClassifiablePayment> = {}): ClassifiablePayment => ({
  id: nextId++,
  state: 'observed',
  amountAtomic: '10000000',
  blockTime: new Date('2026-01-01T00:10:00Z'),
  firstObservedAt: new Date(`2026-01-01T00:${String(10 + nextId).padStart(2, '0')}:00Z`),
  ...overrides,
});

describe('classify', () => {
  it('an observed payment makes the order confirming; finality makes it paid', () => {
    const p = payment();
    expect(classify(order, [p]).settlement).toBe('confirming');
    expect(classify(order, [{ ...p, state: 'finalized' }]).settlement).toBe('paid');
  });

  it('accepts the first valid payment and marks later ones as duplicates', () => {
    const first = payment();
    const second = payment();
    const { dispositions, acceptedId } = classify(order, [second, first]);
    expect(acceptedId).toBe(first.id);
    expect(dispositions.get(second.id)).toBe('duplicate');
  });

  it('promotes the duplicate when the accepted payment is reorged out', () => {
    const first = payment({ state: 'orphaned' });
    const second = payment({ state: 'finalized' });
    const result = classify(order, [first, second]);
    expect(result.dispositions.get(first.id)).toBeNull();
    expect(result.acceptedId).toBe(second.id);
    expect(result.settlement).toBe('paid');
  });

  it('judges the deadline by block time, not by when the indexer saw the payment', () => {
    const onTimeButSeenLate = payment({ blockTime: new Date('2026-01-01T00:29:59Z'), firstObservedAt: new Date('2026-01-01T02:00:00Z') });
    expect(classify(order, [onTimeButSeenLate]).acceptedId).toBe(onTimeButSeenLate.id);

    const late = payment({ blockTime: new Date('2026-01-01T00:30:00Z') });
    expect(classify(order, [late]).dispositions.get(late.id)).toBe('late');
  });

  it('flags wrong amounts and payments without a block time when there is a deadline', () => {
    const under = payment({ amountAtomic: '9999999' });
    const noTime = payment({ blockTime: null });
    const result = classify(order, [under, noTime]);
    expect(result.dispositions.get(under.id)).toBe('wrong-amount');
    expect(result.dispositions.get(noTime.id)).toBe('unknown-time');
    expect(result.settlement).toBe('unpaid');
    expect(classify({ ...order, expiresAt: null }, [noTime]).acceptedId).toBe(noTime.id);
  });
});

describe('settlementEvent', () => {
  it('maps transitions to merchant events', () => {
    expect(settlementEvent('unpaid', 'confirming')).toBe('order.payment_detected');
    expect(settlementEvent('confirming', 'paid')).toBe('order.paid');
    expect(settlementEvent('unpaid', 'paid')).toBe('order.paid');
    expect(settlementEvent('confirming', 'unpaid')).toBe('order.payment_reverted');
    expect(settlementEvent('paid', 'paid')).toBeNull();
  });
});
