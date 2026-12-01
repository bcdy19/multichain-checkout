import { getAddress, ZeroAddress } from 'ethers';
import { z } from 'zod';
import { isSolanaAddress } from './chains/solana/payment.js';

/**
 * Where a payment becomes final. `tag` reads a block tag from the node: `finalized` on L1s, and on OP Stack L2s
 * either `finalized` (batch in a finalized L1 block) or `safe` (batch posted to L1, not yet final). `depth` is a fixed
 * number of blocks under the head, for chains whose tags mean little (local Anvil).
 */
export type FinalityTag = 'finalized' | 'safe';
export type Finality = { mode: 'tag'; tag: FinalityTag } | { mode: 'depth'; blocks: number };

export interface EvmNetworkConfig {
  id: string;
  kind: 'evm';
  label: string;
  chainId: number;
  rpcUrl: string;
  publicRpcUrl: string;
  explorerBase: string | null;
  nativeCurrency: { name: string; symbol: string; decimals: number };
  token: string | null;
  recipient: string | null;
  routerAddress: string | null;
  deploymentBlock: number | null;
  finality: Finality;
  logBlockSpan: number;
  /** Largest JSON-RPC batch the public endpoint accepts. */
  rpcBatchSize: number;
  enabled: boolean;
}

export interface SolanaNetworkConfig {
  id: 'solana';
  kind: 'solana';
  label: string;
  rpcUrl: string;
  explorerBase: string;
  cluster: string;
  mint: string;
  recipient: string | null;
  enabled: boolean;
}

export type NetworkConfig = EvmNetworkConfig | SolanaNetworkConfig;

export interface AppConfig {
  databaseUrl: string;
  host: string;
  port: number;
  merchantName: string;
  merchantPassword: string | null;
  merchantApiKey: string | null;
  secureCookies: boolean;
  webhook: { url: string; secret: string } | null;
  pollIntervalMs: number;
  solana: SolanaNetworkConfig;
  evm: EvmNetworkConfig[];
}

interface EvmDefinition {
  id: string;
  label: string;
  chainId: number;
  token: string | null;
  publicRpcUrl: string;
  explorerBase: string | null;
  nativeCurrency: { name: string; symbol: string; decimals: number };
  finality: Finality;
  logBlockSpan: number;
  rpcBatchSize: number;
}

// Circle's testnet USDC addresses: https://developers.circle.com/stablecoins/usdc-contract-addresses
const evmDefinitions: EvmDefinition[] = [
  {
    id: 'polygon',
    label: 'Polygon Amoy',
    chainId: 80002,
    token: '0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582',
    publicRpcUrl: 'https://polygon-amoy-bor-rpc.publicnode.com',
    explorerBase: 'https://amoy.polygonscan.com',
    nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 },
    finality: { mode: 'tag', tag: 'finalized' },
    logBlockSpan: 1_000,
    rpcBatchSize: 100,
  },
  {
    id: 'ethereum',
    label: 'Ethereum Sepolia',
    chainId: 11155111,
    token: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
    publicRpcUrl: 'https://ethereum-sepolia-rpc.publicnode.com',
    explorerBase: 'https://sepolia.etherscan.io',
    nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 },
    finality: { mode: 'tag', tag: 'finalized' },
    logBlockSpan: 1_000,
    rpcBatchSize: 100,
  },
  {
    id: 'avalanche',
    label: 'Avalanche Fuji',
    chainId: 43113,
    token: '0x5425890298aed601595a70AB815c96711a31Bc65',
    publicRpcUrl: 'https://api.avax-test.network/ext/bc/C/rpc',
    explorerBase: 'https://testnet.snowtrace.io',
    nativeCurrency: { name: 'Avalanche', symbol: 'AVAX', decimals: 18 },
    finality: { mode: 'tag', tag: 'finalized' },
    // The public Fuji endpoint limits eth_getLogs to 100 blocks and rejects JSON-RPC batches above ~50 calls.
    logBlockSpan: 100,
    rpcBatchSize: 40,
  },
  {
    // OP Stack L2 with 0.2 s blocks. Its `finalized` head waits for the batch to reach L1 and that L1 block to
    // finalize (about 20-30 minutes on Base Sepolia); BASE_FINALITY=safe settles once the batch is on L1 (ADR 0006).
    id: 'base',
    label: 'Base Sepolia',
    chainId: 84532,
    token: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    publicRpcUrl: 'https://base-sepolia-rpc.publicnode.com',
    explorerBase: 'https://sepolia.basescan.org',
    nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 },
    finality: { mode: 'tag', tag: 'finalized' },
    logBlockSpan: 1_000,
    rpcBatchSize: 40,
  },
  {
    // Local Anvil chain. Finality is a fixed depth so the reorg demo can choose whether a reorg is "too deep".
    id: 'local',
    label: 'Anvil (local)',
    chainId: 31337,
    token: null,
    publicRpcUrl: 'http://127.0.0.1:8545',
    explorerBase: null,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    finality: { mode: 'depth', blocks: 3 },
    logBlockSpan: 1_000,
    rpcBatchSize: 100,
  },
];

export const DEVNET_USDC_MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';

type Env = Record<string, string | undefined>;

function text(env: Env, key: string): string | null {
  const value = env[key]?.trim();
  return value ? value : null;
}

function evmAddress(env: Env, key: string): string | null {
  const value = text(env, key);
  if (!value) return null;
  let address: string;
  try {
    address = getAddress(value);
  } catch {
    throw new Error(`${key} must be a valid EVM address.`);
  }
  if (address === ZeroAddress) throw new Error(`${key} must not be the zero address.`);
  return address;
}

function finality(env: Env, key: string, fallback: Finality): Finality {
  const value = text(env, key);
  if (!value) return fallback;
  if (value === 'tag' || value === 'finalized') return { mode: 'tag', tag: 'finalized' };
  if (value === 'safe') return { mode: 'tag', tag: 'safe' };
  const blocks = z.coerce.number().int().min(0).max(10_000).safeParse(value);
  if (!blocks.success) throw new Error(`${key} must be "finalized", "safe" or a block depth.`);
  return { mode: 'depth', blocks: blocks.data };
}

export function readEvmNetworks(env: Env): EvmNetworkConfig[] {
  const sharedRecipient = evmAddress(env, 'EVM_MERCHANT_ADDRESS');
  return evmDefinitions.map((definition) => {
    const prefix = definition.id.toUpperCase();
    // A router fixes its recipient at deployment, so a network can override the shared merchant address.
    const recipient = evmAddress(env, `${prefix}_MERCHANT_ADDRESS`) ?? sharedRecipient;
    const routerAddress = evmAddress(env, `${prefix}_ROUTER_ADDRESS`);
    const token = evmAddress(env, `${prefix}_TOKEN_ADDRESS`) ?? definition.token;
    const rawBlock = text(env, `${prefix}_ROUTER_BLOCK`);
    const deploymentBlock = rawBlock === null ? null : Number(rawBlock);
    if (rawBlock !== null && (!/^\d+$/.test(rawBlock) || !Number.isSafeInteger(deploymentBlock))) {
      throw new Error(`${prefix}_ROUTER_BLOCK must be a block number.`);
    }
    if (Boolean(routerAddress) !== (rawBlock !== null)) {
      throw new Error(`Set ${prefix}_ROUTER_ADDRESS and ${prefix}_ROUTER_BLOCK together.`);
    }
    if (routerAddress && !recipient) throw new Error(`Set EVM_MERCHANT_ADDRESS or ${prefix}_MERCHANT_ADDRESS before enabling ${definition.label}.`);
    if (routerAddress && !token) throw new Error(`Set ${prefix}_TOKEN_ADDRESS for ${definition.label}.`);

    return {
      ...definition,
      kind: 'evm' as const,
      token,
      rpcUrl: text(env, `${prefix}_RPC_URL`) ?? definition.publicRpcUrl,
      recipient,
      routerAddress,
      deploymentBlock,
      finality: finality(env, `${prefix}_FINALITY`, definition.finality),
      enabled: Boolean(routerAddress),
    };
  });
}

export function readConfig(env: Env = process.env): AppConfig {
  const port = Number(text(env, 'PORT') ?? '3000');
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('PORT must be an integer from 1 to 65535.');
  const host = text(env, 'HOST') ?? '127.0.0.1';
  const merchantPassword = text(env, 'MERCHANT_PASSWORD');
  const merchantApiKey = text(env, 'MERCHANT_API_KEY');
  if (!['127.0.0.1', '::1', 'localhost'].includes(host) && !merchantPassword) {
    throw new Error('Set MERCHANT_PASSWORD before serving the merchant console on a non-local host.');
  }

  const webhookUrl = text(env, 'WEBHOOK_URL');
  const webhookSecret = text(env, 'WEBHOOK_SECRET');
  if (webhookUrl && (!webhookSecret || webhookSecret.length < 16)) {
    throw new Error('Set WEBHOOK_SECRET (16+ characters) to sign webhook deliveries.');
  }
  if (webhookUrl && !/^https?:\/\//.test(webhookUrl)) throw new Error('WEBHOOK_URL must be an http(s) URL.');

  const solanaRecipient = text(env, 'SOLANA_RECIPIENT');
  if (solanaRecipient && !isSolanaAddress(solanaRecipient)) throw new Error('SOLANA_RECIPIENT must be a Solana address.');
  const mint = text(env, 'SOLANA_USDC_MINT') ?? DEVNET_USDC_MINT;
  if (!isSolanaAddress(mint)) throw new Error('SOLANA_USDC_MINT must be a Solana address.');

  const pollIntervalMs = Number(text(env, 'INDEXER_POLL_MS') ?? '3000');
  if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 200) throw new Error('INDEXER_POLL_MS must be at least 200.');

  return {
    databaseUrl: text(env, 'DATABASE_URL') ?? 'postgresql://checkout:checkout@127.0.0.1:54329/checkout',
    host,
    port,
    merchantName: text(env, 'MERCHANT_NAME') ?? 'Multichain Checkout',
    merchantPassword,
    merchantApiKey,
    secureCookies: env.MERCHANT_SECURE_COOKIE === 'true',
    webhook: webhookUrl && webhookSecret ? { url: webhookUrl, secret: webhookSecret } : null,
    pollIntervalMs,
    solana: {
      id: 'solana',
      kind: 'solana',
      label: 'Solana Devnet',
      rpcUrl: text(env, 'SOLANA_RPC_URL') ?? 'https://api.devnet.solana.com',
      explorerBase: 'https://explorer.solana.com',
      cluster: 'devnet',
      mint,
      recipient: solanaRecipient,
      enabled: Boolean(solanaRecipient),
    },
    evm: readEvmNetworks(env),
  };
}
