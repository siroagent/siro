-- What each paid call cost Siro upstream, in 6-decimal units, at the providers' published rates (shared/costs.ts).
-- NULL for calls made before this column existed, or when a model call could not be priced.
-- A seller listing's whole price goes to the seller, so its cost is the amount itself.
ALTER TABLE settlements ADD COLUMN cost INTEGER;
