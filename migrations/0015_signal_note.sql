-- A public reason on a row of the signal log, shown on /signals next to its result.
ALTER TABLE signal_log ADD COLUMN note TEXT;
-- Four rows started from a wrong price. Siro took the token price from GeckoTerminal, which priced AMD and PLTR
-- through their SPY pools, 2% to 6% under the dollar pools. The rows stay, with the prices as logged.
UPDATE signal_log
   SET result = 'void',
       graded_at = COALESCE(graded_at, unixepoch()),
       note = 'Wrong price: taken from a pool paired with SPY, below what the token traded for in dollars.'
 WHERE id IN (9, 10, 19, 20) AND symbol IN ('AMD', 'PLTR') AND source = 'daily';
