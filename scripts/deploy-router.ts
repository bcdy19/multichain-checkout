/**
 * Deploys the PaymentRouter to a public EVM testnet:
 *   read -r -s EVM_DEPLOYER_PRIVATE_KEY && export EVM_DEPLOYER_PRIVATE_KEY
 *   npm run deploy:router -- polygon      (or ethereum, avalanche, base)
 *   unset EVM_DEPLOYER_PRIVATE_KEY
 */
import { Contract, JsonRpcProvider, Wallet, isHexString } from 'ethers';
import { readEvmNetworks } from '../src/config.js';
import { deployRouter } from './lib/contracts.js';
import { updateEnvFile } from './lib/env-file.js';

const [id, ...extra] = process.argv.slice(2);
const network = readEvmNetworks(process.env).find((candidate) => candidate.id === id && candidate.id !== 'local');
if (!network || extra.length) {
  console.error('Usage: npm run deploy:router -- <polygon|ethereum|avalanche|base>   (use npm run local:setup for Anvil)');
  process.exit(1);
}
if (!network.recipient) throw new Error('Set EVM_MERCHANT_ADDRESS to the address that should receive test USDC.');
// Wallets such as MetaMask export the key as 64 hex characters without the 0x prefix; accept both.
const rawKey = process.env.EVM_DEPLOYER_PRIVATE_KEY?.trim() ?? '';
const privateKey = rawKey && !rawKey.startsWith('0x') ? `0x${rawKey}` : rawKey;
if (!isHexString(privateKey, 32)) {
  const hint = rawKey ? ` It is set but is not 32 bytes of hex (${rawKey.length} characters).` : ' It is not set in this shell.';
  throw new Error(`Export EVM_DEPLOYER_PRIVATE_KEY (a funded testnet-only key).${hint}`);
}

const provider = new JsonRpcProvider(network.rpcUrl, undefined, { batchMaxCount: 1 });
try {
  const chain = await provider.getNetwork();
  if (chain.chainId !== BigInt(network.chainId)) throw new Error(`The RPC is not ${network.label}.`);
  const token = new Contract(network.token!, ['function decimals() view returns (uint8)'], provider);
  if ((await token.getFunction('decimals')()) !== 6n) throw new Error('The configured token does not use 6 decimals.');

  const router = await deployRouter(new Wallet(privateKey, provider), network.token!, network.recipient);
  const prefix = network.id.toUpperCase();
  await updateEnvFile({ [`${prefix}_ROUTER_ADDRESS`]: router.address, [`${prefix}_ROUTER_BLOCK`]: String(router.blockNumber) });
  console.log(`${prefix}_ROUTER_ADDRESS=${router.address}`);
  console.log(`${prefix}_ROUTER_BLOCK=${router.blockNumber}`);
  console.log('Saved to .env. Restart the server to start indexing this network.');
} finally {
  provider.destroy();
}
