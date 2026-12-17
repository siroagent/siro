-- New-wallet rewards (shared/rewards.ts): one row per wallet that signed its claim. tx is the $SIRO transfer,
-- added by hand after the team sends it. The burn of unclaimed rewards is a row with address 'burn'.
CREATE TABLE reward_claims (
  address    TEXT    PRIMARY KEY,
  claimed_at INTEGER NOT NULL,     -- unix seconds
  signature  TEXT    NOT NULL,
  tx         TEXT
);
