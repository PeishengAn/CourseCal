// Run after the business scenarios in smoke.sh.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { backup, DatabaseSync } from "node:sqlite";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
  appendFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const temp = mkdtempSync(join(tmpdir(), "cc-backup-"));
const source = join(temp, "test.db");
const env = {
  ...process.env,
  COURSECAL_DB: source,
  COURSECAL_AUTO_BACKUP: "1",
  PORT: "0",
};
const run = (...args) =>
  execFileSync(process.execPath, ["backup.mjs", ...args], {
    env,
    encoding: "utf8",
  }).trim();
function reject(message, ...args) {
  const result = spawnSync(process.execPath, ["backup.mjs", ...args], {
    env,
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, message);
}
try {
  reject(/打开|open/, "create");
  assert(!existsSync(source));
  const original = new DatabaseSync(process.env.COURSECAL_DB, {
    readOnly: true,
  });
  try {
    await backup(original, source);
  } finally {
    original.close();
  }
  const live = new DatabaseSync(source);
  try {
    live.exec(
      "PRAGMA journal_mode=WAL; INSERT INTO invitations SELECT 'test-invite',id,9999999999999 FROM users WHERE role='teacher' LIMIT 1",
    );
    const manual = run("create");
    assert.equal(statSync(manual).mode & 0o777, 0o600);
    run("verify", manual);
    const restored = join(temp, "restored.db");
    run("restore", manual, restored);
    const recovered = new DatabaseSync(restored, { readOnly: true });
    try {
      const tables = live
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'",
        )
        .all();
      for (const { name } of tables) {
        const query =
          'SELECT * FROM "' + name.replaceAll('"', '""') + '" ORDER BY rowid';
        const rows = live.prepare(query).all();
        if (
          ["reservations", "credits", "sessions", "invitations"].includes(name)
        )
          assert(rows.length > 0);
        assert.deepEqual(
          recovered.prepare(query).all(),
          ["sessions", "invitations"].includes(name) ? [] : rows,
          name,
        );
      }
    } finally {
      recovered.close();
    }
    reject(/已存在/, "restore", manual, source);
    reject(/已存在/, "restore", manual, restored);
    const bad = join(temp, basename(manual));
    copyFileSync(manual, bad);
    appendFileSync(bad, "broken");
    reject(/SHA-256/, "verify", bad);
    reject(/SHA-256/, "restore", bad, join(temp, "bad.db"));
    assert(!existsSync(join(temp, "bad.db")));
    console.log(
      "PASS WAL snapshot, restore, business tables, session and invite invalidation, overwrite and corruption checks",
    );

    for (let i = 1; i <= 8; i++)
      copyFileSync(
        manual,
        join(
          dirname(manual),
          basename(manual).replace(/^manual-\d{8}/, "auto-2000010" + i),
        ),
      );
    const server = spawn(process.execPath, ["server.ts"], {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    try {
      const [message] = await once(server.stdout, "data", {
        signal: AbortSignal.timeout(10000),
      });
      assert.match(message.toString(), /自动备份完成/);
    } finally {
      server.kill();
      await once(server, "exit");
    }
    assert.equal(run("auto"), "");
    const files = run("list").split("\n");
    assert(files.includes(manual));
    assert.equal(files.length, 8);
    assert(!files.some((f) => /auto-2000010[12]/.test(f)));
    for (const f of files) run("verify", f);
    console.log(
      "PASS scheduled startup, daily deduplication, seven automatic snapshots and manual retention",
    );
  } finally {
    live.close();
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
