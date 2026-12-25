CREATE TABLE payments (
  id           TEXT PRIMARY KEY,
  network      TEXT NOT NULL,              -- main | test
  currency     TEXT NOT NULL,              -- USD | ZEC
  amount       TEXT NOT NULL,              -- decimal string
  description  TEXT,
  reference    TEXT,
  mode         TEXT NOT NULL,              -- key (automatic) | merchant (manual)
  swaps        INTEGER NOT NULL,           -- 1 when SOL/USDC settlement is possible
  sealed       TEXT,                       -- AES-GCM: address, viewing key, one-time address. Cleared on close.
  status       TEXT NOT NULL DEFAULT 'open',
  due_zat      TEXT,
  received_zat TEXT NOT NULL DEFAULT '0',
  pending_zat  TEXT NOT NULL DEFAULT '0',
  settled_by   TEXT,
  idem         TEXT UNIQUE,
  scanned_to   INTEGER,
  scan_until   INTEGER,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  closed_at    INTEGER
);
CREATE INDEX payments_scan ON payments (network, scan_until) WHERE scan_until IS NOT NULL;
CREATE INDEX payments_closed ON payments (closed_at, expires_at);

CREATE TABLE quotes (
  id         TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL,
  method     TEXT NOT NULL,                -- zec | sol | usdc-sol | usdc-base
  zat        TEXT NOT NULL,                -- ZEC the merchant receives
  amount_in  TEXT NOT NULL,                -- what the payer sends, decimal
  pay_to     TEXT NOT NULL,
  rate       TEXT,                         -- USD per ZEC, when the price was converted
  state      TEXT NOT NULL,                -- pending | processing | incomplete | success | refunded | failed | expired
  origin_tx  TEXT,
  settle_tx  TEXT,
  refund_tag TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  deadline   INTEGER NOT NULL,
  checked_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX quotes_payment ON quotes (payment_id);
CREATE INDEX quotes_live ON quotes (state, checked_at);

CREATE TABLE deposits (                    -- confirmed native ZEC notes, matched by viewing key
  payment_id TEXT NOT NULL,
  txid       TEXT NOT NULL,
  action     INTEGER NOT NULL,
  zat        TEXT NOT NULL,
  height     INTEGER NOT NULL,
  time       INTEGER NOT NULL,
  PRIMARY KEY (txid, action)
);
CREATE INDEX deposits_payment ON deposits (payment_id);
