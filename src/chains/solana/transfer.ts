import { createHash } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519';
import { decodeBase58, encodeBase58, TOKEN_PROGRAM } from './payment.js';

export const ASSOCIATED_TOKEN_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const SYSTEM_PROGRAM = '11111111111111111111111111111111';

const TRANSFER_CHECKED = 12;
const CREATE_IDEMPOTENT = 1;

function key(address: string): Buffer {
  const bytes = decodeBase58(address);
  if (bytes?.length !== 32) throw new Error(`Not a Solana address: ${address}`);
  return bytes;
}

function isOnCurve(bytes: Uint8Array): boolean {
  try {
    ed25519.Point.fromHex(bytes);
    return true;
  } catch {
    return false;
  }
}

/** Program derived address: the first bump (from 255 down) whose hash is not a valid ed25519 point. */
export function findProgramAddress(seeds: Uint8Array[], programId: string): string {
  for (let bump = 255; bump >= 0; bump -= 1) {
    const hash = createHash('sha256');
    for (const seed of seeds) hash.update(seed);
    hash.update(Uint8Array.of(bump)).update(key(programId)).update('ProgramDerivedAddress');
    const candidate = hash.digest();
    if (!isOnCurve(candidate)) return encodeBase58(candidate);
  }
  throw new Error('Could not find a program address.');
}

export function associatedTokenAddress(owner: string, mint: string): string {
  return findProgramAddress([key(owner), key(TOKEN_PROGRAM), key(mint)], ASSOCIATED_TOKEN_PROGRAM);
}

interface AccountMeta { address: string; signer: boolean; writable: boolean }
interface Instruction { programId: string; accounts: AccountMeta[]; data: Buffer }

function compactU16(value: number): Buffer {
  const bytes: number[] = [];
  let rest = value;
  do {
    let byte = rest & 0x7f;
    rest >>= 7;
    if (rest) byte |= 0x80;
    bytes.push(byte);
  } while (rest);
  return Buffer.from(bytes);
}

/**
 * Compiles a legacy transaction message. Accounts are ordered the way the runtime expects:
 * writable signers, read-only signers, writable non-signers, read-only non-signers. The fee payer is always first.
 */
export function compileMessage(feePayer: string, instructions: Instruction[], recentBlockhash: string): Buffer {
  const metas = new Map<string, AccountMeta>([[feePayer, { address: feePayer, signer: true, writable: true }]]);
  const merge = (meta: AccountMeta) => {
    const existing = metas.get(meta.address);
    metas.set(meta.address, existing
      ? { ...existing, signer: existing.signer || meta.signer, writable: existing.writable || meta.writable }
      : { ...meta });
  };
  for (const instruction of instructions) {
    instruction.accounts.forEach(merge);
    merge({ address: instruction.programId, signer: false, writable: false });
  }

  const rank = (meta: AccountMeta) => (meta.signer ? 0 : 2) + (meta.writable ? 0 : 1);
  const [payer, ...others] = [...metas.values()];
  const ordered = [payer!, ...others.sort((a, b) => rank(a) - rank(b))];
  const index = new Map(ordered.map((meta, position) => [meta.address, position]));

  const header = Buffer.from([
    ordered.filter((meta) => meta.signer).length,
    ordered.filter((meta) => meta.signer && !meta.writable).length,
    ordered.filter((meta) => !meta.signer && !meta.writable).length,
  ]);
  const compiled = instructions.map((instruction) => Buffer.concat([
    Buffer.from([index.get(instruction.programId)!]),
    compactU16(instruction.accounts.length),
    Buffer.from(instruction.accounts.map((meta) => index.get(meta.address)!)),
    compactU16(instruction.data.length),
    instruction.data,
  ]));

  return Buffer.concat([
    header,
    compactU16(ordered.length),
    ...ordered.map((meta) => key(meta.address)),
    key(recentBlockhash),
    compactU16(compiled.length),
    ...compiled,
  ]);
}

export interface SolanaPayTransferInput {
  payer: string;
  recipient: string;
  mint: string;
  decimals: number;
  amountAtomic: bigint;
  reference: string;
  recentBlockhash: string;
  /** Add an idempotent "create associated token account" for the merchant first (the payer funds its rent). */
  createRecipientAccount: boolean;
}

/**
 * Builds the unsigned transaction a Solana Pay transaction request returns:
 * a `TransferChecked` from the payer's USDC account to the merchant's, with the order reference
 * appended as a read-only key so the watcher can find it with `getSignaturesForAddress`.
 * The layout matches what `parseSolanaPayment` accepts: the transfer is the last instruction.
 */
export function buildSolanaPayTransfer(input: SolanaPayTransferInput): { transaction: Buffer; message: Buffer } {
  if (input.amountAtomic <= 0n) throw new Error('Amount must be positive.');
  if (input.payer === input.recipient) throw new Error('The merchant cannot pay its own order.');
  const source = associatedTokenAddress(input.payer, input.mint);
  const destination = associatedTokenAddress(input.recipient, input.mint);

  const instructions: Instruction[] = [];
  if (input.createRecipientAccount) {
    instructions.push({
      programId: ASSOCIATED_TOKEN_PROGRAM,
      accounts: [
        { address: input.payer, signer: true, writable: true },
        { address: destination, signer: false, writable: true },
        { address: input.recipient, signer: false, writable: false },
        { address: input.mint, signer: false, writable: false },
        { address: SYSTEM_PROGRAM, signer: false, writable: false },
        { address: TOKEN_PROGRAM, signer: false, writable: false },
      ],
      data: Buffer.from([CREATE_IDEMPOTENT]),
    });
  }

  const data = Buffer.alloc(10);
  data[0] = TRANSFER_CHECKED;
  data.writeBigUInt64LE(input.amountAtomic, 1);
  data[9] = input.decimals;
  instructions.push({
    programId: TOKEN_PROGRAM,
    accounts: [
      { address: source, signer: false, writable: true },
      { address: input.mint, signer: false, writable: false },
      { address: destination, signer: false, writable: true },
      { address: input.payer, signer: true, writable: false },
      { address: input.reference, signer: false, writable: false },
    ],
    data,
  });

  const message = compileMessage(input.payer, instructions, input.recentBlockhash);
  // One empty signature slot for the payer; the wallet fills it in.
  const transaction = Buffer.concat([compactU16(1), Buffer.alloc(64), message]);
  return { transaction, message };
}
