-- Paying by burning $SIRO (worker/siropay.ts). A paid call lands in settlements like any other, with asset 'SIRO'
-- and the burned amount in wei; its amount column stays the tool's price in 6-decimal USD. Stablecoin totals,
-- /api/stats volume and the buyback leave these rows out: a burn is not money coming in.
ALTER TABLE settlements ADD COLUMN asset TEXT;
ALTER TABLE settlements ADD COLUMN siro_wei TEXT;

-- One $SIRO price reading a minute (USD per SIRO, ETH in USD, pool depth in USD). Kept two hours.
CREATE TABLE siro_price (
  at        INTEGER PRIMARY KEY,   -- unix seconds
  siro_usd  REAL    NOT NULL,
  eth_usd   REAL    NOT NULL,
  depth_usd REAL    NOT NULL
);

-- $SIRO quotes. siro_wei is unique: its last 9 digits carry the quote's number, so one burn matches one quote.
-- state: open (waiting for its burn, or a failed call's burn kept for a retry), running, used.
CREATE TABLE burn_quotes (
  id        TEXT    PRIMARY KEY,
  resource  TEXT    NOT NULL,
  payer     TEXT    NOT NULL,      -- lower case
  usd       INTEGER NOT NULL,      -- 6-decimal USD
  siro_wei  TEXT    NOT NULL UNIQUE,
  price     REAL    NOT NULL,      -- USD per SIRO the quote used
  created   INTEGER NOT NULL,
  expires   INTEGER NOT NULL,
  tx        TEXT    UNIQUE,        -- the burn, once seen
  state     TEXT    NOT NULL DEFAULT 'open',
  used_at   INTEGER
);
CREATE INDEX burn_quotes_expires ON burn_quotes (state, expires);
CREATE INDEX settlements_asset ON settlements (asset, at);
