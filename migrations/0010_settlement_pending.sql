-- A settlement the facilitator broadcast but did not confirm. 0 confirmed, 1 pending, 2 reverted on-chain.
-- Totals in /api/stats and /api/ledger count only 0; /api/ledger checks pending rows against the chain.
ALTER TABLE settlements ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;
