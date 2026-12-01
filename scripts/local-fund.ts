/**
 * Funds a browser wallet on the local Anvil chain so it can pay from the checkout page:
 * 10 test ETH for gas and test USDC (default 100). Only the public address is needed — no key import.
 *
 *   npm run local:fund -- 0xYourAddress [usdcAmount]
 */
import { getAddress, parseEther, parseUnits } from 'ethers';
import { anvil } from './lib/anvil.js';

const [rawAddress, rawAmount = '100'] = process.argv.slice(2);
const token = process.env.LOCAL_TOKEN_ADDRESS?.trim();
if (!rawAddress || !token) {
  console.error('Usage: npm run local:fund -- <address> [usdcAmount]   (run `npm run local:setup` first)');
  process.exit(1);
}

const address = getAddress(rawAddress);
const chain = anvil();
await chain.provider.send('anvil_setBalance', [address, `0x${parseEther('10').toString(16)}`]);
await (await chain.usdc(token, chain.deployer as never).getFunction('mint')(address, parseUnits(rawAmount, 6))).wait();
const balance = await chain.usdc(token).getFunction('balanceOf')(address) as bigint;

console.log(`${address}: 10 ETH, ${Number(balance) / 1e6} test USDC on Anvil (chain 31337).`);
console.log('Anvil only mines when a transaction arrives: after paying, run `npm run local:mine` to finalize.');
