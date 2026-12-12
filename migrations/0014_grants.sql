-- Free runs Siro gives a named wallet (a partner, a creator trying Siro), counted per kind of tool:
-- 'video' for video tools, 'image' for image tools, 'call' for every other Siro tool. The wallet proves it is
-- the caller by signing the same one-day pass holders use; nothing is paid and nothing settles.
CREATE TABLE grants (
  address    TEXT    NOT NULL,   -- lowercase 0x…
  kind       TEXT    NOT NULL,   -- call | image | video
  total      INTEGER NOT NULL,
  used       INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (address, kind)
);
