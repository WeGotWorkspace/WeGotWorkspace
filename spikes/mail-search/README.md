Measurement spike only (not product code). See RESULTS.md.
Server: `php server/gen.php 100000 /tmp/x/mail-100k.db` then `php server/bench-sqlite.php …` / `bench-maria.php` (needs a MariaDB on 127.0.0.1:33999).
Client: `php server/gen-threads.php 0 <dir>/ignored.db 100000` writes client-threads-100000.jsonl next to it; put it in client/, `npm i minisearch@7.1.2 flexsearch@0.7.43`, then `node client/run.mjs 10000 100000`.
SQLite WASM: in sqlite-wasm/, `npm i @sqlite.org/sqlite-wasm@3.54.1-build1`, write vocab.txt (first 60k words of the seeded shuffle in server/gen.php, one per line), then `node run-sqlite.mjs 10000 100000`.
