/**
 * Mines blocks on the local Anvil chain. Anvil only produces a block per transaction, so a payment made from a
 * browser wallet needs LOCAL_FINALITY more blocks on top before the indexer treats it as final.
 *
 *   npm run local:mine [-- blocks]
 */
import { anvil } from './lib/anvil.js';

const blocks = Number(process.argv[2] ?? process.env.LOCAL_FINALITY ?? '3');
if (!Number.isInteger(blocks) || blocks < 1) {
  console.error('Usage: npm run local:mine -- <blocks>');
  process.exit(1);
}
const chain = anvil();
await chain.mine(blocks);
console.log(`Mined ${blocks} block(s). Head is now ${await chain.blockNumber()}.`);
