import { describe, expect, it } from 'vitest';
import { AbiCoder, getAddress, zeroPadValue } from 'ethers';
import { decodePaymentLog, evmReference, orderIdFromReference, PAYMENT_RECEIVED_TOPIC, type RpcLog } from '../../src/chains/evm/router.js';
import { formatAtomic, InvalidAmountError, toAtomic } from '../../src/domain/amount.js';
import { retryDelayMs, signPayload, verifySignature } from '../../src/webhooks/signature.js';

describe('amounts', () => {
  it('converts decimal strings without floating point', () => {
    expect(toAtomic('10')).toBe('10000000');
    expect(toAtomic(' 0.000001 ')).toBe('1');
    expect(toAtomic('18446744073709.551615')).toBe('18446744073709551615');
    expect(formatAtomic('10500000')).toBe('10.5');
    expect(formatAtomic('1')).toBe('0.000001');
  });

  it.each(['0', '-1', '1.0000001', '1e6', '', '18446744073709.551616', '0x10'])('rejects %j', (value) => {
    expect(() => toAtomic(value)).toThrow(InvalidAmountError);
  });
});

describe('EVM references and logs', () => {
  const orderId = '8f14e45f-ceea-4e7a-a6a6-6f1b4f6c2b1d';
  const router = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
  const payer = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

  const log = (overrides: Partial<RpcLog> = {}): RpcLog => ({
    address: router.toLowerCase(),
    topics: [PAYMENT_RECEIVED_TOPIC, evmReference(orderId), zeroPadValue(payer, 32)],
    data: AbiCoder.defaultAbiCoder().encode(['uint256'], [10_000_000n]),
    blockNumber: '0x65',
    blockHash: `0x${'ab'.repeat(32)}`,
    transactionHash: `0x${'cd'.repeat(32)}`,
    logIndex: '0x2',
    ...overrides,
  });

  it('round-trips order IDs through bytes32 references', () => {
    expect(orderIdFromReference(evmReference(orderId))).toBe(orderId);
    expect(orderIdFromReference(`0x${'11'.repeat(32)}`)).toBeNull();
  });

  it('decodes a router log', () => {
    expect(decodePaymentLog(log(), router)).toEqual({
      orderId, payer: getAddress(payer), amountAtomic: '10000000', blockNumber: 101,
      blockHash: `0x${'ab'.repeat(32)}`, txHash: `0x${'cd'.repeat(32)}`, logIndex: 2,
    });
  });

  it('ignores removed logs, other contracts and other events', () => {
    expect(decodePaymentLog(log({ removed: true }), router)).toBeNull();
    expect(decodePaymentLog(log({ address: payer }), router)).toBeNull();
    expect(decodePaymentLog(log({ topics: [`0x${'00'.repeat(32)}`, evmReference(orderId), zeroPadValue(payer, 32)] }), router)).toBeNull();
  });
});

describe('webhook signatures', () => {
  const secret = 'whsec_test_secret_value';
  const body = JSON.stringify({ id: 'evt', type: 'order.paid' });

  it('verifies a fresh signature and rejects tampering, other secrets and replays', () => {
    const header = signPayload(secret, body, 1_700_000_000);
    expect(verifySignature(secret, body, header, { now: 1_700_000_100 })).toBe(true);
    expect(verifySignature(secret, `${body} `, header, { now: 1_700_000_100 })).toBe(false);
    expect(verifySignature('another_secret_value', body, header, { now: 1_700_000_100 })).toBe(false);
    expect(verifySignature(secret, body, header, { now: 1_700_001_000 })).toBe(false);
    expect(verifySignature(secret, body, undefined)).toBe(false);
  });

  it('backs off exponentially with a cap', () => {
    const fixed = () => 0.5;
    expect(retryDelayMs(1, fixed)).toBe(10_000);
    expect(retryDelayMs(2, fixed)).toBe(20_000);
    expect(retryDelayMs(30, fixed)).toBe(3_600_000);
  });
});

describe('EVM network configuration', () => {
  it('lets one network override the shared merchant address', async () => {
    const { readEvmNetworks } = await import('../../src/config.js');
    const networks = readEvmNetworks({
      EVM_MERCHANT_ADDRESS: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      ETHEREUM_MERCHANT_ADDRESS: '0xa9467a76c7461de36e4fe1a4f26872a8634530b6',
    });
    const byId = Object.fromEntries(networks.map((network) => [network.id, network.recipient]));
    expect(byId.ethereum).toBe('0xA9467a76c7461de36E4fe1A4f26872A8634530B6');
    expect(byId.local).toBe('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
    expect(byId.polygon).toBe('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
  });
});

describe('finality settings', () => {
  it('reads finalized, safe and depth rules per network', async () => {
    const { readEvmNetworks } = await import('../../src/config.js');
    const networks = readEvmNetworks({ BASE_FINALITY: 'safe', POLYGON_FINALITY: '12', ETHEREUM_FINALITY: 'tag' });
    const byId = Object.fromEntries(networks.map((network) => [network.id, network.finality]));
    expect(byId.base).toEqual({ mode: 'tag', tag: 'safe' });
    expect(byId.polygon).toEqual({ mode: 'depth', blocks: 12 });
    expect(byId.ethereum).toEqual({ mode: 'tag', tag: 'finalized' });
    expect(byId.avalanche).toEqual({ mode: 'tag', tag: 'finalized' });
    expect(() => readEvmNetworks({ BASE_FINALITY: 'latest' })).toThrow('BASE_FINALITY');
  });

  it('defines Base Sepolia with Circle USDC', async () => {
    const { readEvmNetworks } = await import('../../src/config.js');
    const base = readEvmNetworks({}).find((network) => network.id === 'base');
    expect(base).toMatchObject({ chainId: 84532, token: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', enabled: false });
  });
});
