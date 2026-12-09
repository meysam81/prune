-- name: GetHeader :one
SELECT public_key, ver, nonce, last_seen_day FROM boards WHERE id = sqlc.arg(id);

-- name: GetRecord :one
SELECT ver, nonce, ct FROM boards WHERE id = sqlc.arg(id);

-- name: InsertBoard :exec
INSERT INTO boards (id, public_key, ver, created_day, last_seen_day, nonce, ct)
VALUES (sqlc.arg(id), sqlc.arg(public_key), sqlc.arg(ver), sqlc.arg(day), sqlc.arg(day), sqlc.arg(nonce), sqlc.arg(ct));

-- name: UpdateBoard :execrows
UPDATE boards
SET ver = sqlc.arg(new_ver), nonce = sqlc.arg(nonce), ct = sqlc.arg(ct), last_seen_day = MAX(last_seen_day, sqlc.arg(day))
WHERE id = sqlc.arg(id) AND ver = sqlc.arg(base_ver) AND sqlc.arg(new_ver) > ver;

-- name: TouchBoard :exec
UPDATE boards SET last_seen_day = sqlc.arg(day) WHERE id = sqlc.arg(id) AND last_seen_day < sqlc.arg(day);

-- name: DeleteBoard :execrows
DELETE FROM boards WHERE id = sqlc.arg(id);

-- name: CountBoards :one
SELECT COUNT(*) FROM boards;

-- name: ReapUnvisited :execrows
DELETE FROM boards WHERE id IN (
    SELECT b.id FROM boards AS b WHERE b.last_seen_day = b.created_day AND b.created_day < sqlc.arg(cutoff) LIMIT 50
);

-- name: ReapIdle :execrows
DELETE FROM boards WHERE id IN (
    SELECT b.id FROM boards AS b WHERE b.last_seen_day < sqlc.arg(cutoff) LIMIT 50
);
