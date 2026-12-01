import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, post, type Network, type Order, type Payment, type PaymentEvent } from '../api';
import { useConsole } from '../components/Console';
import { Deliveries } from '../components/Deliveries';
import { Badge, formatDate, shortHash, TxLink } from '../format';
import { translate as t, useI18n } from '../i18n';

function describeEvent(event: PaymentEvent): string {
  const block = event.blockNumber;
  switch (event.kind) {
    case 'observed': return block === null ? t('event.observed') : t('event.observedIn', { block });
    case 'reorged-out': return t('event.reorgedOut', { block: block ?? '?', ancestor: String(event.detail.commonAncestor ?? '?') });
    case 'reincluded': return block === null ? t('event.reincluded') : t('event.reincludedIn', { block });
    case 'finalized': return block === null ? t('event.finalized') : t('event.finalizedIn', { block });
    case 'reclassified': return t('event.reclassified', { from: String(event.detail.from), to: String(event.detail.to) });
  }
}

function PaymentCard({ payment, network }: { payment: Payment; network: Network | undefined }) {
  useI18n();
  return (
    <article className="payment-card">
      <div className="payment-card-head">
        <strong>{network?.label ?? payment.network}</strong>
        <Badge value={payment.state} />
        {payment.disposition && <Badge value={payment.disposition} />}
        <TxLink network={network} txId={payment.txId} />
      </div>
      <dl className="payment-facts">
        <div><dt>{t('payment.amount')}</dt><dd>{payment.amount} USDC</dd></div>
        <div><dt>{t('payment.payer')}</dt><dd className="mono">{payment.payer ? shortHash(payment.payer, 8, 6) : '—'}</dd></div>
        <div><dt>{t('payment.block')}</dt><dd>{payment.blockNumber ?? '—'}{payment.blockHash ? <span className="mono"> · {shortHash(payment.blockHash, 8, 4)}</span> : null}</dd></div>
        <div><dt>{t('payment.blockTime')}</dt><dd>{formatDate(payment.blockTime)}</dd></div>
      </dl>
      <ol className="timeline" aria-label={t('payment.history')}>
        {payment.events.map((event, index) => (
          <li key={index}>
            <span className={`timeline-dot ${event.kind}`} aria-hidden="true" />
            <div><strong>{describeEvent(event)}</strong><br /><span>{formatDate(event.at)}</span></div>
          </li>
        ))}
      </ol>
      {payment.reviewedAt && <p className="help">{t('payment.reviewed', { date: formatDate(payment.reviewedAt) })}{payment.reviewNote ? ` — ${payment.reviewNote}` : ''}</p>}
    </article>
  );
}

export function OrderDetailPage() {
  useI18n();
  const { id } = useParams<{ id: string }>();
  const { config } = useConsole();
  const client = useQueryClient();
  const [copied, setCopied] = useState(false);
  const order = useQuery({
    queryKey: ['order', id],
    queryFn: () => api<Order>(`/api/orders/${id}`),
    refetchInterval: 2_000,
  });
  const review = useMutation({
    mutationFn: (note: string) => post<Order>(`/api/orders/${id}/review`, { note }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['order', id] }),
  });

  if (order.isError) return <p className="message error">{order.error.message}</p>;
  if (!order.data) return <p className="message">{t('detail.loading')}</p>;
  const data = order.data;
  const checkoutUrl = `${window.location.origin}/checkout/${data.id}`;
  const networkFor = (networkId: string) => config.networks.find((network) => network.id === networkId);

  const submitReview = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    review.mutate(String(new FormData(event.currentTarget).get('note') ?? ''));
  };

  return (
    <>
      <Link className="back-link" to="/orders"><span aria-hidden="true">←</span> {t('detail.back')}</Link>
      <div className="console-page-heading">
        <div>
          <h1>{data.title ?? t('common.orderFallback', { id: data.id.slice(0, 8) })}</h1>
          <p>{data.merchantReference ?? ''}</p>
        </div>
      </div>

      <div className="detail-grid">
        <section className="panel detail-panel">
          <div className="detail-panel-heading">
            <h2>{t('detail.summary')}</h2>
            <div className="inline-actions"><Badge value={data.status} />{data.needsReview && <Badge value="review" />}</div>
          </div>
          <p className="checkout-amount">{data.amount} <span className="ticker">USDC</span></p>
          <dl className="detail-facts">
            <div><dt>{t('detail.orderId')}</dt><dd className="mono">{data.id}</dd></div>
            <div><dt>{t('detail.created')}</dt><dd>{formatDate(data.createdAt)}</dd></div>
            <div><dt>{t('detail.deadline')}</dt><dd>{data.expiresAt ? formatDate(data.expiresAt) : t('common.none')}</dd></div>
            <div><dt>{t('detail.paid')}</dt><dd>{formatDate(data.paidAt)}</dd></div>
            <div><dt>{t('detail.evmReference')}</dt><dd className="mono">{shortHash(data.evmReference, 12, 8)}</dd></div>
            <div><dt>{t('detail.solanaReference')}</dt><dd className="mono">{shortHash(data.solanaReference, 10, 6)}</dd></div>
          </dl>
        </section>
        <section className="panel detail-panel">
          <h2>{t('detail.checkout')}</h2>
          <p className="help share-help">{t('detail.checkoutHelp')}</p>
          <input className="link-value mono" readOnly value={checkoutUrl} aria-label={t('detail.checkoutUrl')} />
          <div className="share-actions">
            <button className="button primary compact" type="button" onClick={() => {
              void navigator.clipboard.writeText(checkoutUrl).then(() => setCopied(true));
            }}>{copied ? t('common.copied') : t('detail.copyLink')}</button>
            <a className="button secondary compact" href={checkoutUrl} target="_blank" rel="noreferrer">{t('detail.openCheckout')}</a>
          </div>
        </section>
      </div>

      {data.needsReview && (
        <section className="panel review-panel">
          <h2>{t('detail.reviewTitle')}</h2>
          <p className="help">{t('detail.reviewHelp')}</p>
          <form className="stack-form" onSubmit={submitReview}>
            <label htmlFor="note">{t('detail.reviewNote')} <span>{t('common.optional')}</span></label>
            <textarea id="note" name="note" rows={2} maxLength={400} />
            <button className="button secondary compact" type="submit" disabled={review.isPending}>{t('detail.markReviewed')}</button>
          </form>
        </section>
      )}

      <section className="panel receipts-panel">
        <div className="table-heading"><h2>{t('detail.payments')}</h2></div>
        {data.payments.length === 0
          ? <p className="message orders-message">{t('detail.noPayments')}</p>
          : data.payments.map((payment) => <PaymentCard key={payment.id} payment={payment} network={networkFor(payment.network)} />)}
      </section>

      <section className="panel receipts-panel">
        <div className="table-heading">
          <h2>{t('detail.events')}</h2>
          {!config.webhooksEnabled && <span className="help">{t('detail.eventsOff')}</span>}
        </div>
        <Deliveries deliveries={data.webhooks ?? []} webhooksEnabled={config.webhooksEnabled} />
      </section>
    </>
  );
}
