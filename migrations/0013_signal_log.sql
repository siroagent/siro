-- Public track record of Stock Token Signal (/signals, /api/signals). A row is written when the signal is made,
-- with the price it starts from, and graded by the cron 24 hours later against the same price source.
-- source: 'daily' (the watchlist run on weekdays at 15:00 UTC) or 'paid' (a paid call). Rows are never deleted.
-- result: 'win' | 'loss' | 'flat' (moved less than 0.25%) for bullish/bearish; 'no call' for neutral or
-- insufficient data; 'void' when no price was readable at grading time. NULL until graded.
CREATE TABLE signal_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  source TEXT NOT NULL,
  stance TEXT NOT NULL,
  summary TEXT NOT NULL,
  risks TEXT NOT NULL,
  basis TEXT NOT NULL,
  entry REAL NOT NULL,
  reference REAL,
  dex REAL,
  premium_pct REAL,
  liquidity REAL,
  at INTEGER NOT NULL,
  due INTEGER NOT NULL,
  exit REAL,
  move_pct REAL,
  result TEXT,
  graded_at INTEGER
);
CREATE INDEX signal_log_at ON signal_log (at);
CREATE INDEX signal_log_due ON signal_log (due) WHERE result IS NULL;
