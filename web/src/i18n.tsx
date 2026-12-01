import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export type Lang = 'en' | 'ko';

const en = {
  // Shared
  'common.loading': 'Loading…',
  'common.unreachable': 'Unable to reach the checkout server.',
  'common.optional': 'Optional',
  'common.cancel': 'Cancel',
  'common.copied': 'Copied',
  'common.none': 'None',
  'common.testnetsOnly': 'Testnets only',
  'common.orderFallback': 'Order {id}',
  'lang.switch': '한국어',
  'lang.switchLabel': 'Switch language to Korean',

  // Status badges
  'badge.pending': 'Awaiting payment',
  'badge.confirming': 'Confirming',
  'badge.paid': 'Paid',
  'badge.expired': 'Expired',
  'badge.review': 'Needs review',
  'badge.observed': 'Observed',
  'badge.finalized': 'Final',
  'badge.orphaned': 'Reorged out',
  'badge.accepted': 'Accepted',
  'badge.duplicate': 'Duplicate',
  'badge.late': 'Late',
  'badge.wrong-amount': 'Wrong amount',
  'badge.unknown-time': 'Unknown time',
  'badge.delivered': 'Delivered',
  'badge.dead': 'Failed',
  'badge.not-configured': 'No endpoint',
  'badge.healthy': 'Syncing',
  'badge.error': 'Error',
  'badge.off': 'Off',

  // Console shell
  'console.signInTitle': 'Merchant sign in',
  'console.password': 'Password',
  'console.signIn': 'Sign in',
  'console.signOut': 'Sign out',
  'console.workspace': 'Testnet workspace',
  'nav.overview': 'Overview',
  'nav.orders': 'Orders',
  'nav.review': 'Review queue',
  'nav.webhooks': 'Webhooks',
  'nav.networks': 'Networks',

  // Orders / overview / review
  'orders.overview.title': 'Overview',
  'orders.orders.title': 'Orders',
  'orders.review.title': 'Review queue',
  'orders.new': 'New order',
  'orders.metric.paidVolume': 'Paid volume',
  'orders.metric.paid': 'Paid orders',
  'orders.metric.confirming': 'Confirming',
  'orders.metric.review': 'Needs review',
  'orders.recent': 'Recent orders',
  'orders.all': 'All orders',
  'orders.viewAll': 'View all',
  'orders.filter.all': 'All',
  'orders.filter.pending': 'Pending',
  'orders.filter.confirming': 'Confirming',
  'orders.filter.paid': 'Paid',
  'orders.filter.expired': 'Expired',
  'orders.search': 'Search title, reference or ID',
  'orders.searchLabel': 'Search orders',
  'orders.empty': 'No orders here yet.',
  'orders.col.order': 'Order',
  'orders.col.amount': 'Amount',
  'orders.col.status': 'Status',
  'orders.col.network': 'Network',
  'orders.col.created': 'Created',
  'create.title': 'New order',
  'create.orderTitle': 'Order title',
  'create.orderTitlePlaceholder': 'e.g. Design consultation',
  'create.reference': 'Internal reference',
  'create.referencePlaceholder': 'e.g. INV-1042',
  'create.amount': 'Amount',
  'create.deadline': 'Payment deadline',
  'create.15m': '15 minutes',
  'create.30m': '30 minutes',
  'create.1h': '1 hour',
  'create.24h': '24 hours',
  'create.noDeadline': 'No deadline',
  'create.submit': 'Create checkout link',

  // Order detail
  'detail.back': 'Orders',
  'detail.summary': 'Order summary',
  'detail.orderId': 'Order ID',
  'detail.created': 'Created',
  'detail.deadline': 'Deadline',
  'detail.paid': 'Paid',
  'detail.evmReference': 'EVM reference',
  'detail.solanaReference': 'Solana reference',
  'detail.checkout': 'Customer checkout',
  'detail.checkoutHelp': 'Share this link. The customer picks a network and pays.',
  'detail.checkoutUrl': 'Checkout URL',
  'detail.copyLink': 'Copy link',
  'detail.openCheckout': 'Open checkout ↗',
  'detail.reviewTitle': 'Payment review',
  'detail.reviewHelp': 'These final payments did not fulfil the order. Record what you did (for example, a refund).',
  'detail.reviewNote': 'Review note',
  'detail.markReviewed': 'Mark as reviewed',
  'detail.payments': 'Payments',
  'detail.noPayments': 'No payments yet. The indexers check every few seconds.',
  'detail.events': 'Merchant events',
  'detail.eventsOff': 'Set WEBHOOK_URL to deliver these.',
  'detail.loading': 'Loading order…',
  'payment.amount': 'Amount',
  'payment.payer': 'Payer',
  'payment.block': 'Block',
  'payment.blockTime': 'Block time',
  'payment.history': 'Payment history',
  'payment.reviewed': 'Reviewed {date}',
  'event.observed': 'Seen',
  'event.observedIn': 'Seen in block {block}',
  'event.reorgedOut': 'Block {block} was replaced by a reorg (common ancestor {ancestor})',
  'event.reincluded': 'Included again',
  'event.reincludedIn': 'Included again in block {block}',
  'event.finalized': 'Final',
  'event.finalizedIn': 'Final in block {block}',
  'event.reclassified': 'Reclassified from {from} to {to}',

  // Webhooks
  'webhooks.title': 'Webhooks',
  'webhooks.recent': 'Recent events',
  'webhooks.configured': 'Endpoint configured',
  'webhooks.notConfigured': 'No endpoint configured — events are recorded only',
  'deliveries.empty': 'No events yet.',
  'deliveries.event': 'Event',
  'deliveries.order': 'Order',
  'deliveries.created': 'Created',
  'deliveries.delivery': 'Delivery',
  'deliveries.attempts': 'Attempts',
  'deliveries.actions': 'Actions',
  'deliveries.nextAttempt': 'Next attempt {date}',
  'deliveries.resend': 'Resend',
  'deliveries.retry': 'Retry now',

  // Networks
  'networks.title': 'Networks',
  'networks.head': 'Head',
  'networks.finalized': 'Finalized',
  'networks.indexed': 'Indexed through',
  'networks.finalityRule': 'Finality rule',
  'networks.reorgs': 'Reorgs handled',
  'networks.lastDepth': 'last depth {depth}',
  'networks.lastReorg': 'Last reorg',
  'networks.updated': 'Updated',
  'networks.rule.solana': 'finalized commitment',
  'networks.rule.depth': '{blocks} blocks deep',
  'networks.rule.tag': 'finalized block tag',
  'networks.rule.safe': 'safe block tag (batch on L1)',
  'networks.waiting': 'Waiting for the first sync…',
  'networks.notConfigured': 'Not configured. See .env.example.',

  // Checkout
  'checkout.fallbackTitle': 'Checkout',
  'checkout.order': 'Order',
  'checkout.payBefore': 'Pay before',
  'checkout.confirming': 'Payment received — waiting for the network to finalize it.',
  'checkout.confirmingHelp': 'Most networks finalize within a minute. You can close this page.',
  'checkout.paid': 'Paid. Thank you!',
  'checkout.expired': 'This payment link has expired. If you already sent a payment, the merchant will review it.',
  'checkout.transactions': 'Transactions',
  'checkout.noNetworks': 'No payment networks are configured.',
  'checkout.networkLegend': 'Payment network',
  'checkout.testUsdc': 'Test USDC',
  'checkout.unavailable': 'Not available',
  'checkout.qrAlt': 'Solana Pay QR code for this order',
  'checkout.qrHelp': 'Scan with a Solana wallet set to Devnet. Pay with test USDC and keep a little test SOL for fees.',
  'checkout.openWallet': 'Open wallet',
  'checkout.copyRequest': 'Copy payment request',
  'checkout.payBrowser': 'Pay with browser wallet',
  'checkout.devnetHint': 'Set your wallet to Solana Devnet before paying.',
  'checkout.submitted': 'Payment submitted. This page updates when the network confirms it.',
  'checkout.installEvm': 'Install a browser wallet such as MetaMask to pay on {network}.',
  'checkout.evmHelp': 'Pay {amount} test USDC on {network}. Your wallet asks for one signature and one transaction.',
  'checkout.payWallet': 'Pay with wallet',

  // Wallet progress
  'wallet.connect': 'Connect your wallet…',
  'wallet.preparing': 'Preparing the transfer…',
  'wallet.approve': 'Approve the payment in your wallet…',
  'wallet.signPermit': 'Sign the payment authorization in your wallet…',
  'wallet.confirmTx': 'Confirm the payment transaction…',
  'wallet.approveExact': 'Approve the exact payment amount…',
  'wallet.noSolana': 'No Solana wallet found.',
  'wallet.noEvm': 'No EVM wallet or network configuration.',
  'wallet.lowBalance': 'This account has less than {amount} test USDC.',
  'wallet.cancelled': 'You cancelled the request in your wallet.',
};

export type MessageKey = keyof typeof en;

const ko: Record<MessageKey, string> = {
  'common.loading': '불러오는 중…',
  'common.unreachable': '결제 서버에 연결할 수 없습니다.',
  'common.optional': '선택',
  'common.cancel': '취소',
  'common.copied': '복사됨',
  'common.none': '없음',
  'common.testnetsOnly': '테스트넷 전용',
  'common.orderFallback': '주문 {id}',
  'lang.switch': 'English',
  'lang.switchLabel': '언어를 영어로 바꾸기',

  'badge.pending': '결제 대기',
  'badge.confirming': '확인 중',
  'badge.paid': '결제 완료',
  'badge.expired': '만료',
  'badge.review': '검토 필요',
  'badge.observed': '감지됨',
  'badge.finalized': '확정',
  'badge.orphaned': 'reorg로 제외',
  'badge.accepted': '승인',
  'badge.duplicate': '중복',
  'badge.late': '기한 초과',
  'badge.wrong-amount': '금액 불일치',
  'badge.unknown-time': '시간 불명',
  'badge.delivered': '전달됨',
  'badge.dead': '실패',
  'badge.not-configured': '수신처 없음',
  'badge.healthy': '동기화 중',
  'badge.error': '오류',
  'badge.off': '꺼짐',

  'console.signInTitle': '가맹점 로그인',
  'console.password': '비밀번호',
  'console.signIn': '로그인',
  'console.signOut': '로그아웃',
  'console.workspace': '테스트넷 작업 공간',
  'nav.overview': '개요',
  'nav.orders': '주문',
  'nav.review': '검토 대기열',
  'nav.webhooks': 'Webhook',
  'nav.networks': '네트워크',

  'orders.overview.title': '개요',
  'orders.orders.title': '주문',
  'orders.review.title': '검토 대기열',
  'orders.new': '새 주문',
  'orders.metric.paidVolume': '결제 금액 합계',
  'orders.metric.paid': '결제 완료 주문',
  'orders.metric.confirming': '확인 중',
  'orders.metric.review': '검토 필요',
  'orders.recent': '최근 주문',
  'orders.all': '전체 주문',
  'orders.viewAll': '전체 보기',
  'orders.filter.all': '전체',
  'orders.filter.pending': '결제 대기',
  'orders.filter.confirming': '확인 중',
  'orders.filter.paid': '결제 완료',
  'orders.filter.expired': '만료',
  'orders.search': '제목, 참조번호, ID 검색',
  'orders.searchLabel': '주문 검색',
  'orders.empty': '아직 주문이 없습니다.',
  'orders.col.order': '주문',
  'orders.col.amount': '금액',
  'orders.col.status': '상태',
  'orders.col.network': '네트워크',
  'orders.col.created': '생성',
  'create.title': '새 주문',
  'create.orderTitle': '주문 제목',
  'create.orderTitlePlaceholder': '예: 디자인 상담',
  'create.reference': '내부 참조번호',
  'create.referencePlaceholder': '예: INV-1042',
  'create.amount': '금액',
  'create.deadline': '결제 기한',
  'create.15m': '15분',
  'create.30m': '30분',
  'create.1h': '1시간',
  'create.24h': '24시간',
  'create.noDeadline': '기한 없음',
  'create.submit': '결제 링크 만들기',

  'detail.back': '주문',
  'detail.summary': '주문 요약',
  'detail.orderId': '주문 ID',
  'detail.created': '생성',
  'detail.deadline': '기한',
  'detail.paid': '결제 완료',
  'detail.evmReference': 'EVM reference',
  'detail.solanaReference': 'Solana reference',
  'detail.checkout': '손님 결제 페이지',
  'detail.checkoutHelp': '이 링크를 손님에게 보내세요. 손님이 네트워크를 골라 결제합니다.',
  'detail.checkoutUrl': '결제 페이지 URL',
  'detail.copyLink': '링크 복사',
  'detail.openCheckout': '결제 페이지 열기 ↗',
  'detail.reviewTitle': '결제 검토',
  'detail.reviewHelp': '확정됐지만 주문을 채우지 못한 결제입니다. 어떻게 처리했는지(예: 환불) 기록하세요.',
  'detail.reviewNote': '검토 메모',
  'detail.markReviewed': '검토 완료로 표시',
  'detail.payments': '결제',
  'detail.noPayments': '아직 결제가 없습니다. 인덱서가 몇 초마다 확인합니다.',
  'detail.events': '가맹점 이벤트',
  'detail.eventsOff': 'WEBHOOK_URL을 설정하면 전달됩니다.',
  'detail.loading': '주문을 불러오는 중…',
  'payment.amount': '금액',
  'payment.payer': '결제자',
  'payment.block': '블록',
  'payment.blockTime': '블록 시간',
  'payment.history': '결제 이력',
  'payment.reviewed': '{date}에 검토함',
  'event.observed': '감지됨',
  'event.observedIn': '블록 {block}에서 감지',
  'event.reorgedOut': '블록 {block}이 reorg로 교체됨 (공통 조상 {ancestor})',
  'event.reincluded': '다시 포함됨',
  'event.reincludedIn': '블록 {block}에 다시 포함',
  'event.finalized': '확정',
  'event.finalizedIn': '블록 {block}에서 확정',
  'event.reclassified': '{from}에서 {to}로 재분류',

  'webhooks.title': 'Webhook',
  'webhooks.recent': '최근 이벤트',
  'webhooks.configured': '수신처 설정됨',
  'webhooks.notConfigured': '수신처 없음 — 이벤트를 기록만 합니다',
  'deliveries.empty': '아직 이벤트가 없습니다.',
  'deliveries.event': '이벤트',
  'deliveries.order': '주문',
  'deliveries.created': '생성',
  'deliveries.delivery': '전달',
  'deliveries.attempts': '시도',
  'deliveries.actions': '작업',
  'deliveries.nextAttempt': '다음 시도 {date}',
  'deliveries.resend': '다시 보내기',
  'deliveries.retry': '지금 재시도',

  'networks.title': '네트워크',
  'networks.head': '최신 블록',
  'networks.finalized': '확정 블록',
  'networks.indexed': '처리한 블록',
  'networks.finalityRule': '확정 기준',
  'networks.reorgs': '처리한 reorg',
  'networks.lastDepth': '최근 깊이 {depth}',
  'networks.lastReorg': '최근 reorg',
  'networks.updated': '갱신',
  'networks.rule.solana': 'finalized commitment',
  'networks.rule.depth': '{blocks}블록 깊이',
  'networks.rule.tag': 'finalized 블록 태그',
  'networks.rule.safe': 'safe 블록 태그 (L1 게시)',
  'networks.waiting': '첫 동기화를 기다리는 중…',
  'networks.notConfigured': '설정되지 않음. .env.example을 참고하세요.',

  'checkout.fallbackTitle': '결제',
  'checkout.order': '주문',
  'checkout.payBefore': '결제 기한',
  'checkout.confirming': '결제를 받았습니다 — 네트워크에서 확정되기를 기다리는 중입니다.',
  'checkout.confirmingHelp': '대부분 1분 안에 확정됩니다. 이 페이지를 닫아도 됩니다.',
  'checkout.paid': '결제가 완료되었습니다. 감사합니다!',
  'checkout.expired': '결제 링크가 만료되었습니다. 이미 결제하셨다면 가맹점이 확인해 드립니다.',
  'checkout.transactions': '거래',
  'checkout.noNetworks': '설정된 결제 네트워크가 없습니다.',
  'checkout.networkLegend': '결제 네트워크',
  'checkout.testUsdc': '테스트 USDC',
  'checkout.unavailable': '사용 불가',
  'checkout.qrAlt': '이 주문의 Solana Pay QR 코드',
  'checkout.qrHelp': 'Devnet으로 설정한 Solana 지갑으로 스캔하세요. 테스트 USDC로 결제하며, 수수료용 테스트 SOL이 조금 필요합니다.',
  'checkout.openWallet': '지갑 열기',
  'checkout.copyRequest': '결제 요청 복사',
  'checkout.payBrowser': '브라우저 지갑으로 결제',
  'checkout.devnetHint': '결제하기 전에 지갑을 Solana Devnet으로 맞추세요.',
  'checkout.submitted': '결제를 보냈습니다. 네트워크에서 확인되면 이 페이지가 갱신됩니다.',
  'checkout.installEvm': '{network}에서 결제하려면 MetaMask 같은 브라우저 지갑을 설치하세요.',
  'checkout.evmHelp': '{network}에서 테스트 USDC {amount}개를 결제합니다. 지갑에서 서명 1번과 거래 1번을 요청합니다.',
  'checkout.payWallet': '지갑으로 결제',

  'wallet.connect': '지갑을 연결하세요…',
  'wallet.preparing': '송금 거래를 준비하는 중…',
  'wallet.approve': '지갑에서 결제를 승인하세요…',
  'wallet.signPermit': '지갑에서 결제 승인 서명을 하세요…',
  'wallet.confirmTx': '결제 거래를 확인하세요…',
  'wallet.approveExact': '결제 금액만큼 사용을 승인하세요…',
  'wallet.noSolana': 'Solana 지갑을 찾을 수 없습니다.',
  'wallet.noEvm': 'EVM 지갑 또는 네트워크 설정이 없습니다.',
  'wallet.lowBalance': '이 계정의 테스트 USDC가 {amount}개보다 적습니다.',
  'wallet.cancelled': '지갑에서 요청을 취소했습니다.',
};

const dictionaries: Record<Lang, Record<MessageKey, string>> = { en, ko };
const STORAGE_KEY = 'checkout.lang';

function initialLang(): Lang {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'ko') return saved;
  } catch {
    // Storage can be unavailable (private mode, blocked site data); fall back to the browser language.
  }
  return navigator.language.toLowerCase().startsWith('ko') ? 'ko' : 'en';
}

// Module-level copy so non-React code (wallet helpers, date formatting) speaks the same language.
let current: Lang = initialLang();

export function translate(key: MessageKey, values?: Record<string, string | number>): string {
  const template = dictionaries[current][key] ?? en[key];
  return values ? template.replace(/\{(\w+)\}/g, (match, name: string) => String(values[name] ?? match)) : template;
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  return new Intl.DateTimeFormat(current === 'ko' ? 'ko-KR' : 'en-US', { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value));
}

const I18nContext = createContext<{ lang: Lang; setLang: (lang: Lang) => void } | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(current);
  const setLang = useCallback((next: Lang) => {
    current = next;
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Not persisted; the choice still applies for this visit.
    }
    setLangState(next);
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  const value = useMemo(() => ({ lang, setLang }), [lang, setLang]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** Subscribes the component to language changes and returns the translator. */
export function useI18n() {
  const context = useContext(I18nContext);
  if (!context) throw new Error('useI18n must be used inside I18nProvider.');
  return { ...context, t: translate };
}

export function LanguageToggle() {
  const { lang, setLang } = useI18n();
  return (
    <button className="button secondary compact lang-toggle" type="button" aria-label={translate('lang.switchLabel')}
      onClick={() => setLang(lang === 'en' ? 'ko' : 'en')}>
      {translate('lang.switch')}
    </button>
  );
}
