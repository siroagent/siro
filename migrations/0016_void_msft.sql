-- One more row with the fault of 0015: MSFT on 13 December started from 439.15, the MSFT/SPY pool, while the
-- dollar pool last traded at 443.15. It had been graded a loss. The row stays, with the prices as logged.
UPDATE signal_log
   SET result = 'void',
       note = 'Wrong price: taken from a pool paired with SPY, below what the token traded for in dollars.'
 WHERE id = 5 AND symbol = 'MSFT' AND source = 'daily';
