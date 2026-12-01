import { describe, expect, it } from 'vitest';
import {
  TOKEN_PROGRAM, createSolanaReference, isSolanaAddress, parseSolanaPayment, solanaPayUrl, type SolanaTransaction,
} from '../../src/chains/solana/payment.js';

const RECIPIENT = 'merchant';
const MINT = 'test-usdc';
const REFERENCE_A = 'order-a';
const REFERENCE_B = 'order-b';
const SIGNATURE = 'payment-signature';
const config = (reference: string) => ({ reference, recipient: RECIPIENT, mint: MINT, decimals: 6 });

const balance = (accountIndex: number, owner: string, amount: string) =>
  ({ accountIndex, owner, mint: MINT, uiTokenAmount: { amount, decimals: 6 } });

// TransferChecked of 10,000,000 atomic units (10 USDC) with 6 decimals, base58-encoded.
const TRANSFER_10_USDC = 'hjt27wSFrm677';

function paymentTransaction(overrides: { credited?: string } = {}): SolanaTransaction {
  return {
    slot: 500,
    blockTime: 1_700_000_000,
    meta: {
      err: null,
      preTokenBalances: [balance(1, 'customer', '25000000'), balance(2, RECIPIENT, '2000000')],
      postTokenBalances: [balance(1, 'customer', '15000000'), balance(2, RECIPIENT, overrides.credited ?? '12000000')],
    },
    transaction: {
      signatures: [SIGNATURE],
      message: {
        accountKeys: ['customer', 'source', 'destination', MINT, TOKEN_PROGRAM, REFERENCE_B, REFERENCE_A],
        header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 4 },
        instructions: [
          // An earlier instruction names order A but is not the Solana Pay transfer.
          { programIdIndex: 4, accounts: [1, 3, 1, 0, 6], data: TRANSFER_10_USDC },
          { programIdIndex: 4, accounts: [1, 3, 2, 0, 5], data: TRANSFER_10_USDC },
        ],
      },
    },
  };
}

describe('Solana Pay parsing', () => {
  it('creates unique 32-byte references and a transfer request URL', () => {
    const references = new Set(Array.from({ length: 64 }, createSolanaReference));
    expect(references.size).toBe(64);
    for (const reference of references) expect(isSolanaAddress(reference)).toBe(true);

    const url = new URL(solanaPayUrl({ recipient: RECIPIENT, mint: MINT, amount: '10.01', reference: REFERENCE_B }));
    expect(url.protocol).toBe('solana:');
    expect(url.searchParams.get('amount')).toBe('10.01');
    expect(url.searchParams.get('reference')).toBe(REFERENCE_B);
  });

  it('matches only the order whose reference is on the final transfer instruction', () => {
    expect(parseSolanaPayment(paymentTransaction(), SIGNATURE, config(REFERENCE_B)))
      .toEqual({ payer: 'customer', amountAtomic: '10000000' });
    expect(parseSolanaPayment(paymentTransaction(), SIGNATURE, config(REFERENCE_A))).toBeNull();
  });

  it('rejects a transfer whose balance change disagrees with the instruction', () => {
    expect(parseSolanaPayment(paymentTransaction({ credited: '11000000' }), SIGNATURE, config(REFERENCE_B))).toBeNull();
  });

  it('rejects failed transactions, other mints and signature mismatches', () => {
    const failed = paymentTransaction();
    failed.meta!.err = { InstructionError: [1, 'Custom'] };
    expect(parseSolanaPayment(failed, SIGNATURE, config(REFERENCE_B))).toBeNull();
    expect(parseSolanaPayment(paymentTransaction(), 'other-signature', config(REFERENCE_B))).toBeNull();
    expect(parseSolanaPayment(paymentTransaction(), SIGNATURE, { ...config(REFERENCE_B), mint: 'other-mint' })).toBeNull();
  });

  it('rejects a reference that is writable or a signer', () => {
    const tx = paymentTransaction();
    tx.transaction.message.header.numReadonlyUnsignedAccounts = 1; // reference at index 5 becomes writable
    expect(parseSolanaPayment(tx, SIGNATURE, config(REFERENCE_B))).toBeNull();
  });
});
