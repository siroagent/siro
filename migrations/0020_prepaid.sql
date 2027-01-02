-- Prepaid balances for robot accounts (worker/prepaid.ts). Amounts are 6-decimal USDG units. Kept apart from
-- settlements: a call here moves no money on-chain, the top-up did.
CREATE TABLE prepaid_accounts (
  account TEXT    PRIMARY KEY,                       -- lower case
  balance INTEGER NOT NULL CHECK (balance >= 0)
);

-- One transfer counts once per sending account. A bundler can put two accounts' transfers in one transaction.
CREATE TABLE prepaid_topups (
  tx      TEXT    NOT NULL,
  account TEXT    NOT NULL,
  amount  INTEGER NOT NULL CHECK (amount > 0),
  at      INTEGER NOT NULL,
  PRIMARY KEY (tx, account)
);
CREATE INDEX prepaid_topups_account ON prepaid_topups (account, at);

-- state: running (money taken, tool not finished), done, refunded.
CREATE TABLE prepaid_calls (
  id         INTEGER PRIMARY KEY,
  account    TEXT    NOT NULL,
  nonce      TEXT    NOT NULL,
  resource   TEXT    NOT NULL,
  amount     INTEGER NOT NULL,
  state      TEXT    NOT NULL DEFAULT 'running',
  at         INTEGER NOT NULL,
  ms         INTEGER,
  cost       INTEGER,
  result_sha TEXT,
  UNIQUE (account, nonce)
);
CREATE INDEX prepaid_calls_account ON prepaid_calls (account, at);
CREATE INDEX prepaid_calls_state ON prepaid_calls (state, at);
