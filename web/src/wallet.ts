import { BrowserProvider, Contract, Signature, parseUnits, type Eip1193Provider } from 'ethers';
import type { Checkout, Network } from './api';

import { translate as t } from './i18n';

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

const tokenAbi = [
  'function name() view returns (string)',
  'function version() view returns (string)',
  'function nonces(address owner) view returns (uint256)',
  'function balanceOf(address owner) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 value) returns (bool)',
];
const routerAbi = [
  'function pay(bytes32 orderReference, uint256 amount)',
  'function payWithPermit(bytes32 orderReference, uint256 amount, uint256 deadline, uint8 v, bytes32 r, bytes32 s)',
];

/**
 * ethers wraps wallet errors it cannot classify as "could not coalesce error"; the wallet's own message sits inside.
 */
export function walletErrorMessage(error: unknown): string {
  const failure = error as {
    shortMessage?: string; message?: string; reason?: string;
    error?: { message?: string; data?: { message?: string } }; info?: { error?: { message?: string } };
  };
  const inner = failure?.error?.data?.message ?? failure?.error?.message ?? failure?.info?.error?.message ?? failure?.reason;
  return inner ?? failure?.shortMessage ?? failure?.message ?? String(error);
}

const isRejection = (error: unknown) =>
  (error as { code?: unknown })?.code === 'ACTION_REJECTED' || (error as { code?: unknown })?.code === 4001;

export const hasEvmWallet = () => typeof window.ethereum?.request === 'function';

interface AnnouncedProvider { info: { rdns: string; name: string }; provider: Eip1193Provider }

/**
 * Picks the wallet through EIP-6963 discovery instead of trusting `window.ethereum`, which whichever extension loads
 * last (often Phantom) takes over. MetaMask wins when present because it can add custom chains such as local Anvil.
 */
async function discoverProvider(): Promise<Eip1193Provider | null> {
  const announced: AnnouncedProvider[] = [];
  const listener = (event: Event) => announced.push((event as CustomEvent<AnnouncedProvider>).detail);
  window.addEventListener('eip6963:announceProvider', listener);
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  await new Promise((resolve) => setTimeout(resolve, 100));
  window.removeEventListener('eip6963:announceProvider', listener);
  const preferred = announced.find((wallet) => wallet.info.rdns === 'io.metamask') ?? announced[0];
  return preferred?.provider ?? window.ethereum ?? null;
}

async function switchChain(ethereum: Eip1193Provider, network: Network) {
  const chainId = `0x${network.chainId!.toString(16)}`;
  try {
    await ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
  } catch (error) {
    if ((error as { code?: number }).code !== 4902) throw error;
    await ethereum.request({
      method: 'wallet_addEthereumChain',
      params: [{
        chainId,
        chainName: network.label,
        nativeCurrency: network.nativeCurrency,
        rpcUrls: [network.publicRpcUrl],
        blockExplorerUrls: network.explorerBase ? [network.explorerBase] : undefined,
      }],
    });
  }
}

/**
 * Pays an order from an injected wallet. Prefers a single EIP-2612 permit signature + one transaction; falls back to
 * approve + pay for tokens without permit. Returns the payment transaction hash. The server, not this function,
 * decides whether the payment counts: it waits for the PaymentReceived event to reach a finalized block.
 */
export async function payWithEvmWallet(network: Network, checkout: Checkout, onProgress: (message: string) => void): Promise<string> {
  const ethereum = await discoverProvider();
  if (!ethereum || !network.token || !network.routerAddress || !network.chainId) throw new Error(t('wallet.noEvm'));

  onProgress(t('wallet.connect'));
  await ethereum.request({ method: 'eth_requestAccounts' });
  await switchChain(ethereum, network);
  // MetaMask grants site permissions per chain: a freshly added chain (local Anvil) may not be authorized yet.
  const accounts = await ethereum.request({ method: 'eth_accounts' }) as string[];
  if (accounts.length === 0) await requestPermissions(ethereum);

  try {
    return await payOnChain(ethereum, network, checkout, onProgress);
  } catch (error) {
    if (!isUnauthorized(error)) throw error;
    await requestPermissions(ethereum);
    return payOnChain(ethereum, network, checkout, onProgress);
  }
}

const requestPermissions = (ethereum: Eip1193Provider) =>
  ethereum.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });

/** EIP-1193 code 4100: the site is not authorized for this account or chain. ethers may nest it. */
function isUnauthorized(error: unknown): boolean {
  const failure = error as { code?: unknown; error?: { code?: unknown }; info?: { error?: { code?: unknown } } };
  return [failure?.code, failure?.error?.code, failure?.info?.error?.code].includes(4100);
}

async function payOnChain(ethereum: Eip1193Provider, network: Network, checkout: Checkout, onProgress: (message: string) => void): Promise<string> {
  if (!network.token || !network.routerAddress || !network.chainId) throw new Error(t('wallet.noEvm'));
  const signer = await new BrowserProvider(ethereum).getSigner();
  const owner = await signer.getAddress();

  const amount = parseUnits(checkout.amount, 6);
  const token = new Contract(network.token, tokenAbi, signer);
  const router = new Contract(network.routerAddress, routerAbi, signer);

  if ((await token.getFunction('balanceOf')(owner)) < amount) throw new Error(t('wallet.lowBalance', { amount: checkout.amount }));

  try {
    const [name, version, nonce] = await Promise.all([
      token.getFunction('name')(), token.getFunction('version')(), token.getFunction('nonces')(owner),
    ]);
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 30 * 60);
    onProgress(t('wallet.signPermit'));
    const signature = Signature.from(await signer.signTypedData(
      { name, version, chainId: network.chainId, verifyingContract: network.token },
      { Permit: [
        { name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' },
        { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
      ] },
      { owner, spender: network.routerAddress, value: amount, nonce, deadline },
    ));
    onProgress(t('wallet.confirmTx'));
    const tx = await router.getFunction('payWithPermit')(checkout.evmReference, amount, deadline, signature.v, signature.r, signature.s);
    return tx.hash as string;
  } catch (error) {
    if (isRejection(error)) throw new Error(t('wallet.cancelled'));
    if (isUnauthorized(error)) throw error;
    console.warn('Permit payment failed, falling back to approve + pay:', error);
    // Token without permit support (or a wallet without typed-data signing): use approve + pay.
  }

  if ((await token.getFunction('allowance')(owner, network.routerAddress)) < amount) {
    onProgress(t('wallet.approveExact'));
    await (await token.getFunction('approve')(network.routerAddress, amount)).wait();
  }
  onProgress(t('wallet.confirmTx'));
  const tx = await router.getFunction('pay')(checkout.evmReference, amount);
  return tx.hash as string;
}
