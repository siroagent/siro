-- Winter doors: one tool a day at a low price. The rows are added by hand, so the list is not public before its day.
CREATE TABLE doors (
  day      INTEGER PRIMARY KEY,             -- day of December 2026, UTC
  resource TEXT    NOT NULL,
  used     INTEGER NOT NULL DEFAULT 0       -- calls at the door price that settled or are running
);
