import { useQuery } from '@tanstack/react-query';
import { api, type WebhookDelivery } from '../api';
import { useConsole } from '../components/Console';
import { Deliveries } from '../components/Deliveries';
import { useI18n } from '../i18n';

export function WebhooksPage() {
  const { t } = useI18n();
  const { config } = useConsole();
  const deliveries = useQuery({
    queryKey: ['webhooks'],
    queryFn: () => api<WebhookDelivery[]>('/api/webhooks'),
    refetchInterval: 3_000,
  });

  return (
    <>
      <div className="console-page-heading">
        <div>
          <h1>{t('webhooks.title')}</h1>
        </div>
      </div>
      <section className="panel orders-panel">
        <div className="table-heading">
          <h2>{t('webhooks.recent')}</h2>
          <span className="help">{config.webhooksEnabled ? t('webhooks.configured') : t('webhooks.notConfigured')}</span>
        </div>
        {deliveries.isError && <p className="message error orders-message">{deliveries.error.message}</p>}
        {deliveries.data && <Deliveries deliveries={deliveries.data} webhooksEnabled={config.webhooksEnabled} />}
      </section>
    </>
  );
}
