import { describe, expect, it } from 'vitest';
import { decodeBase58, encodeBase58, TOKEN_PROGRAM } from '../../src/chains/solana/payment.js';
import { ASSOCIATED_TOKEN_PROGRAM, associatedTokenAddress, buildSolanaPayTransfer } from '../../src/chains/solana/transfer.js';

const MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const PAYER = '7r6VFydzUaWPYD3LJTi7c3GoJX7YXU6vWTRXyH6bKRJ1';
const MERCHANT = '5P2h8VGazc1u87A51bgYyzfh14odfRnLSsLhbdXAto2y';
const REFERENCE = '9pcabEkxRexUF4k7Dsdr9KYjUhVex1dSeKfaE8HTEmYN';
const BLOCKHASH = encodeBase58(new Uint8Array(32).fill(7));

/** Minimal legacy-message decoder for assertions. */
function decode(message: Buffer) {
  const [signers, readonlySigned, readonlyUnsigned, count] = message;
  let offset = 4;
  const keys = Array.from({ length: count! }, () => encodeBase58(message.subarray(offset, (offset += 32))));
  offset += 32; // blockhash
  const instructions = Array.from({ length: message[offset++]! }, () => {
    const program = keys[message[offset++]!]!;
    const accounts = Array.from(message.subarray(offset + 1, (offset += 1 + message[offset]!)));
    const data = message.subarray(offset + 1, (offset += 1 + message[offset]!));
    return { program, accounts, data };
  });
  return { signers, readonlySigned, readonlyUnsigned, keys, instructions };
}

describe('Solana Pay transaction request builder', () => {
  it('derives associated token accounts (matches devnet)', () => {
    expect(associatedTokenAddress(PAYER, MINT)).toBe('FjF6o9kzBBoZUa14m9Pc9zBA2uSwdCoRBfKzyiaWUQUn');
    expect(associatedTokenAddress(MERCHANT, MINT)).toBe('AGh2S966ovBgBdwdgZiDyXeZxVQx8xJG2xw2nLpLdgQs');
  });

  it('builds a TransferChecked carrying the reference as a read-only key', () => {
    const { transaction, message } = buildSolanaPayTransfer({
      payer: PAYER, recipient: MERCHANT, mint: MINT, decimals: 6, amountAtomic: 1_250_000n,
      reference: REFERENCE, recentBlockhash: BLOCKHASH, createRecipientAccount: false,
    });
    expect(transaction[0]).toBe(1);
    expect(transaction.subarray(1, 65).every((byte) => byte === 0)).toBe(true);

    const decoded = decode(message);
    expect(decoded.keys[0]).toBe(PAYER);
    expect([decoded.signers, decoded.readonlySigned]).toEqual([1, 0]);
    expect(decoded.instructions).toHaveLength(1);
    const transfer = decoded.instructions[0]!;
    expect(transfer.program).toBe(TOKEN_PROGRAM);
    expect(transfer.accounts.map((index) => decoded.keys[index])).toEqual([
      'FjF6o9kzBBoZUa14m9Pc9zBA2uSwdCoRBfKzyiaWUQUn', MINT, 'AGh2S966ovBgBdwdgZiDyXeZxVQx8xJG2xw2nLpLdgQs', PAYER, REFERENCE,
    ]);
    // The reference sits in the read-only, unsigned tail of the key list.
    expect(transfer.accounts[4]!).toBeGreaterThanOrEqual(decoded.keys.length - decoded.readonlyUnsigned!);
    expect(transfer.data[0]).toBe(12);
    expect(transfer.data.readBigUInt64LE(1)).toBe(1_250_000n);
    expect(transfer.data[9]).toBe(6);
  });

  it('creates the merchant token account first when it is missing, keeping the transfer last', () => {
    const { message } = buildSolanaPayTransfer({
      payer: PAYER, recipient: MERCHANT, mint: MINT, decimals: 6, amountAtomic: 1n,
      reference: REFERENCE, recentBlockhash: BLOCKHASH, createRecipientAccount: true,
    });
    const { instructions } = decode(message);
    expect(instructions.map((instruction) => instruction.program)).toEqual([ASSOCIATED_TOKEN_PROGRAM, TOKEN_PROGRAM]);
  });

  it('refuses a merchant paying itself', () => {
    expect(() => buildSolanaPayTransfer({
      payer: MERCHANT, recipient: MERCHANT, mint: MINT, decimals: 6, amountAtomic: 1n,
      reference: REFERENCE, recentBlockhash: BLOCKHASH, createRecipientAccount: false,
    })).toThrow();
    expect(decodeBase58(REFERENCE)).toHaveLength(32);
  });
});
