import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { post, type WebhookDelivery } from '../api';
import { Badge, formatDate } from '../format';
import { useI18n } from '../i18n';

export function Deliveries({ deliveries, webhooksEnabled, showOrder = false, orderIds }: {
  deliveries: WebhookDelivery[];
  webhooksEnabled: boolean;
  showOrder?: boolean;
  orderIds?: Map<string, string>;
}) {
  const { t } = useI18n();
  const client = useQueryClient();
  const resend = useMutation({
    mutationFn: (eventId: string) => post(`/api/webhooks/${eventId}/retry`),
    onSettled: () => client.invalidateQueries(),
  });

  if (!deliveries.length) return <p className="message orders-message">{t('deliveries.empty')}</p>;

  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr><th>{t('deliveries.event')}</th>{showOrder && <th>{t('deliveries.order')}</th>}<th>{t('deliveries.created')}</th><th>{t('deliveries.delivery')}</th><th>{t('deliveries.attempts')}</th><th><span className="sr-only">{t('deliveries.actions')}</span></th></tr>
        </thead>
        <tbody>
          {deliveries.map((delivery) => (
            <tr key={delivery.eventId}>
              <td data-label={t('deliveries.event')}><span className="mono">{delivery.type}</span></td>
              {showOrder && (
                <td data-label={t('deliveries.order')}>
                  {orderIds?.get(delivery.eventId)
                    ? <Link className="text-link" to={`/orders/${orderIds.get(delivery.eventId)}`}>{orderIds.get(delivery.eventId)!.slice(0, 8)}</Link>
                    : '—'}
                </td>
              )}
              <td data-label={t('deliveries.created')}>{formatDate(delivery.createdAt)}</td>
              <td data-label={t('deliveries.delivery')}>
                <div className="order-states">
                  <Badge value={delivery.status} />
                  {delivery.lastError && <span className="order-reference">{delivery.lastError}</span>}
                  {delivery.nextAttemptAt && <span className="order-reference">{t('deliveries.nextAttempt', { date: formatDate(delivery.nextAttemptAt) })}</span>}
                </div>
              </td>
              <td data-label={t('deliveries.attempts')}>{delivery.attempts}</td>
              <td data-label="">
                {webhooksEnabled && delivery.status !== 'not-configured' && (
                  <button className="button secondary compact" type="button" disabled={resend.isPending}
                    onClick={() => resend.mutate(delivery.eventId)}>
                    {delivery.status === 'delivered' ? t('deliveries.resend') : t('deliveries.retry')}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
