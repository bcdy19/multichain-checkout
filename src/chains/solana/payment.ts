import { randomBytes } from 'node:crypto';

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TRANSFER_CHECKED = 12;

export function decodeBase58(value: string): Buffer | null {
  let integer = 0n;
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit === -1) return null;
    integer = integer * 58n + BigInt(digit);
  }
  const zeroBytes = /^1*/.exec(value)![0].length;
  const hex = integer.toString(16);
  const decoded = integer === 0n ? Buffer.alloc(0) : Buffer.from(hex.padStart(hex.length + (hex.length % 2), '0'), 'hex');
  return Buffer.concat([Buffer.alloc(zeroBytes), decoded]);
}

export function encodeBase58(bytes: Uint8Array): string {
  let integer = BigInt(`0x${Buffer.from(bytes).toString('hex') || '0'}`);
  let encoded = '';
  while (integer > 0n) {
    encoded = BASE58_ALPHABET[Number(integer % 58n)] + encoded;
    integer /= 58n;
  }
  const firstNonzero = bytes.findIndex((byte) => byte !== 0);
  return '1'.repeat(firstNonzero === -1 ? bytes.length : firstNonzero) + encoded;
}

export function isSolanaAddress(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 44 && decodeBase58(value)?.length === 32;
}

/** A random 32-byte public key used only as a Solana Pay reference. Nobody holds its private key. */
export function createSolanaReference(): string {
  return encodeBase58(randomBytes(32));
}

/** Solana Pay transfer request URL: https://docs.solanapay.com/spec */
export function solanaPayUrl({ recipient, mint, amount, reference, label }: {
  recipient: string; mint: string; amount: string; reference: string; label?: string;
}): string {
  const params = new URLSearchParams({ amount, 'spl-token': mint, reference });
  if (label) params.set('label', label);
  return `solana:${recipient}?${params}`;
}

interface TokenBalance {
  accountIndex: number;
  mint: string;
  owner?: string;
  uiTokenAmount?: { amount: string; decimals: number };
}

export interface SolanaTransaction {
  slot: number;
  blockTime: number | null;
  meta: {
    err: unknown;
    loadedAddresses?: { writable: string[]; readonly: string[] };
    preTokenBalances?: TokenBalance[];
    postTokenBalances?: TokenBalance[];
  } | null;
  transaction: {
    signatures: string[];
    message: {
      accountKeys: string[];
      header: { numRequiredSignatures: number; numReadonlySignedAccounts: number; numReadonlyUnsignedAccounts: number };
      instructions: { programIdIndex: number; accounts: number[]; data: string }[];
    };
  };
}

export interface ParsedSolanaPayment {
  payer: string;
  amountAtomic: string;
}

function isReadonlyUnsigned(index: number, message: SolanaTransaction['transaction']['message'], loadedWritable: number) {
  if (index >= message.accountKeys.length) return index >= message.accountKeys.length + loadedWritable;
  const { numRequiredSignatures, numReadonlyUnsignedAccounts } = message.header;
  return index >= numRequiredSignatures && index >= message.accountKeys.length - numReadonlyUnsignedAccounts;
}

function tokenAmount(balance: TokenBalance | undefined, decimals: number): bigint | null {
  const amount = balance?.uiTokenAmount;
  if (amount?.decimals !== decimals || !/^\d+$/.test(amount.amount)) return null;
  return BigInt(amount.amount);
}

/**
 * Extracts a Solana Pay SPL transfer that carries `reference` and credits `recipient`'s token account with `mint`.
 * Returns the transferred amount even when it differs from the order, so the merchant can see an underpayment.
 * Returns null for anything that is not a well-formed, successful transfer to the merchant.
 */
export function parseSolanaPayment(
  data: SolanaTransaction,
  signature: string,
  { reference, recipient, mint, decimals }: { reference: string; recipient: string; mint: string; decimals: number },
): ParsedSolanaPayment | null {
  const { meta, transaction } = data;
  if (!meta || meta.err !== null || transaction?.signatures[0] !== signature) return null;

  const { message } = transaction;
  const loadedWritable = meta.loadedAddresses?.writable ?? [];
  const keys = [...message.accountKeys, ...loadedWritable, ...(meta.loadedAddresses?.readonly ?? [])];

  // Solana Pay puts the transfer last and appends the reference to that instruction's accounts.
  const transfer = message.instructions.at(-1);
  if (!transfer || keys[transfer.programIdIndex] !== TOKEN_PROGRAM || transfer.accounts.length !== 5) return null;

  const [sourceIndex, mintIndex, destinationIndex, , referenceIndex] = transfer.accounts as [number, number, number, number, number];
  if (keys[referenceIndex] !== reference || keys[mintIndex] !== mint || sourceIndex === destinationIndex) return null;
  if (!isReadonlyUnsigned(referenceIndex, message, loadedWritable.length)) return null;

  const instruction = decodeBase58(transfer.data);
  if (instruction?.length !== 10 || instruction[0] !== TRANSFER_CHECKED || instruction[9] !== decimals) return null;
  const instructionAmount = instruction.readBigUInt64LE(1);
  if (instructionAmount <= 0n) return null;

  if (!Array.isArray(meta.preTokenBalances) || !Array.isArray(meta.postTokenBalances)) return null;
  const source = meta.preTokenBalances.find((balance) => balance.accountIndex === sourceIndex);
  const before = meta.preTokenBalances.find((balance) => balance.accountIndex === destinationIndex);
  const after = meta.postTokenBalances.find((balance) => balance.accountIndex === destinationIndex);
  if (!source?.owner || source.owner === recipient || source.mint !== mint) return null;
  if (before && (before.owner !== recipient || before.mint !== mint)) return null;
  if (after?.owner !== recipient || after.mint !== mint) return null;

  // Trust the balance change, not only the instruction: it is what the merchant actually received.
  const previous = before ? tokenAmount(before, decimals) : 0n;
  const current = tokenAmount(after, decimals);
  if (previous === null || current === null || current - previous !== instructionAmount) return null;

  return { payer: source.owner, amountAtomic: instructionAmount.toString() };
}
