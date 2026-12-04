-- Paid calls that failed after the payment was signed and verified: nothing settled and the nonce was released.
-- Public at /api/failures so anyone can check, per row, that the signed transfer was never used
-- (EVM: authorizationState(payer, nonce) on the token stays false). kind: 'error' a tool error, 'crash' an
-- unexpected exception, 'settle' the transfer failed after the tool ran, 'test' a fail test the payer asked for.
CREATE TABLE failures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  resource TEXT NOT NULL,
  kind TEXT NOT NULL,
  code TEXT NOT NULL,
  network TEXT NOT NULL,
  token TEXT NOT NULL,
  payer TEXT NOT NULL,
  amount INTEGER NOT NULL,
  nonce TEXT,
  valid_before INTEGER,
  at INTEGER NOT NULL
);
CREATE INDEX failures_at ON failures (at);
