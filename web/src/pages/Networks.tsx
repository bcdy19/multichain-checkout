import { useQuery } from '@tanstack/react-query';
import { api, type NetworkStatus } from '../api';
import { useConsole } from '../components/Console';
import { Badge, formatDate } from '../format';
import { useI18n } from '../i18n';

export function NetworksPage() {
  const { t } = useI18n();
  const { config } = useConsole();
  const status = useQuery({
    queryKey: ['networks'],
    queryFn: () => api<NetworkStatus[]>('/api/networks/status'),
    refetchInterval: 2_000,
  });
  const byId = new Map((status.data ?? []).map((entry) => [entry.network, entry]));

  return (
    <>
      <div className="console-page-heading">
        <div>
          <h1>{t('networks.title')}</h1>
        </div>
      </div>
      <div className="network-health">
        {config.networks.map((network) => {
          const entry = byId.get(network.id);
          const finality = network.kind === 'solana' ? t('networks.rule.solana')
            : network.finality?.mode === 'depth' ? t('networks.rule.depth', { blocks: network.finality.blocks })
            : network.finality?.tag === 'safe' ? t('networks.rule.safe') : t('networks.rule.tag');
          const lag = entry?.headBlock != null && entry.finalizedBlock != null ? entry.headBlock - entry.finalizedBlock : null;
          return (
            <section key={network.id} className="panel network-card">
              <header>
                <h3>{network.label}</h3>
                <Badge value={!network.enabled ? 'off' : entry?.lastError ? 'error' : 'healthy'} />
              </header>
              {network.enabled && entry ? (
                <>
                  <dl>
                    <dt>{t('networks.head')}</dt><dd>{entry.headBlock ?? '—'}</dd>
                    <dt>{t('networks.finalized')}</dt><dd>{entry.finalizedBlock ?? '—'}{lag !== null ? ` (−${lag})` : ''}</dd>
                    {network.kind === 'evm' && <><dt>{t('networks.indexed')}</dt><dd>{entry.indexedBlock}</dd></>}
                    <dt>{t('networks.finalityRule')}</dt><dd>{finality}</dd>
                    {network.kind === 'evm' && <><dt>{t('networks.reorgs')}</dt><dd>{entry.reorgCount}{entry.lastReorgDepth ? ` (${t('networks.lastDepth', { depth: entry.lastReorgDepth })})` : ''}</dd></>}
                    {entry.lastReorgAt && <><dt>{t('networks.lastReorg')}</dt><dd>{formatDate(entry.lastReorgAt)}</dd></>}
                    <dt>{t('networks.updated')}</dt><dd>{formatDate(entry.updatedAt)}</dd>
                  </dl>
                  {entry.lastError && <p className="error">{entry.lastError}</p>}
                </>
              ) : (
                <p className="help">{network.enabled ? t('networks.waiting') : t('networks.notConfigured')}</p>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}
