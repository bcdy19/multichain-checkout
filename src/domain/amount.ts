export const USDC_DECIMALS = 6;
const MAX_ATOMIC = 18_446_744_073_709_551_615n; // u64: the largest amount an SPL token transfer can carry

export class InvalidAmountError extends Error {
  constructor(decimals = USDC_DECIMALS) {
    super(`Enter a positive amount with at most ${decimals} decimal places.`);
    this.name = 'InvalidAmountError';
  }
}

/** "10.5" → "10500000". Works on strings end to end so no amount ever passes through a float. */
export function toAtomic(amount: string, decimals = USDC_DECIMALS): string {
  const trimmed = amount.trim();
  const match = /^(\d{1,20})(?:\.(\d+))?$/.exec(trimmed);
  if (!match) throw new InvalidAmountError(decimals);
  const [, whole = '', fraction = ''] = match;
  if (fraction.length > decimals) throw new InvalidAmountError(decimals);

  const atomic = BigInt(whole + fraction.padEnd(decimals, '0'));
  if (atomic === 0n || atomic > MAX_ATOMIC) throw new InvalidAmountError(decimals);
  return atomic.toString();
}

/** "10500000" → "10.5" */
export function formatAtomic(atomic: string | bigint, decimals = USDC_DECIMALS): string {
  const digits = atomic.toString();
  if (decimals === 0) return digits;
  const padded = digits.padStart(decimals + 1, '0');
  const whole = padded.slice(0, -decimals);
  const fraction = padded.slice(-decimals).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}
