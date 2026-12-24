-- Reset links asked for before their identifiers were hashed. Better Auth still looks a token up
-- under its plain identifier when the hashed one is missing, so these would keep working, and
-- SQLite cannot hash them in place. Hashed identifiers carry no prefix, so this ends only the old
-- ones. Whoever holds one asks for another.
DELETE FROM verification WHERE identifier GLOB 'reset-password:*';
