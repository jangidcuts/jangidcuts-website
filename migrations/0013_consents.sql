-- Dec 26: consent records + 18+ confirmation (DPDP). Already run once in the D1 console; kept here as the record.
-- consents: one row per consent (who, when, for what, how, which Terms/Privacy version, which request number).
-- users.adult_at: the moment the person confirmed they are 18 or older (the date of birth itself is never stored).
CREATE TABLE IF NOT EXISTS consents (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, user_id INTEGER, email TEXT, purpose TEXT NOT NULL, method TEXT, doc_version TEXT, ref TEXT, ipx TEXT, ua TEXT);
CREATE INDEX IF NOT EXISTS consents_user ON consents(user_id, at);
CREATE INDEX IF NOT EXISTS consents_email ON consents(email, at);
ALTER TABLE users ADD COLUMN adult_at INTEGER;
