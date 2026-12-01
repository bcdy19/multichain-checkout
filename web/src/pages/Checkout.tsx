import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, type Checkout, type Network } from '../api';
import { BrandMark, useConfig } from '../components/Console';
import { Badge, formatDate, shortHash, TxLink } from '../format';
import type {} from '../wallet';
import { payWithSolanaWallet, solanaProvider } from '../solana';
import { LanguageToggle, useI18n } from '../i18n';

const hasEvmWallet = () => typeof window.ethereum?.request === 'function';

function SolanaPayment({ checkout, network }: { checkout: Checkout; network: Network }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [signature, setSignature] = useState<string | null>(null);
  if (!checkout.solanaPayUrl) return null;
  const hasExtension = Boolean(solanaProvider());

  const pay = async () => {
    setBusy(true);
    setError('');
    try {
      setSignature(await payWithSolanaWallet(checkout.id, setMessage));
      setMessage(t('checkout.submitted'));
    } catch (failure) {
      setMessage('');
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="checkout-qr">
        <img src={`/api/checkout/${checkout.id}/qr`} width={162} height={162} alt={t('checkout.qrAlt')} />
        <p className="help">{t('checkout.qrHelp')}</p>
      </div>
      <div className="checkout-actions">
        {hasExtension
          ? <button className="button primary" type="button" disabled={busy || Boolean(signature)} onClick={() => void pay()}>{t('checkout.payBrowser')}</button>
          : <a className="button primary" href={checkout.solanaPayUrl}>{t('checkout.openWallet')}</a>}
        <button className="button secondary" type="button" onClick={() => {
          void navigator.clipboard.writeText(checkout.solanaPayUrl!).then(() => setCopied(true));
        }}>{copied ? t('common.copied') : t('checkout.copyRequest')}</button>
      </div>
      {hasExtension && !signature && <p className="help">{t('checkout.devnetHint')}</p>}
      {message && <p className="message" role="status">{message}</p>}
      {error && <p className="message error" role="alert">{error}</p>}
      {signature && <TxLink network={network} txId={signature} />}
    </>
  );
}

function EvmPayment({ checkout, network }: { checkout: Checkout; network: Network }) {
  const { t } = useI18n();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [txHash, setTxHash] = useState<string | null>(null);

  if (!hasEvmWallet()) return <p className="help">{t('checkout.installEvm', { network: network.label })}</p>;

  const pay = async () => {
    setBusy(true);
    setError('');
    let describe = (failure: unknown) => (failure as Error).message;
    try {
      // ethers is only needed here, so it loads on demand instead of in every console page.
      const { payWithEvmWallet, walletErrorMessage } = await import('../wallet');
      describe = walletErrorMessage;
      const hash = await payWithEvmWallet(network, checkout, setMessage);
      setTxHash(hash);
      setMessage(t('checkout.submitted'));
    } catch (failure) {
      setMessage('');
      console.error('EVM payment failed:', failure);
      setError(describe(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="evm-payment">
      <p className="help">{t('checkout.evmHelp', { amount: checkout.amount, network: network.label })}</p>
      <button className="button primary" type="button" disabled={busy || Boolean(txHash)} onClick={() => void pay()}>{t('checkout.payWallet')}</button>
      {message && <p className="message" role="status">{message}</p>}
      {error && <p className="message error" role="alert">{error}</p>}
      {txHash && <TxLink network={network} txId={txHash} />}
    </div>
  );
}

export function CheckoutPage() {
  const { t } = useI18n();
  const { id } = useParams<{ id: string }>();
  const config = useConfig();
  const [selected, setSelected] = useState<string | null>(null);
  const checkout = useQuery({
    queryKey: ['checkout', id],
    queryFn: () => api<Checkout>(`/api/checkout/${id}`),
    refetchInterval: (query) => (query.state.data?.status === 'paid' ? false : 2_000),
  });

  const networks = config.data?.networks ?? [];
  const enabled = networks.filter((network) => network.enabled);
  const network = networks.find((candidate) => candidate.id === (selected ?? enabled[0]?.id));
  const data = checkout.data;

  return (
    <>
      <header className="site-header">
        <div className="shell header-inner">
          <div className="brand"><BrandMark /><span>{config.data?.merchantName ?? t('checkout.fallbackTitle')}</span></div>
          <div className="console-top-actions">
            <span className="network-label"><span className="network-dot" aria-hidden="true" />{t('common.testnetsOnly')}</span>
            <LanguageToggle />
          </div>
        </div>
      </header>
      <main className="shell">
        <div className="checkout-layout">
          <section className="panel checkout-panel" aria-labelledby="checkout-title">
            <div className="checkout-heading">
              <h1 id="checkout-title">{data?.title ?? t('checkout.fallbackTitle')}</h1>
              {data && <Badge value={data.status} />}
            </div>
            {checkout.isError && <p className="message error">{checkout.error.message}</p>}
            {data && (
              <>
                <p className="checkout-amount">{data.amount} <span className="ticker">USDC</span></p>
                <dl className="details">
                  <div><dt>{t('checkout.order')}</dt><dd className="mono">{data.id}</dd></div>
                  {data.expiresAt && <div><dt>{t('checkout.payBefore')}</dt><dd>{formatDate(data.expiresAt)}</dd></div>}
                </dl>

                {data.status === 'confirming' && (
                  <div className="checkout-progress" role="status">
                    <strong>{t('checkout.confirming')}</strong>
                    <span className="help">{t('checkout.confirmingHelp')}</span>
                  </div>
                )}
                {data.status === 'paid' && (
                  <div className="checkout-progress paid" role="status"><strong>{t('checkout.paid')}</strong></div>
                )}
                {data.status === 'expired' && (
                  <p className="checkout-expired help">{t('checkout.expired')}</p>
                )}

                {data.payments.length > 0 && (
                  <section className="checkout-receipts">
                    <h2>{t('checkout.transactions')}</h2>
                    <ul className="receipt-list">
                      {data.payments.map((payment) => {
                        const paymentNetwork = networks.find((candidate) => candidate.id === payment.network);
                        return (
                          <li key={`${payment.network}:${payment.txId}`}>
                            <span>{paymentNetwork?.label ?? payment.network} · <span className="mono">{shortHash(payment.txId)}</span></span>
                            <Badge value={payment.state} />
                            <TxLink network={paymentNetwork} txId={payment.txId} />
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )}

                {data.status === 'pending' && (
                  enabled.length === 0 ? <p className="help">{t('checkout.noNetworks')}</p> : (
                    <>
                      <fieldset className="network-options">
                        <legend>{t('checkout.networkLegend')}</legend>
                        <div className="network-grid">
                          {networks.map((candidate) => (
                            <label key={candidate.id} className="network-choice">
                              <input type="radio" name="network" value={candidate.id} disabled={!candidate.enabled}
                                checked={network?.id === candidate.id} onChange={() => setSelected(candidate.id)} />
                              <span>{candidate.label}<small>{candidate.enabled ? t('checkout.testUsdc') : t('checkout.unavailable')}</small></span>
                            </label>
                          ))}
                        </div>
                      </fieldset>
                      {network?.kind === 'solana' && <SolanaPayment checkout={data} network={network} />}
                      {network?.kind === 'evm' && <EvmPayment key={network.id} checkout={data} network={network} />}
                    </>
                  )
                )}
              </>
            )}
          </section>
        </div>
      </main>
    </>
  );
}
