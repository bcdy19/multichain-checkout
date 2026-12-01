-- Orders are created by the merchant. `settlement` is maintained by domain/settlement.ts and only moves to
-- 'paid' once the accepted payment sits in a finalized block.
CREATE TABLE orders (
  id                 uuid PRIMARY KEY,
  amount_atomic      numeric(78, 0) NOT NULL CHECK (amount_atomic > 0),
  solana_reference   text NOT NULL UNIQUE,
  evm_reference      text NOT NULL UNIQUE,
  title              text,
  merchant_reference text,
  expires_at         timestamptz,
  settlement         text NOT NULL DEFAULT 'unpaid' CHECK (settlement IN ('unpaid', 'confirming', 'paid')),
  paid_at            timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_created_index ON orders (created_at DESC, id DESC);
CREATE INDEX orders_open_index ON orders (created_at) WHERE settlement <> 'paid';

-- One row per on-chain payment event. The identity survives a reorg: a transaction that is dropped and later
-- re-included keeps its hash, so the same row moves between 'observed', 'orphaned' and 'finalized' instead of
-- being counted twice.
CREATE TABLE payments (
  id                 bigserial PRIMARY KEY,
  order_id           uuid NOT NULL REFERENCES orders (id),
  network            text NOT NULL,
  tx_id              text NOT NULL,
  tx_event_ordinal   integer NOT NULL DEFAULT 0 CHECK (tx_event_ordinal >= 0),
  payer              text,
  amount_atomic      numeric(78, 0) NOT NULL CHECK (amount_atomic > 0),
  block_number       bigint,
  block_hash         text,
  block_time         timestamptz,
  state              text NOT NULL CHECK (state IN ('observed', 'finalized', 'orphaned')),
  disposition        text CHECK (disposition IN ('accepted', 'duplicate', 'late', 'unknown-time', 'wrong-amount')),
  first_observed_at  timestamptz NOT NULL DEFAULT now(),
  finalized_at       timestamptz,
  reviewed_at        timestamptz,
  review_note        text,
  review_event_at    timestamptz,
  UNIQUE (network, tx_id, tx_event_ordinal),
  -- An orphaned payment is not part of the canonical chain, so it has no classification.
  CHECK (state <> 'orphaned' OR disposition IS NULL)
);
CREATE INDEX payments_order_index ON payments (order_id);
CREATE INDEX payments_unfinalized_index ON payments (network, block_number) WHERE state = 'observed';
-- The database, not only the application, guarantees that an order is fulfilled by a single payment.
CREATE UNIQUE INDEX payments_one_accepted_per_order ON payments (order_id) WHERE disposition = 'accepted';

-- Append-only lifecycle history shown on the order page: observed → reorged out → re-included → finalized.
CREATE TABLE payment_events (
  id           bigserial PRIMARY KEY,
  payment_id   bigint NOT NULL REFERENCES payments (id),
  kind         text NOT NULL CHECK (kind IN ('observed', 'reorged-out', 'reincluded', 'finalized', 'reclassified')),
  block_number bigint,
  block_hash   text,
  detail       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payment_events_payment_index ON payment_events (payment_id, id);

-- Indexer progress per network. Advanced in the same transaction as the payments it covers, so a failed write
-- can never move the cursor past blocks whose payments were not stored.
CREATE TABLE chain_cursors (
  network          text PRIMARY KEY,
  block_number     bigint NOT NULL,
  block_hash       text,
  head_number      bigint,
  finalized_number bigint,
  last_reorg_at    timestamptz,
  last_reorg_depth integer,
  reorg_count      integer NOT NULL DEFAULT 0,
  last_error       text,
  last_error_at    timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- Hashes of recent, not yet finalized blocks. Used to find the common ancestor after a reorg, including one that
-- happened while the indexer was stopped.
CREATE TABLE chain_blocks (
  network     text NOT NULL,
  number      bigint NOT NULL,
  hash        text NOT NULL,
  parent_hash text NOT NULL,
  PRIMARY KEY (network, number)
);

-- Transactional outbox: events are written in the same transaction as the state change they describe.
CREATE TABLE outbox_events (
  id         uuid PRIMARY KEY,
  type       text NOT NULL,
  order_id   uuid REFERENCES orders (id),
  payload    jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outbox_events_order_index ON outbox_events (order_id, created_at);

CREATE TABLE webhook_deliveries (
  event_id         uuid PRIMARY KEY REFERENCES outbox_events (id),
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'dead')),
  attempts         integer NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  last_status_code integer,
  last_error       text,
  delivered_at     timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhook_deliveries_due_index ON webhook_deliveries (next_attempt_at) WHERE status = 'pending';

-- Idempotency-Key support for POST /api/orders.
CREATE TABLE idempotency_keys (
  key          text PRIMARY KEY,
  request_hash text NOT NULL,
  order_id     uuid NOT NULL REFERENCES orders (id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
