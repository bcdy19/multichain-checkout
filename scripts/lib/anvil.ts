import { Contract, JsonRpcProvider, NonceManager, Wallet } from 'ethers';

// Anvil's well-known development keys (from the default mnemonic). They hold only local test ETH.
export const ANVIL_KEYS = {
  deployer: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  merchant: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  payer: '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
} as const;

export const mockUsdcAbi = [
  'function mint(address to, uint256 value)',
  'function approve(address spender, uint256 value) returns (bool)',
  'function balanceOf(address account) view returns (uint256)',
];
export const routerAbi = ['function pay(bytes32 orderReference, uint256 amount)'];

export function anvil(rpcUrl = process.env.LOCAL_RPC_URL ?? 'http://127.0.0.1:8545') {
  const provider = new JsonRpcProvider(rpcUrl, undefined, { polling: true, pollingInterval: 100, cacheTimeout: -1 });
  const wallet = (key: string) => new Wallet(key, provider);

  return {
    provider,
    deployer: new NonceManager(wallet(ANVIL_KEYS.deployer)),
    merchant: wallet(ANVIL_KEYS.merchant),
    payer: wallet(ANVIL_KEYS.payer),
    mine: (blocks = 1) => provider.send('anvil_mine', [`0x${blocks.toString(16)}`]),
    snapshot: () => provider.send('evm_snapshot', []) as Promise<string>,
    revert: (id: string) => provider.send('evm_revert', [id]) as Promise<boolean>,
    blockNumber: () => provider.getBlockNumber(),
    usdc: (address: string, runner = provider as never) => new Contract(address, mockUsdcAbi, runner),
    router: (address: string, runner = provider as never) => new Contract(address, routerAbi, runner),
  };
}
