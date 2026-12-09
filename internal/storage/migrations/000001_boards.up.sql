CREATE TABLE boards (
    id BLOB NOT NULL PRIMARY KEY,
    public_key BLOB NOT NULL,
    ver INTEGER NOT NULL,
    created_day INTEGER NOT NULL,
    last_seen_day INTEGER NOT NULL,
    nonce BLOB NOT NULL,
    ct BLOB NOT NULL,
    CHECK (length(id) = 16 AND length(public_key) = 32 AND length(nonce) = 12 AND ver >= 1)
) STRICT;
