import type { Network } from './api';
import { formatDate, useI18n, type MessageKey } from './i18n';

export { formatDate };

export const shortHash = (value: string, head = 10, tail = 6) =>
  value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;

export function txUrl(network: Network | undefined, txId: string): string | null {
  if (!network?.explorerBase) return null;
  const cluster = network.kind === 'solana' && network.cluster ? `?cluster=${network.cluster}` : '';
  return `${network.explorerBase}/tx/${txId}${cluster}`;
}

export function TxLink({ network, txId }: { network: Network | undefined; txId: string }) {
  const href = txUrl(network, txId);
  const label = <span className="mono">{shortHash(txId)}</span>;
  return href ? <a className="text-link receipt-link" href={href} target="_blank" rel="noreferrer">{label} ↗</a> : label;
}

const badgeKeys = new Set(['pending', 'confirming', 'paid', 'expired', 'review', 'observed', 'finalized', 'orphaned', 'accepted',
  'duplicate', 'late', 'wrong-amount', 'unknown-time', 'delivered', 'dead', 'not-configured', 'healthy', 'error', 'off']);

export function Badge({ value }: { value: string }) {
  const { t } = useI18n();
  return <span className={`status ${value}`}>{badgeKeys.has(value) ? t(`badge.${value}` as MessageKey) : value}</span>;
}
