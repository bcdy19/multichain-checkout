import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, post, type Order, type Summary } from '../api';
import { useConsole } from '../components/Console';
import { Badge, formatDate } from '../format';
import { useI18n, type MessageKey } from '../i18n';

type Mode = 'overview' | 'orders' | 'review';
const filters = ['all', 'pending', 'confirming', 'paid', 'expired'] as const;

const headings: Record<Mode, MessageKey> = {
  overview: 'orders.overview.title',
  orders: 'orders.orders.title',
  review: 'orders.review.title',
};

function CreateOrder({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const create = useMutation({
    mutationFn: (body: object) => post<Order>('/api/orders', body),
    onSuccess: (order) => {
      void client.invalidateQueries({ queryKey: ['orders'] });
      navigate(`/orders/${order.id}`);
    },
    onError: (failure: Error) => setError(failure.message),
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const expiry = String(form.get('expiry'));
    create.mutate({
      amount: String(form.get('amount')),
      title: String(form.get('title')) || null,
      merchantReference: String(form.get('merchantReference')) || null,
      expiresInMinutes: expiry ? Number(expiry) : null,
    });
  };

  return (
    <dialog ref={dialog} className="create-dialog" aria-labelledby="create-title" onClose={onClose}>
      <div className="dialog-header">
        <h2 id="create-title">{t('create.title')}</h2>
        <button className="button secondary compact" type="button" onClick={onClose}>{t('common.cancel')}</button>
      </div>
      <form className="stack-form" onSubmit={submit}>
        <label htmlFor="title">{t('create.orderTitle')} <span>{t('common.optional')}</span></label>
        <input id="title" name="title" maxLength={90} placeholder={t('create.orderTitlePlaceholder')} />
        <label htmlFor="merchantReference">{t('create.reference')} <span>{t('common.optional')}</span></label>
        <input id="merchantReference" name="merchantReference" maxLength={80} placeholder={t('create.referencePlaceholder')} />
        <label htmlFor="amount">{t('create.amount')}</label>
        <div className="amount-field">
          <input id="amount" name="amount" inputMode="decimal" placeholder="0.00" required autoFocus />
          <span>USDC</span>
        </div>
        <label htmlFor="expiry">{t('create.deadline')}</label>
        <select id="expiry" name="expiry" defaultValue="30">
          <option value="15">{t('create.15m')}</option>
          <option value="30">{t('create.30m')}</option>
          <option value="60">{t('create.1h')}</option>
          <option value="1440">{t('create.24h')}</option>
          <option value="">{t('create.noDeadline')}</option>
        </select>
        {error && <p className="message error" role="alert">{error}</p>}
        <button className="button primary" type="submit" disabled={create.isPending}>{t('create.submit')}</button>
      </form>
    </dialog>
  );
}

export function OrdersPage({ mode }: { mode: Mode }) {
  const { t } = useI18n();
  const { config } = useConsole();
  const [filter, setFilter] = useState<(typeof filters)[number]>('all');
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const searchTimer = useRef<number>(undefined);
  const [query, setQuery] = useState('');

  const status = mode === 'review' ? 'review' : filter === 'all' ? undefined : filter;
  const params = new URLSearchParams({ limit: mode === 'overview' ? '10' : '100' });
  if (status) params.set('status', status);
  if (query) params.set('q', query);

  const orders = useQuery({
    queryKey: ['orders', mode, status, query],
    queryFn: () => api<Order[]>(`/api/orders?${params}`),
    refetchInterval: 3_000,
  });
  const summary = useQuery({ queryKey: ['summary'], queryFn: () => api<Summary>('/api/summary'), refetchInterval: 3_000, enabled: mode === 'overview' });
  const networkLabel = (id: string) => config.networks.find((network) => network.id === id)?.label ?? id;
  const title = headings[mode];

  return (
    <>
      <div className="console-page-heading">
        <div><h1>{t(title)}</h1></div>
        {mode !== 'review' && (
          <button className="button primary" type="button" onClick={() => setCreating(true)}><span aria-hidden="true">+</span> {t('orders.new')}</button>
        )}
      </div>
      {creating && <CreateOrder onClose={() => setCreating(false)} />}

      {mode === 'overview' && summary.data && (
        <section className="metrics" aria-label={t('orders.metric.paidVolume')}>
          <div className="metric panel"><span>{t('orders.metric.paidVolume')}</span><strong>{summary.data.paidVolume} <span className="ticker">USDC</span></strong></div>
          <div className="metric panel"><span>{t('orders.metric.paid')}</span><strong>{summary.data.paid}</strong></div>
          <div className="metric panel"><span>{t('orders.metric.confirming')}</span><strong>{summary.data.confirming}</strong></div>
          <div className="metric panel"><span>{t('orders.metric.review')}</span><strong>{summary.data.review}</strong></div>
        </section>
      )}

      <section className="panel orders-panel">
        <div className="table-heading">
          <h2>{mode === 'overview' ? t('orders.recent') : t('orders.all')}</h2>
          {mode === 'overview' && <Link className="text-link" to="/orders">{t('orders.viewAll')}</Link>}
        </div>
        {mode === 'orders' && (
          <div className="table-controls">
            <div className="filters" aria-label={t('orders.col.status')}>
              {filters.map((value) => (
                <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>
                  {t(`orders.filter.${value}`)}
                </button>
              ))}
            </div>
            <label className="search-input">
              <span className="sr-only">{t('orders.searchLabel')}</span>
              <input type="search" placeholder={t('orders.search')} value={search} onChange={(event) => {
                setSearch(event.target.value);
                window.clearTimeout(searchTimer.current);
                searchTimer.current = window.setTimeout(() => setQuery(event.target.value), 250);
              }} />
            </label>
          </div>
        )}
        {orders.isError && <p className="message error orders-message">{orders.error.message}</p>}
        {orders.data?.length === 0 && <p className="message orders-message">{t('orders.empty')}</p>}
        {!!orders.data?.length && (
          <div className="table-wrap">
            <table className="data-table orders-table">
              <thead><tr><th>{t('orders.col.order')}</th><th>{t('orders.col.amount')}</th><th>{t('orders.col.status')}</th><th>{t('orders.col.network')}</th><th>{t('orders.col.created')}</th></tr></thead>
              <tbody>
                {orders.data.map((order) => {
                  const accepted = order.payments.find((payment) => payment.disposition === 'accepted');
                  return (
                    <tr key={order.id}>
                      <td data-label={t('orders.col.order')}>
                        <div className="order-identity">
                          <Link className="order-link" to={`/orders/${order.id}`}>{order.title ?? t('common.orderFallback', { id: order.id.slice(0, 8) })}</Link>
                          <span className="order-reference">{order.merchantReference ?? order.id.slice(0, 8)}</span>
                        </div>
                      </td>
                      <td data-label={t('orders.col.amount')}><span className="order-amount">{order.amount} USDC</span></td>
                      <td data-label={t('orders.col.status')}>
                        <div className="order-states">
                          <Badge value={order.status} />
                          {order.needsReview && <Badge value="review" />}
                        </div>
                      </td>
                      <td data-label={t('orders.col.network')} className="network-cell">{accepted ? networkLabel(accepted.network) : '—'}</td>
                      <td data-label={t('orders.col.created')}><span className="order-date">{formatDate(order.createdAt)}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
