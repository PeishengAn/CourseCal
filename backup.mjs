import { backup, DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  unlink,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

const source = resolve(process.env.COURSECAL_DB || "coursecal.db");
const folder = source + ".backups";
const pattern = /^(auto|manual)-(\d{8})-(\d{9})-([a-f0-9]{64})\.db$/;
const day = 86400000;
const stamp = (time) =>
  new Date(time + 8 * 3600000).toISOString().replace(/\D/g, "");
const filename = "snapshot.db";

async function checksum(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function inspect(path, mode = "verify") {
  const db = new DatabaseSync(path, { readOnly: mode === "verify" });
  try {
    db.exec("PRAGMA trusted_schema=OFF");
    if (
      db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok" ||
      db.prepare("PRAGMA foreign_key_check").get()
    )
      throw Error("数据库完整性检查失败");
    for (const table of [
      "users",
      "memberships",
      "classes",
      "reservations",
      "credits",
      "terms",
      "sessions",
      "invitations",
    ]) {
      if (
        !db
          .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
          .get(table)
      )
        throw Error("缺少 CourseCal 数据表 " + table);
    }
    // Keep the published snapshot self-contained even if the source runs in WAL mode.
    if (mode === "snapshot") db.exec("PRAGMA journal_mode=DELETE");
    if (mode === "restore")
      db.exec("BEGIN; DELETE FROM sessions; DELETE FROM invitations; COMMIT;");
  } finally {
    db.close();
  }
}

async function verify(path, name = basename(path), mode = "verify") {
  const match = pattern.exec(name);
  if (!match || (await checksum(path)) !== match[4])
    throw Error("文件名或 SHA-256 校验失败");
  inspect(path, mode);
}

async function list() {
  try {
    const entries = await readdir(folder, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && pattern.test(e.name))
      .map((e) => e.name)
      .sort((a, b) =>
        b.slice(b.indexOf("-")).localeCompare(a.slice(a.indexOf("-"))),
      );
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

// Stage in a private directory on the destination filesystem. link() never replaces a file.
async function publish(parent, build) {
  const temp = await mkdtemp(join(parent, ".coursecal-stage-"));
  try {
    const path = join(temp, filename);
    const destination = await build(path);
    await chmod(path, 0o600);
    await link(path, destination);
    console.log(destination);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function create(automatic) {
  const now = Date.now();
  const time = stamp(now);
  const prefix = (automatic ? "auto-" : "manual-") + time.slice(0, 8) + "-";
  if (automatic && (await list()).some((name) => name.startsWith(prefix)))
    return;
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=3000");
    if (automatic && !db.prepare("SELECT 1 FROM users LIMIT 1").get()) return;
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await publish(folder, async (path) => {
      await backup(db, path);
      inspect(path, "snapshot");
      return join(
        folder,
        prefix + time.slice(8) + "-" + (await checksum(path)) + ".db",
      );
    });
  } finally {
    db.close();
  }
  if (automatic) {
    // Only prune our own automatic files after a successful snapshot.
    const cutoff = stamp(now - 6 * day).slice(0, 8);
    for (const name of (await list())
      .filter((n) => n.startsWith("auto-"))
      .slice(7)) {
      if (pattern.exec(name)[2] < cutoff) await unlink(join(folder, name));
    }
  }
}

async function restore(input, output) {
  if (!input || !output) throw Error("请指定备份文件和新的数据库路径");
  const target = resolve(output);
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    try {
      await lstat(target + suffix);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    throw Error("目标数据库或日志已存在，请使用新路径");
  }
  await publish(dirname(target), async (path) => {
    await copyFile(input, path);
    await verify(path, basename(input), "restore");
    inspect(path);
    return target;
  });
}

try {
  const [action, input, output] = process.argv.slice(2);
  switch (action) {
    case "create":
      await create(false);
      break;
    case "auto":
      await create(true);
      break;
    case "list":
      for (const name of await list()) console.log(join(folder, name));
      break;
    case "verify":
      if (!input) throw Error("请指定备份文件");
      await verify(input);
      console.log("校验通过");
      break;
    case "restore":
      await restore(input, output);
      break;
    default:
      throw Error(
        "用法：node backup.mjs create | list | verify <备份> | restore <备份> <新库>",
      );
  }
} catch (error) {
  console.error("CourseCal 数据库操作失败", error.message);
  process.exitCode = 1;
}
