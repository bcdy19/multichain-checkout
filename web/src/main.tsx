import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { Console } from './components/Console';
import { CheckoutPage } from './pages/Checkout';
import { NetworksPage } from './pages/Networks';
import { OrderDetailPage } from './pages/OrderDetail';
import { OrdersPage } from './pages/Orders';
import { WebhooksPage } from './pages/Webhooks';
import { I18nProvider } from './i18n';
import './styles.css';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } },
});

const router = createBrowserRouter([
  { path: '/checkout/:id', element: <CheckoutPage /> },
  {
    element: <Console />,
    children: [
      { path: '/', element: <OrdersPage mode="overview" /> },
      { path: '/orders', element: <OrdersPage mode="orders" /> },
      { path: '/review', element: <OrdersPage mode="review" /> },
      { path: '/orders/:id', element: <OrderDetailPage /> },
      { path: '/webhooks', element: <WebhooksPage /> },
      { path: '/networks', element: <NetworksPage /> },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <RouterProvider router={router} />
      </I18nProvider>
    </QueryClientProvider>
  </StrictMode>,
);
