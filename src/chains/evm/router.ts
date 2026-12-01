import { Interface, getAddress, isHexString, zeroPadValue } from 'ethers';

export const routerInterface = new Interface([
  'function token() view returns (address)',
  'function recipient() view returns (address)',
  'function pay(bytes32 orderReference, uint256 amount)',
  'function payWithPermit(bytes32 orderReference, uint256 amount, uint256 deadline, uint8 v, bytes32 r, bytes32 s)',
  'event PaymentReceived(bytes32 indexed orderReference, address indexed payer, uint256 amount)',
]);

export const PAYMENT_RECEIVED_TOPIC = routerInterface.getEvent('PaymentReceived')!.topicHash;

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Order UUID → bytes32 reference used on EVM chains (left-padded with zeros). */
export function evmReference(orderId: string): string {
  const id = orderId.toLowerCase();
  if (!uuidPattern.test(id)) throw new TypeError('Invalid order ID.');
  return zeroPadValue(`0x${id.replaceAll('-', '')}`, 32).toLowerCase();
}

/** bytes32 reference → order UUID, or null when the value cannot have been produced by `evmReference`. */
export function orderIdFromReference(reference: string): string | null {
  if (!isHexString(reference, 32)) return null;
  const hex = reference.slice(2).toLowerCase();
  if (!hex.startsWith('0'.repeat(32))) return null;
  const id = hex.slice(32);
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
}

export interface RpcLog {
  address: string;
  topics: string[];
  data: string;
  blockNumber: string;
  blockHash: string;
  transactionHash: string;
  logIndex: string;
  removed?: boolean;
}

export interface DecodedPayment {
  orderId: string;
  payer: string;
  amountAtomic: string;
  blockNumber: number;
  blockHash: string;
  txHash: string;
  logIndex: number;
}

function quantity(value: unknown): number | null {
  if (typeof value !== 'string' || !/^0x[\da-f]+$/i.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

/** Validates a raw `eth_getLogs` entry against the router and decodes it. Anything unexpected is rejected. */
export function decodePaymentLog(log: RpcLog, router: string): DecodedPayment | null {
  if (log.removed || !isHexString(log.address, 20) || getAddress(log.address) !== getAddress(router)) return null;
  if (!Array.isArray(log.topics) || log.topics.length !== 3) return null;
  const [topic, reference, payerTopic] = log.topics as [string, string, string];
  if (topic.toLowerCase() !== PAYMENT_RECEIVED_TOPIC) return null;
  if (!isHexString(payerTopic, 32) || !isHexString(log.data, 32)) return null;
  if (!isHexString(log.transactionHash, 32) || !isHexString(log.blockHash, 32)) return null;

  const orderId = orderIdFromReference(reference);
  const blockNumber = quantity(log.blockNumber);
  const logIndex = quantity(log.logIndex);
  const amount = BigInt(log.data);
  if (!orderId || blockNumber === null || logIndex === null || amount === 0n) return null;

  return {
    orderId,
    payer: getAddress(`0x${payerTopic.slice(-40)}`),
    amountAtomic: amount.toString(),
    blockNumber,
    blockHash: log.blockHash.toLowerCase(),
    txHash: log.transactionHash.toLowerCase(),
    logIndex,
  };
}
