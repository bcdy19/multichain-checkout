/**
 * Deploys MockUSDC and the PaymentRouter to the local Anvil chain, funds the demo payer, and writes the LOCAL_*
 * settings into .env. Run `docker compose up -d anvil` first.
 */
import { getAddress } from 'ethers';
import { anvil } from './lib/anvil.js';
import { deployMockUsdc, deployRouter } from './lib/contracts.js';
import { updateEnvFile } from './lib/env-file.js';

const rpcUrl = process.env.LOCAL_RPC_URL ?? 'http://127.0.0.1:8545';
const chain = anvil(rpcUrl);

const network = await chain.provider.getNetwork().catch(() => null);
if (network?.chainId !== 31337n) {
  console.error(`No Anvil chain at ${rpcUrl}. Start it with: docker compose up -d anvil`);
  process.exit(1);
}

const merchant = process.env.EVM_MERCHANT_ADDRESS?.trim() ? getAddress(process.env.EVM_MERCHANT_ADDRESS.trim()) : chain.merchant.address;
const usdc = await deployMockUsdc(chain.deployer);
const router = await deployRouter(chain.deployer, usdc.address, merchant);
await (await chain.usdc(usdc.address, chain.deployer as never).getFunction('mint')(chain.payer.address, 1_000_000n * 10n ** 6n)).wait();
// The scripted demo pays with `pay`, so the demo payer pre-approves the router. Browser wallets use permit instead.
await (await chain.usdc(usdc.address, chain.payer as never).getFunction('approve')(router.address, 2n ** 255n)).wait();

await updateEnvFile({
  EVM_MERCHANT_ADDRESS: merchant,
  LOCAL_RPC_URL: rpcUrl,
  LOCAL_TOKEN_ADDRESS: usdc.address,
  LOCAL_ROUTER_ADDRESS: router.address,
  LOCAL_ROUTER_BLOCK: String(router.blockNumber),
});

console.log(`MockUSDC        ${usdc.address}`);
console.log(`PaymentRouter   ${router.address} (block ${router.blockNumber})`);
console.log(`Merchant        ${merchant}`);
console.log(`Demo payer      ${chain.payer.address} — funded with 1,000,000 test USDC`);
console.log('');
console.log('Wrote LOCAL_* settings to .env. Restart `npm run dev` so the local indexer picks them up.');
console.log('To pay from a browser wallet: `npm run local:fund -- <your address>`, pay on the checkout page');
console.log('(the page adds the Anvil network to the wallet), then `npm run local:mine` to finalize.');
