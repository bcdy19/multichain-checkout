import { post } from './api';
import { translate as t } from './i18n';

/** The subset of the Phantom-style provider (window.phantom.solana / window.solana) this page uses. */
interface SolanaProvider {
  isPhantom?: boolean;
  connect(): Promise<{ publicKey: { toString(): string } }>;
  request(args: { method: 'signAndSendTransaction'; params: { message: string } }): Promise<{ signature: string }>;
}

declare global {
  interface Window {
    phantom?: { solana?: SolanaProvider };
    solana?: SolanaProvider;
  }
}

export const solanaProvider = (): SolanaProvider | null => window.phantom?.solana ?? window.solana ?? null;

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function encodeBase58(bytes: Uint8Array): string {
  let integer = 0n;
  for (const byte of bytes) integer = integer * 256n + BigInt(byte);
  let encoded = '';
  while (integer > 0n) {
    encoded = ALPHABET[Number(integer % 58n)] + encoded;
    integer /= 58n;
  }
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  return '1'.repeat(zeros) + encoded;
}

/**
 * Pays from a browser extension wallet using the server's Solana Pay transaction request:
 * the server builds the transfer (with the order reference), the wallet only signs and sends it.
 */
export async function payWithSolanaWallet(checkoutId: string, onProgress: (message: string) => void): Promise<string> {
  const provider = solanaProvider();
  if (!provider) throw new Error(t('wallet.noSolana'));

  onProgress(t('wallet.connect'));
  const { publicKey } = await provider.connect();

  onProgress(t('wallet.preparing'));
  const { transaction } = await post<{ transaction: string }>(`/api/checkout/${checkoutId}/solana-pay`, { account: publicKey.toString() });
  const bytes = Uint8Array.from(atob(transaction), (character) => character.charCodeAt(0));

  onProgress(t('wallet.approve'));
  // Phantom's request API takes the whole serialized transaction (empty signature slot included), base58-encoded.
  const { signature } = await provider.request({ method: 'signAndSendTransaction', params: { message: encodeBase58(bytes) } });
  return signature;
}
