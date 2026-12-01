import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { NavLink, Outlet, useOutletContext } from 'react-router-dom';
import { api, post, type Config, type Session } from '../api';
import { LanguageToggle, useI18n, type MessageKey } from '../i18n';

export const BrandMark = () => <span className="brand-mark" aria-hidden="true"><i /><i /></span>;

export function useConfig() {
  return useQuery({ queryKey: ['config'], queryFn: () => api<Config>('/api/config'), staleTime: Infinity });
}

export const useConsole = () => useOutletContext<{ config: Config }>();

function Login({ merchantName }: { merchantName: string }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [error, setError] = useState('');
  const login = useMutation({
    mutationFn: (password: string) => post('/api/session', { password }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['session'] }),
    onError: (failure: Error) => setError(failure.message),
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    login.mutate(String(new FormData(event.currentTarget).get('password') ?? ''));
  };

  return (
    <section className="login-layout panel" aria-labelledby="login-title">
      <div className="login-top"><div className="brand"><BrandMark /><span>{merchantName}</span></div><LanguageToggle /></div>
      <h1 id="login-title">{t('console.signInTitle')}</h1>
      <form className="stack-form" onSubmit={submit}>
        <label htmlFor="password">{t('console.password')}</label>
        <input id="password" name="password" type="password" autoComplete="current-password" required />
        <button className="button primary" type="submit" disabled={login.isPending}>{t('console.signIn')}</button>
        {error && <p className="message error" role="alert">{error}</p>}
      </form>
    </section>
  );
}

const navigation = [
  { to: '/', label: 'nav.overview' as MessageKey, icon: 'overview-icon', end: true },
  { to: '/orders', label: 'nav.orders' as MessageKey, icon: 'orders-icon', end: false },
  { to: '/review', label: 'nav.review' as MessageKey, icon: 'review-icon', end: false },
  { to: '/webhooks', label: 'nav.webhooks' as MessageKey, icon: 'webhooks-icon', end: false },
  { to: '/networks', label: 'nav.networks' as MessageKey, icon: 'networks-icon', end: false },
];

export function Console() {
  const { t } = useI18n();
  const client = useQueryClient();
  const config = useConfig();
  const session = useQuery({ queryKey: ['session'], queryFn: () => api<Session>('/api/session') });
  const logout = useMutation({
    mutationFn: () => api('/api/session', { method: 'DELETE' }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['session'] }),
  });

  if (config.isError || session.isError) return <p className="startup-message">{t('common.unreachable')}</p>;
  if (!config.data || !session.data) return <p className="startup-message">{t('common.loading')}</p>;
  if (!session.data.authenticated) return <Login merchantName={config.data.merchantName} />;

  return (
    <div className="console">
      <aside className="console-sidebar" aria-label="Merchant workspace">
        <NavLink className="brand console-brand" to="/">
          <BrandMark />
          <span className="console-brand-text">Multichain<span>Checkout</span></span>
        </NavLink>
        <nav className="console-nav" aria-label="Merchant navigation">
          {navigation.map((item) => (
            // NavLink sets aria-current="page" on the active link, which the stylesheet highlights.
            <NavLink key={item.to} to={item.to} end={item.end}>
              <span className={`nav-icon ${item.icon}`} aria-hidden="true" />{t(item.label)}
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="console-body">
        <header className="console-top">
          <span className="workspace-name">{config.data.merchantName}</span>
          <div className="console-top-actions">
            <span className="network-label"><span className="network-dot" aria-hidden="true" />{t('console.workspace')}</span>
            <LanguageToggle />
            {session.data.required && (
              <button className="button secondary compact" type="button" onClick={() => logout.mutate()}>{t('console.signOut')}</button>
            )}
          </div>
        </header>
        <div className="console-content">
          <Outlet context={{ config: config.data }} />
        </div>
      </div>
    </div>
  );
}
