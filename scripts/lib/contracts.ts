import { readFile } from 'node:fs/promises';
import { ContractFactory, type ContractRunner, type InterfaceAbi } from 'ethers';
import solc from 'solc';

export interface CompiledContract {
  abi: InterfaceAbi;
  bytecode: string;
}

let compiled: Promise<Record<'PaymentRouter' | 'MockUSDC', CompiledContract>> | undefined;

/** Compiles the contracts with solc-js so Node scripts and tests do not need Foundry installed. */
export function compileContracts() {
  compiled ??= (async () => {
    const source = (name: string) => readFile(new URL(`../../contracts/src/${name}`, import.meta.url), 'utf8');
    const input = {
      language: 'Solidity',
      sources: {
        'PaymentRouter.sol': { content: await source('PaymentRouter.sol') },
        'MockUSDC.sol': { content: await source('MockUSDC.sol') },
      },
      settings: {
        evmVersion: 'paris',
        optimizer: { enabled: true, runs: 200 },
        outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
      },
    };
    const output = JSON.parse(solc.compile(JSON.stringify(input)));
    const errors = (output.errors ?? []).filter((error: { severity: string }) => error.severity === 'error');
    if (errors.length) throw new Error(errors.map((error: { formattedMessage: string }) => error.formattedMessage).join('\n'));
    const pick = (file: string, name: string): CompiledContract => {
      const contract = output.contracts[file][name];
      return { abi: contract.abi, bytecode: `0x${contract.evm.bytecode.object}` };
    };
    return { PaymentRouter: pick('PaymentRouter.sol', 'PaymentRouter'), MockUSDC: pick('MockUSDC.sol', 'MockUSDC') };
  })();
  return compiled;
}

export async function deployMockUsdc(signer: ContractRunner) {
  const { MockUSDC } = await compileContracts();
  const contract = await new ContractFactory(MockUSDC.abi, MockUSDC.bytecode, signer).deploy();
  const receipt = await contract.deploymentTransaction()!.wait();
  return { address: await contract.getAddress(), blockNumber: receipt!.blockNumber };
}

export async function deployRouter(signer: ContractRunner, token: string, recipient: string) {
  const { PaymentRouter } = await compileContracts();
  const contract = await new ContractFactory(PaymentRouter.abi, PaymentRouter.bytecode, signer).deploy(token, recipient);
  const receipt = await contract.deploymentTransaction()!.wait();
  if (receipt?.status !== 1) throw new Error('Router deployment failed.');
  return { address: await contract.getAddress(), blockNumber: receipt.blockNumber };
}
