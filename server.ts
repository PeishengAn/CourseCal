import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { createServer } from "node:http";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";

const db = new DatabaseSync(process.env.COURSECAL_DB || "coursecal.db");
db.exec(`
PRAGMA busy_timeout=3000;
CREATE TABLE IF NOT EXISTS users(
 id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT, password TEXT,
 role TEXT DEFAULT 'student', bio TEXT DEFAULT '', blocked INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS policies(
 teacher TEXT PRIMARY KEY REFERENCES users, horizon INTEGER, notice INTEGER, cutoff INTEGER,
 late TEXT, gap INTEGER, approval INTEGER, revision TEXT);
CREATE TABLE IF NOT EXISTS terms(
 rid INTEGER PRIMARY KEY REFERENCES reservations, cutoff INTEGER, late TEXT, status TEXT);
CREATE INDEX IF NOT EXISTS term_status ON terms(status);
CREATE TABLE IF NOT EXISTS days_off(teacher TEXT REFERENCES users, midnight INTEGER, PRIMARY KEY(teacher,midnight));
CREATE TABLE IF NOT EXISTS invitations(code TEXT PRIMARY KEY, teacher TEXT REFERENCES users, expires INTEGER);
CREATE TABLE IF NOT EXISTS memberships(teacher TEXT REFERENCES users, student TEXT REFERENCES users, PRIMARY KEY(teacher,student));
CREATE TABLE IF NOT EXISTS student_files(
 teacher TEXT NOT NULL,student TEXT NOT NULL,note TEXT NOT NULL,threshold INTEGER NOT NULL,
 PRIMARY KEY(teacher,student), FOREIGN KEY(teacher,student) REFERENCES memberships(teacher,student));
CREATE TABLE IF NOT EXISTS attendance(
 rid INTEGER PRIMARY KEY REFERENCES reservations, mark TEXT NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS messages(
 id INTEGER PRIMARY KEY, recipient TEXT NOT NULL REFERENCES users,
 kind TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL,
 seen INTEGER NOT NULL DEFAULT 0, reminder INTEGER REFERENCES classes,
 UNIQUE(recipient,reminder));
CREATE INDEX IF NOT EXISTS inbox ON messages(recipient,id DESC);
CREATE TABLE IF NOT EXISTS low_alerts(
 teacher TEXT,student TEXT,PRIMARY KEY(teacher,student),
 FOREIGN KEY(teacher,student) REFERENCES memberships(teacher,student));
CREATE TABLE IF NOT EXISTS avatars(uid TEXT PRIMARY KEY REFERENCES users, image TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS muted(uid TEXT REFERENCES users,kind TEXT NOT NULL,PRIMARY KEY(uid,kind));
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, uid TEXT REFERENCES users, expires INTEGER);
CREATE TABLE IF NOT EXISTS classes(
 id INTEGER PRIMARY KEY, teacher TEXT REFERENCES users, title TEXT,
 start INTEGER, end INTEGER, seats INTEGER, cancelled INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS reservations(
 id INTEGER PRIMARY KEY, cid INTEGER REFERENCES classes, uid TEXT REFERENCES users, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS credits(
 id INTEGER PRIMARY KEY, teacher TEXT NOT NULL, student TEXT NOT NULL,
 amount INTEGER NOT NULL CHECK(amount<>0), reason TEXT NOT NULL, label TEXT NOT NULL,
 rid INTEGER REFERENCES reservations, created INTEGER NOT NULL, receipt TEXT,
 FOREIGN KEY(teacher,student) REFERENCES memberships(teacher,student),
 UNIQUE(teacher,receipt));
CREATE INDEX IF NOT EXISTS credit_account ON credits(teacher,student);
CREATE UNIQUE INDEX IF NOT EXISTS credit_line ON credits(rid,(amount>0)) WHERE rid IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS booked ON reservations(cid,uid) WHERE active=1;
`);
type Row = Record<string, any>;
const all = (sql: string, ...p: SQLInputValue[]) =>
  db.prepare(sql).all(...p) as Row[];
const one = (sql: string, ...p: SQLInputValue[]) => all(sql, ...p)[0];
const run = (sql: string, ...p: SQLInputValue[]) => db.prepare(sql).run(...p);
if (!one("SELECT 1 FROM pragma_table_info('classes') WHERE name='cost'"))
  db.exec(
    "ALTER TABLE classes ADD COLUMN cost INTEGER NOT NULL DEFAULT 0 CHECK(cost BETWEEN 0 AND 1000)",
  );

if (!one("SELECT 1 FROM pragma_table_info('classes') WHERE name='windowId'"))
  db.exec("ALTER TABLE classes ADD COLUMN windowId TEXT");

function balance(teacher: string, student: string) {
  return one(
    "SELECT coalesce(sum(amount),0) AS total FROM credits WHERE teacher=? AND student=?",
    teacher,
    student,
  ).total;
}
// Reverse only actual debits. All changes share the reservation transaction.
function refund(rid: number, reason: string, now: number) {
  run(
    `INSERT INTO credits(teacher,student,amount,reason,label,rid,created)
 SELECT teacher,student,-amount,?,label,rid,? FROM credits WHERE rid=? AND amount<0`,
    reason,
    now,
    rid,
  );
  if (reason !== "改期退回") {
    const row = one(
      "SELECT teacher,student FROM credits WHERE rid=? AND amount<0",
      rid,
    );
    if (row) checkCredits(row.teacher, row.student, now);
  }
}
const [, , command, id] = process.argv;
if (command === "admin" || command === "approve") {
  const r =
    command === "admin"
      ? run(
          "UPDATE users SET role='admin' WHERE email=? AND role IN ('student','pending')",
          id,
        )
      : run(
          "UPDATE users SET role='teacher' WHERE id=? AND role='pending'",
          id,
        );
  process.exit(r.changes ? 0 : 1);
}
if (command === "pending") {
  console.table(
    all("SELECT id,name,email,bio FROM users WHERE role='pending'"),
  );
  process.exit();
}
if (command === "demo") {
  if (one("SELECT id FROM users")) throw Error("请使用空数据库");
  const day =
    Math.floor((Date.now() + 28800000) / 86400000) * 86400000 - 28800000;
  for (const [i, [name, title, bio]] of [
    ["林晓", "水彩风景 · 光与影", "插画师，从身边的小风景开始练习用色。"],
    ["陈屿", "爵士钢琴入门", "从第一组和弦开始，练习即兴伴奏。"],
    ["苏晴", "旅行英语会话", "用真实旅行场景练习自然表达。"],
  ].entries()) {
    const key = randomUUID();
    run(
      "INSERT INTO users(id,name,role,bio) VALUES(?,?,'teacher',?)",
      key,
      name,
      bio,
    );
    const code = randomUUID();
    run(
      "INSERT INTO invitations VALUES(?,?,?)",
      code,
      key,
      Date.now() + 604800000,
    );
    console.log(name, "/#invite=" + code);
    for (let d = 1; d <= 6; d++) {
      const start = day + d * 86400000 + (10 + i * 4) * 3600000;
      run(
        "INSERT INTO classes(teacher,title,start,end,seats) VALUES(?,?,?,?,?)",
        key,
        title,
        start,
        start + 3600000,
        i === 1 ? 1 : 6,
      );
    }
  }
  process.exit();
}
class Invalid extends Error {}
function check(ok: unknown, message = "没有操作权限"): asserts ok {
  if (!ok) throw new Invalid(message);
}
const HOUR = 3600000;
function policy(teacher: string) {
  return (
    one("SELECT * FROM policies WHERE teacher=?", teacher) ?? {
      teacher,
      horizon: 0,
      notice: 0,
      cutoff: 0,
      late: "block",
      gap: 0,
      approval: 0,
      revision: "",
    }
  );
}
function notify(
  recipient: string,
  kind: string,
  title: string,
  body: string,
  now: number,
  reminder: number | null = null,
) {
  if (one("SELECT 1 FROM muted WHERE uid=? AND kind=?", recipient, kind))
    return;
  run(
    "INSERT INTO messages(recipient,kind,title,body,created,reminder) VALUES(?,?,?,?,?,?) ON CONFLICT(recipient,reminder) DO NOTHING",
    recipient,
    kind,
    title,
    body,
    now,
    reminder,
  );
}
const localTime = (t: number) =>
  new Date(t + 28800000).toISOString().slice(0, 16).replace("T", " ");
function bookingNotice(rid: number, title: string, now: number, extra = "") {
  const r = one(
    `SELECT c.title,c.start,c.teacher,r.uid,s.name AS student,t.name AS tutor
 FROM reservations r JOIN classes c ON c.id=r.cid JOIN users s ON s.id=r.uid JOIN users t ON t.id=c.teacher WHERE r.id=?`,
    rid,
  );
  const info = r.title + " · " + localTime(r.start) + extra;
  notify(r.teacher, "booking", title, r.student + " · " + info, now);
  notify(r.uid, "booking", title, r.tutor + " · " + info, now);
}
function checkCredits(teacher: string, student: string, now: number) {
  const account = one(
    `SELECT t.name AS tutor,s.name AS learner,coalesce(f.threshold,2) AS threshold
 FROM users t JOIN users s LEFT JOIN student_files f ON f.teacher=t.id AND f.student=s.id
 WHERE t.id=? AND s.id=? AND EXISTS(SELECT 1 FROM credits WHERE teacher=t.id AND student=s.id)`,
    teacher,
    student,
  );
  if (!account) return;
  const remaining = balance(teacher, student);
  if (remaining > account.threshold) {
    run(
      "DELETE FROM low_alerts WHERE teacher=? AND student=?",
      teacher,
      student,
    );
  } else if (
    run("INSERT OR IGNORE INTO low_alerts VALUES(?,?)", teacher, student)
      .changes
  ) {
    const detail = " · 剩余 " + remaining + " 课时";
    notify(student, "credit", "课时余额偏低", account.tutor + detail, now);
    notify(teacher, "credit", "课时余额偏低", account.learner + detail, now);
  }
}
function reminders(now: number) {
  const upcoming = all(
    `SELECT c.id,c.teacher,c.start,c.title,r.uid,u.name FROM classes c
 JOIN reservations r ON c.id=r.cid JOIN users u ON u.id=c.teacher LEFT JOIN terms t ON t.rid=r.id
 WHERE c.cancelled=0 AND r.active=1 AND coalesce(t.status,'confirmed')='confirmed'
 AND c.start>? AND c.start<=?`,
    now,
    now + HOUR,
  );
  for (const c of upcoming) {
    const info = c.title + " · " + localTime(c.start);
    notify(c.teacher, "lesson", "即将上课", info, now, c.id);
    notify(c.uid, "lesson", "即将上课", c.name + " · " + info, now, c.id);
  }
}
function clearReminder(rid: number) {
  const r = one(
    "SELECT cid,uid,teacher FROM reservations JOIN classes ON cid=classes.id WHERE reservations.id=?",
    rid,
  );
  run("DELETE FROM messages WHERE reminder=? AND recipient=?", r.cid, r.uid);
  if (
    !one(
      "SELECT 1 FROM reservations r LEFT JOIN terms t ON r.id=t.rid WHERE cid=? AND active=1 AND coalesce(status,'confirmed')='confirmed'",
      r.cid,
    )
  )
    run(
      "DELETE FROM messages WHERE reminder=? AND recipient=?",
      r.cid,
      r.teacher,
    );
}
function expire(now: number) {
  for (const r of all(
    "SELECT rid FROM terms JOIN reservations ON rid=reservations.id JOIN classes c ON c.id=cid WHERE status='pending' AND active=1 AND c.start<=?",
    now,
  )) {
    run("UPDATE terms SET status='expired' WHERE rid=?", r.rid);
    run("UPDATE reservations SET active=0 WHERE id=?", r.rid);
    refund(r.rid, "超时退回", now);
    bookingNotice(r.rid, "预约未确认，已过期", now);
  }
}
const DAY = 86400000;
function midnight(date: string) {
  const ts = Date.parse(date + "T00:00+08:00");
  check(
    Number.isFinite(ts) &&
      new Date(ts + 28800000).toISOString().slice(0, 10) === date,
    "请填写有效日期",
  );
  return ts;
}
const pausedSQL =
  "EXISTS(SELECT 1 FROM days_off d WHERE d.teacher=c.teacher AND d.midnight<c.end AND d.midnight+86400000>c.start)";
const digest = (password: string, salt: string) =>
  scryptSync(password, salt, 64);
setInterval(() => {
  try {
    db.exec("BEGIN IMMEDIATE");
    const now = Date.now();
    expire(now);
    reminders(now);
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    console.error(error);
  }
}, 60000).unref();
// Keep snapshot creation and integrity checks off the HTTP event loop.
function scheduleBackups() {
  if (
    process.env.COURSECAL_AUTO_BACKUP === "0" ||
    process.env.COURSECAL_DB === ":memory:"
  )
    return;
  const script = join(dirname(process.argv[1]), "backup.mjs");
  function tick() {
    execFile(process.execPath, [script, "auto"], (error, stdout, stderr) => {
      if (error) console.error("自动备份失败", stderr || error.message);
      else if (stdout) console.log("自动备份完成", stdout.trim());
      setTimeout(tick, 3600000).unref();
    });
  }
  tick();
}
createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  const path = req.url!.split("?")[0];
  if (path != "/api") {
    const file =
      path === "/app.js" || path === "/style.css"
        ? path.slice(1)
        : "index.html";
    res.setHeader(
      "Content-Type",
      (file === "app.js"
        ? "text/javascript"
        : file === "style.css"
          ? "text/css"
          : "text/html") + "; charset=utf-8",
    );
    return res.end(readFileSync(file));
  }
  res.setHeader("Content-Type", "application/json");
  let transaction = false;
  try {
    check(
      req.method === "POST" &&
        req.headers["content-type"] === "application/json" &&
        (!req.headers["sec-fetch-site"] ||
          req.headers["sec-fetch-site"] === "same-origin"),
    );
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) {
      body += chunk;
      check(body.length <= 49152, "请求过长");
    }
    const data = JSON.parse(body);
    const field = (k: string) =>
      typeof data?.[k] === "string" ? data[k].trim() : "";
    const action = field("action"),
      email = field("email").toLowerCase(),
      name = field("name"),
      password = data?.password;
    const token = req.headers.cookie?.match(/(?:^|; *)cc=([\w-]+)/)?.[1] || "";
    db.exec("BEGIN IMMEDIATE");
    transaction = true;
    const now = Date.now();
    expire(now);
    const me = one(
      "SELECT id,name,role,email,bio,(SELECT image FROM avatars WHERE uid=users.id) AS avatar FROM users JOIN sessions ON uid=id WHERE token=? AND expires>? AND blocked=0",
      token,
      now,
    );
    const role = me?.role,
      admin = role === "admin",
      teacher = role === "teacher";
    const cid = Number(data.cid) || 0,
      target = field("target");
    let output: Row = {};
    const code = field("code");
    const invite =
      code &&
      one(
        "SELECT teacher,name FROM invitations JOIN users ON teacher=id WHERE code=? AND expires>? AND blocked=0 AND role='teacher'",
        code,
        now,
      );
    function join(student: string) {
      check(invite, "邀请已失效，请向老师索取新链接");
      check(
        run(
          "INSERT OR IGNORE INTO memberships VALUES(?,?)",
          invite.teacher,
          student,
        ).changes,
        "你已经加入这位老师的课表",
      );
      run("DELETE FROM invitations WHERE code=?", code);
    }
    if (me && (action === "state" || action === "inbox")) reminders(now);
    if (action === "inbox") {
      check(me);
      output = data.countOnly
        ? {
            owner: me.id,
            unread: one(
              "SELECT count(*) AS n FROM messages WHERE recipient=? AND seen=0",
              me.id,
            ).n,
          }
        : {
            owner: me.id,
            messages: all(
              "SELECT id,kind,title,body,created,seen FROM messages WHERE recipient=? ORDER BY id DESC",
              me.id,
            ),
          };
    } else if (action === "read") {
      check(me);
      const id = Number(data.id);
      check(Number.isSafeInteger(id) && id > 0);
      if (data.all === true)
        run(
          "UPDATE messages SET seen=1 WHERE recipient=? AND id<=?",
          me.id,
          id,
        );
      else
        check(
          run(
            "UPDATE messages SET seen=1 WHERE recipient=? AND id=?",
            me.id,
            id,
          ).changes,
        );
    } else if (action === "state") {
      const uid = me?.id || "";
      if (me) {
        me.muted = all("SELECT kind FROM muted WHERE uid=?", uid).map(
          (r) => r.kind,
        );
        me.otherSessions = one(
          "SELECT count(*) AS n FROM sessions WHERE uid=? AND expires>? AND token<>?",
          uid,
          now,
          token,
        ).n;
      }
      const users = admin
        ? all("SELECT id,name,email,role,bio,blocked FROM users")
        : [];
      const students = teacher
        ? all(
            "SELECT id,name,email,(SELECT image FROM avatars WHERE uid=users.id) AS avatar,coalesce(note,'') AS note,coalesce(threshold,2) AS threshold FROM memberships LEFT JOIN student_files USING(teacher,student) JOIN users ON student=id WHERE teacher=?",
            uid,
          )
        : [];
      const invitations = teacher
        ? all(
            "SELECT code,expires FROM invitations WHERE teacher=? AND expires>?",
            uid,
            now,
          )
        : [];
      const teachers = all(
        "SELECT id,name,bio,(SELECT image FROM avatars WHERE uid=users.id) AS avatar,coalesce((SELECT threshold FROM student_files WHERE teacher=users.id AND student=?),2) AS threshold FROM users WHERE role='teacher' AND blocked=0 AND (id=? OR id IN (SELECT teacher FROM memberships WHERE student=?))",
        uid,
        uid,
        uid,
      );
      // Preserve personal booking history without granting access to other sessions.
      const classes = all(
        `SELECT c.*,u.name,u.blocked,${pausedSQL} AS paused,(SELECT count(*) FROM reservations WHERE cid=c.id AND active=1) AS taken
      FROM classes c JOIN users u ON u.id=c.teacher WHERE
      (c.cancelled=0 AND NOT ${pausedSQL} AND u.blocked=0 AND c.start>? AND c.teacher IN (SELECT teacher FROM memberships WHERE student=?))
      OR ? OR c.teacher=? OR EXISTS(SELECT 1 FROM reservations WHERE cid=c.id AND uid=?)
      ORDER BY start`,
        now,
        uid,
        Number(admin),
        uid,
        uid,
      );
      const bookings = me
        ? all(
            `SELECT r.*,u.name,u.email,t.status,t.cutoff,t.late,a.mark,a.updated FROM reservations r LEFT JOIN attendance a ON a.rid=r.id LEFT JOIN terms t ON t.rid=r.id JOIN users u ON r.uid=u.id JOIN classes c ON c.id=r.cid WHERE ? OR r.uid=? OR c.teacher=? ORDER BY r.id DESC`,
            Number(admin),
            me.id,
            me.id,
          )
        : [];
      const ledger = me
        ? all(
            `SELECT l.id,l.teacher,l.student,l.amount,l.reason,l.label,l.created,c.start,
 sum(l.amount) OVER(PARTITION BY l.teacher,l.student ORDER BY l.id) AS balance
 FROM credits l LEFT JOIN reservations r ON r.id=l.rid LEFT JOIN classes c ON c.id=r.cid
 WHERE l.teacher=? OR l.student=? ORDER BY l.id DESC`,
            uid,
            uid,
          )
        : [];
      output = {
        unread: me
          ? one(
              "SELECT count(*) AS n FROM messages WHERE recipient=? AND seen=0",
              uid,
            ).n
          : 0,
        policies: teachers.map((t) => policy(t.id)),
        ledger,
        daysOff: teacher
          ? all(
              "SELECT midnight FROM days_off WHERE teacher=? ORDER BY midnight",
              uid,
            ).map((r) => r.midnight)
          : [],
        invitations,
        students,
        inviter: invite ? invite.name : null,
        me: me || null,
        teachers,
        classes,
        bookings,
        users,
        now,
      };
    } else if (action === "login" || action === "register") {
      check(
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&
          email.length <= 254 &&
          typeof password === "string" &&
          password.length >= 8 &&
          password.length <= 128,
        "请填写有效邮箱和 8–128 位密码",
      );
      if (action === "register") {
        check(
          name &&
            name.length <= 32 &&
            !one("SELECT id FROM users WHERE email=?", email),
          "请检查姓名或使用其他邮箱",
        );
        const applying = field("role") === "teacher";
        const bio = field("bio");
        check(
          applying ? bio && bio.length <= 300 && !code : invite,
          applying ? "请填写教学简介" : "请使用老师提供的有效邀请链接注册",
        );
        const key = randomUUID();
        run(
          "INSERT INTO users(id,name,email,password,role,bio) VALUES(?,?,?,?,?,?)",
          key,
          name,
          email,
          digest(password, key).toString("hex"),
          applying ? "pending" : "student",
          applying ? bio : "",
        );
        if (!applying) join(key);
      }
      const user = one("SELECT * FROM users WHERE email=?", email);
      check(
        user &&
          !user.blocked &&
          timingSafeEqual(
            digest(password, user.id),
            Buffer.from(user.password, "hex"),
          ),
        "邮箱或密码有误，或账号已停用",
      );
      const sid = randomUUID();
      run("DELETE FROM sessions WHERE expires<=? OR token=?", now, token);
      run("INSERT INTO sessions VALUES(?,?,?)", sid, user.id, now + 604800000);
      res.setHeader(
        "Set-Cookie",
        "cc=" +
          sid +
          "; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800" +
          (req.headers["x-forwarded-proto"] === "https" ? "; Secure" : ""),
      );
    } else if (action === "logout") {
      run("DELETE FROM sessions WHERE token=?", token);
    } else {
      check(me, "请先登录");
      if (action === "identity") {
        check(name && name.length <= 32, "请输入 1–32 字昵称");
        const bio = teacher ? field("bio") : me.bio;
        check(
          !teacher || (bio && bio.length <= 300),
          "请填写 1–300 字教学简介",
        );
        run("UPDATE users SET name=?,bio=? WHERE id=?", name, bio, me.id);
        if (data.avatar === "") run("DELETE FROM avatars WHERE uid=?", me.id);
        else if (data.avatar !== undefined) {
          const image = field("avatar");
          check(
            image.length <= 32768 &&
              /^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(
                image,
              ) &&
              Buffer.from(image.split(",")[1], "base64")
                .subarray(-2)
                .toString("hex") === "ffd9",
            "头像格式无效，请重新选择",
          );
          run("INSERT OR REPLACE INTO avatars VALUES(?,?)", me.id, image);
        }
      } else if (action === "preferences") {
        const allowed = ["booking", "lesson", "credit"];
        check(
          Array.isArray(data.muted) &&
            data.muted.length <= 3 &&
            data.muted.every((k: string) => allowed.includes(k)),
          "通知类别无效",
        );
        run("DELETE FROM muted WHERE uid=?", me.id);
        for (const kind of allowed)
          if (data.muted.includes(kind))
            run("INSERT INTO muted VALUES(?,?)", me.id, kind);
      } else if (action === "revokeOthers") {
        run("DELETE FROM sessions WHERE uid=? AND token<>?", me.id, token);
      } else if (action === "changePassword") {
        const next = data.newPassword;
        check(
          typeof password === "string" &&
            password.length <= 128 &&
            timingSafeEqual(
              digest(password, me.id),
              Buffer.from(
                one("SELECT password FROM users WHERE id=?", me.id).password,
                "hex",
              ),
            ),
          "当前密码不正确",
        );
        check(
          typeof next === "string" &&
            next.length >= 8 &&
            next.length <= 128 &&
            next.trim().length >= 8 &&
            next !== password,
          "请使用不同于原密码的 8–128 位新密码",
        );
        check(next === data.repeatPassword, "两次输入的新密码不一致");
        run(
          "UPDATE users SET password=? WHERE id=?",
          digest(next, me.id).toString("hex"),
          me.id,
        );
        run("DELETE FROM sessions WHERE uid=?", me.id);
        res.setHeader(
          "Set-Cookie",
          "cc=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0",
        );
      } else if (action === "studentFile") {
        check(
          teacher &&
            one(
              "SELECT 1 FROM memberships WHERE teacher=? AND student=?",
              me.id,
              target,
            ),
        );
        const note = field("note"),
          threshold = Number(data.threshold);
        check(
          typeof data.note === "string" &&
            note.length <= 1000 &&
            Number.isInteger(threshold) &&
            threshold >= 0 &&
            threshold <= 1000,
          "备注最多 1000 字，提醒值为 0–1000 的整数",
        );
        run(
          "INSERT INTO student_files VALUES(?,?,?,?) ON CONFLICT(teacher,student) DO UPDATE SET note=excluded.note, threshold=excluded.threshold",
          me.id,
          target,
          note,
          threshold,
        );
        checkCredits(me.id, target, now);
      } else if (action === "attendance") {
        const rid = Number(data.rid),
          mark = field("mark");
        check(
          teacher &&
            one(
              `SELECT 1 FROM reservations r JOIN classes c ON c.id=r.cid JOIN memberships m ON m.teacher=c.teacher AND m.student=r.uid LEFT JOIN terms t ON t.rid=r.id WHERE r.id=? AND c.teacher=? AND c.start<=? AND r.active=1 AND c.cancelled=0 AND coalesce(t.status,'confirmed')='confirmed'`,
              rid,
              me.id,
              now,
            ),
          "只能为本人已开课的有效预约登记出勤",
        );
        check(
          ["present", "absent", "leave", "late"].includes(mark),
          "请选择出勤状态",
        );
        run(
          "INSERT INTO attendance VALUES(?,?,?) ON CONFLICT(rid) DO UPDATE SET mark=excluded.mark,updated=excluded.updated",
          rid,
          mark,
          now,
        );
      } else if (action === "rules") {
        check(teacher);
        const integer = (key: string, max: number) => {
          const v = data[key],
            n = Number(v);
          check(
            (typeof v === "number" || (typeof v === "string" && v.trim())) &&
              Number.isInteger(n) &&
              n >= 0 &&
              n <= max,
            "请检查各项规则的取值范围",
          );
          return n;
        };
        const horizon = integer("horizon", 365),
          notice = integer("notice", 8760),
          cutoff = integer("cutoff", 8760),
          gap = integer("gap", 240),
          approval = integer("approval", 1),
          late = field("late");
        check(["block", "charge"].includes(late), "请选择临时取消规则");
        check(
          !horizon || notice < horizon * 24,
          "最晚预约时间必须短于可提前预约的天数",
        );
        run(
          "INSERT OR REPLACE INTO policies(teacher,horizon,notice,cutoff,late,gap,approval,revision) VALUES(?,?,?,?,?,?,?,?)",
          me.id,
          horizon,
          notice,
          cutoff,
          late,
          gap,
          approval,
          randomUUID(),
        );
      } else if (action === "confirm" || action === "decline") {
        check(teacher);
        const rid = Number(data.rid);
        check(
          run(
            `UPDATE terms SET status=? WHERE rid=? AND status='pending' AND rid IN (SELECT r.id FROM reservations r JOIN classes c ON c.id=r.cid WHERE c.teacher=? AND c.start>? AND r.active=1)`,
            action === "confirm" ? "confirmed" : "declined",
            rid,
            me.id,
            now,
          ).changes,
          "申请已处理或不可操作",
        );
        if (action === "decline") {
          run("UPDATE reservations SET active=0 WHERE id=?", rid);
          refund(rid, "拒绝退回", now);
        }
        bookingNotice(
          rid,
          action === "confirm" ? "预约已确认" : "预约申请已拒绝",
          now,
        );
      } else if (action === "rest" || action === "resume") {
        check(teacher);
        const date = midnight(field("date"));
        check(date + DAY > now, "不能更改过去的休息日");
        if (action === "resume")
          run(
            "DELETE FROM days_off WHERE teacher=? AND midnight=?",
            me.id,
            date,
          );
        else {
          check(
            !one(
              "SELECT 1 FROM classes c JOIN reservations r ON c.id=r.cid WHERE c.teacher=? AND r.active=1 AND c.start<? AND c.end>?",
              me.id,
              date + DAY,
              Math.max(date, now),
            ),
            "当天已有预约，请先处理后再设置休息日",
          );
          run("INSERT OR IGNORE INTO days_off VALUES(?,?)", me.id, date);
        }
      } else if (action === "grant" || action === "adjust") {
        check(
          teacher &&
            one(
              "SELECT 1 FROM memberships JOIN users ON id=student WHERE teacher=? AND student=? AND blocked=0",
              me.id,
              target,
            ),
          "只能管理自己的在用学生课时",
        );
        const adjusting = action === "adjust";
        const amount = Number(data.amount),
          label = field("label"),
          receipt = field("receipt");
        check(
          Number.isInteger(amount) &&
            (adjusting ? amount !== 0 && amount >= -1000 : amount >= 1) &&
            amount <= 1000 &&
            label &&
            label.length <= 50 &&
            /^[a-f0-9-]{36}$/.test(receipt),
          adjusting
            ? "请填写调整原因和 1–1000 的增减数量"
            : "请填写课时包名称和 1–1000 的整数课时",
        );
        if (adjusting) {
          const current = balance(me.id, target);
          check(
            current === Number(data.expected),
            "余额已发生变化，请刷新后重新调整",
          );
          check(current + amount >= 0, "扣减数量不能超过当前余额");
        }
        check(
          run(
            "INSERT INTO credits(teacher,student,amount,reason,label,created,receipt) VALUES(?,?,?,?,?,?,?) ON CONFLICT(teacher,receipt) DO NOTHING",
            me.id,
            target,
            amount,
            adjusting ? "手动调整" : "发放",
            label,
            now,
            receipt,
          ).changes,
          "已入账，请刷新查看",
        );
        checkCredits(me.id, target, now);
      } else if (action === "invite") {
        check(teacher);
        run("DELETE FROM invitations WHERE expires<=?", now);
        run(
          "INSERT INTO invitations VALUES(?,?,?)",
          randomUUID(),
          me.id,
          now + 604800000,
        );
      } else if (action === "revoke") {
        check(
          teacher &&
            run(
              "DELETE FROM invitations WHERE teacher=? AND code=?",
              me.id,
              code,
            ).changes,
        );
      } else if (action === "join") {
        check(role === "student", "请使用学生账号加入");
        join(me.id);
      } else if (action === "apply" || action === "profile") {
        const bio = field("bio");
        check(action === "apply" ? role === "rejected" : teacher);
        check(bio && bio.length <= 300, "请填写 1–300 字教学简介");
        run(
          "UPDATE users SET bio=?,role=? WHERE id=?",
          bio,
          teacher ? "teacher" : "pending",
          me.id,
        );
      } else if (["approve", "reject", "toggle"].includes(action)) {
        check(admin);
        if (action === "toggle") {
          check(
            run(
              "UPDATE users SET blocked=1-blocked WHERE id=? AND role!='admin'",
              target,
            ).changes,
          );
          run("DELETE FROM sessions WHERE uid=?", target);
        } else
          check(
            run(
              "UPDATE users SET role=? WHERE id=? AND role='pending'",
              action === "approve" ? "teacher" : "rejected",
              target,
            ).changes,
          );
      } else if (["publish", "open", "preview"].includes(action)) {
        check(teacher);
        const flexible =
          action === "open" ||
          (action === "preview" && field("mode") !== "fixed");
        const instant = (time: string) => {
          const local = field("date") + "T" + time;
          const ts = Date.parse(local + "+08:00");
          check(
            Number.isFinite(ts) &&
              new Date(ts + 28800000).toISOString().slice(0, 16) === local,
            "请填写有效日期和时间",
          );
          return ts;
        };
        const start = instant(field("time")),
          minutes = Number(data.minutes),
          duration = minutes * 60000;
        const until = flexible ? instant(field("until")) : start + duration;
        const seats = flexible ? 1 : Number(data.seats),
          title = field("title"),
          cost = Number(data.cost ?? 0);
        check(
          start > now &&
            start < 253402185600000 &&
            Number.isInteger(minutes) &&
            minutes >= 10 &&
            minutes <= 480 &&
            Number.isInteger(seats) &&
            seats >= 1 &&
            seats <= 100 &&
            title &&
            title.length <= 60,
          "请检查课程名称、未来时间、时长和人数",
        );
        check(
          Number.isInteger(cost) && cost >= 0 && cost <= 1000,
          "每次消耗应为 0–1000 的整数",
        );
        check(
          until - start >= duration,
          "结束时间须在同一天，且至少能排一节课",
        );
        const first = midnight(field("date"));
        const repeat = !!field("through");
        const span = repeat ? (midnight(field("through")) - first) / DAY : 0;
        check(
          span >= 0 && span < 90,
          "结束日期须在起始日及之后，最多连续 90 天",
        );
        const weekdays = field("weekdays").split(",");
        if (repeat)
          check(
            weekdays.every((d) => /^[0-6]$/.test(d)),
            "请至少选择一个星期",
          );
        const gap = policy(me.id).gap * 60000;
        const busy = all(
          `SELECT start-? AS start,end+? AS end FROM classes WHERE cancelled=0 AND start<? AND end>? AND
        (teacher=? OR id IN (SELECT cid FROM reservations WHERE uid=? AND active=1))
        UNION ALL SELECT midnight,midnight+86400000 FROM days_off WHERE teacher=? AND midnight<? AND midnight+86400000>?`,
          gap,
          gap,
          until + span * DAY + gap,
          start - gap,
          me.id,
          me.id,
          me.id,
          until + span * DAY,
          start,
        );
        const slots: number[] = [];
        let skipped = 0;
        for (let i = 0; i <= span; i++) {
          const shift = i * DAY;
          if (
            repeat &&
            !weekdays.includes(
              String(new Date(first + shift + 28800000).getUTCDay()),
            )
          )
            continue;
          for (
            let t = start + shift;
            t + duration <= until + shift;
            t += duration + gap
          ) {
            if (busy.some((b) => t < b.end && t + duration > b.start))
              skipped++;
            else slots.push(t);
          }
        }
        check(slots.length, "没有可排时间，请检查所选星期、休息日和已有课程");
        check(slots.length <= 300, "每批最多 300 节，请缩短日期范围");
        output = {
          slots,
          skipped,
          unused: ((until - start + gap) % (duration + gap)) / 60000,
        };
        if (action !== "preview") {
          if (flexible || repeat)
            check(
              JSON.stringify(data.slots) === JSON.stringify(slots),
              "课表已变动，请重新预览后再发布",
            );
          const windowId = flexible ? randomUUID() : null;
          for (const t of slots)
            run(
              "INSERT INTO classes(teacher,title,start,end,seats,cost,windowId) VALUES(?,?,?,?,?,?,?)",
              me.id,
              title,
              t,
              t + duration,
              seats,
              cost,
              windowId,
            );
        }
      } else if (action === "close") {
        check(
          run(
            "UPDATE classes SET cancelled=1 WHERE id=? AND teacher=? AND start>? AND cancelled=0",
            cid,
            me.id,
            now,
          ).changes,
        );
        for (const r of all(
          "SELECT id FROM reservations WHERE cid=? AND active=1",
          cid,
        )) {
          refund(r.id, "停课退回", now);
          bookingNotice(r.id, "课程已停课", now);
        }
        run("DELETE FROM messages WHERE reminder=?", cid);
        run(
          "UPDATE terms SET status='closed' WHERE rid IN (SELECT id FROM reservations WHERE cid=? AND active=1)",
          cid,
        );
        run("UPDATE reservations SET active=0 WHERE cid=?", cid);
      } else if (action === "cancel") {
        const rid = Number(data.rid);
        const r = one(
          "SELECT c.start,c.cost,r.uid,t.* FROM reservations r JOIN classes c ON c.id=r.cid LEFT JOIN terms t ON t.rid=r.id WHERE r.id=? AND r.active=1 AND c.start>? AND (r.uid=? OR c.teacher=?)",
          rid,
          now,
          me.id,
          me.id,
        );
        check(r, "预约不存在或已开课");
        const late =
          r.uid === me.id &&
          r.status === "confirmed" &&
          r.start - now < r.cutoff * HOUR;
        check(!late || r.late === "charge", "已过取消期限，请联系老师");
        check(
          !late || !r.cost || data.acceptCharge === true,
          "临时取消不退课时，请重新确认",
        );
        run("UPDATE reservations SET active=0 WHERE id=?", rid);
        run(
          "UPDATE terms SET status=? WHERE rid=?",
          late && r.cost ? "charged" : "cancelled",
          rid,
        );
        if (!late) refund(rid, "取消退回", now);
        clearReminder(rid);
        bookingNotice(
          rid,
          r.status === "pending"
            ? "预约申请已撤回"
            : teacher
              ? "老师已取消预约"
              : "学生已取消预约",
          now,
          late && r.cost ? " · 未退课时" : "",
        );
      } else if (action === "book" || action === "move") {
        check(role === "student");
        const c = one(
          `SELECT c.* FROM classes c JOIN users u ON c.teacher=u.id WHERE NOT ${pausedSQL} AND c.id=? AND c.teacher IN (SELECT teacher FROM memberships WHERE student=?) AND start>? AND cancelled=0 AND blocked=0`,
          cid,
          me.id,
          now,
        );
        check(c, "该课程已无法预约");
        const rules = policy(c.teacher);
        check(
          field("revision") === rules.revision,
          "老师已修改规则，请刷新课表后重新确认",
        );
        check(
          !rules.horizon || c.start - now <= rules.horizon * DAY,
          "尚未到预约开放时间",
        );
        check(c.start - now >= rules.notice * HOUR, "已过预约截止时间");
        if (action === "move") {
          const previous = one(
            "SELECT c.start,t.cutoff FROM reservations r JOIN classes c ON c.id=r.cid LEFT JOIN terms t ON r.id=t.rid WHERE r.id=? AND r.uid=? AND r.active=1",
            Number(data.rid),
            me.id,
          );
          check(
            previous && previous.start - now >= (previous.cutoff || 0) * HOUR,
            "已过改期截止时间或预约失效",
          );
          run("UPDATE terms SET status='moved' WHERE rid=?", Number(data.rid));
          check(
            run(
              `UPDATE reservations SET active=0 WHERE id=? AND uid=? AND active=1 AND cid IN
 (SELECT id FROM classes WHERE id!=? AND teacher=? AND title=? AND (seats=1)=? AND start>?)`,
              Number(data.rid),
              me.id,
              cid,
              c.teacher,
              c.title,
              Number(c.seats === 1),
              now,
            ).changes,
            "无法改到该课次",
          );
          refund(Number(data.rid), "改期退回", now);
        }
        check(
          one(
            "SELECT count(*) AS n FROM reservations WHERE cid=? AND active=1",
            cid,
          ).n < c.seats,
          "本节课已满",
        );
        check(
          !one(
            "SELECT r.id FROM reservations r JOIN classes c ON cid=c.id WHERE uid=? AND active=1 AND start<? AND end>?",
            me.id,
            c.end,
            c.start,
          ),
          "已预约或与其他课程冲突",
        );
        check(
          !c.cost || balance(c.teacher, me.id) >= c.cost,
          "这位老师的课时余额不足，请联系老师",
        );
        const booking = run(
          "INSERT INTO reservations(cid,uid) VALUES(?,?)",
          cid,
          me.id,
        );
        run(
          "INSERT INTO terms(rid,cutoff,late,status) VALUES(?,?,?,?)",
          booking.lastInsertRowid,
          rules.cutoff,
          rules.late,
          rules.approval ? "pending" : "confirmed",
        );
        output = { pending: !!rules.approval };
        const moving = action === "move";
        const old = moving
          ? one(
              "SELECT c.start FROM reservations r JOIN classes c ON c.id=r.cid WHERE r.id=?",
              Number(data.rid),
            )
          : null;
        if (moving) clearReminder(Number(data.rid));
        bookingNotice(
          Number(booking.lastInsertRowid),
          moving
            ? rules.approval
              ? "改期申请待确认"
              : "预约已改期"
            : rules.approval
              ? "预约申请待确认"
              : "预约成功",
          now,
          old ? " · 原时间 " + localTime(old.start) : "",
        );
        if (c.cost)
          run(
            "INSERT INTO credits(teacher,student,amount,reason,label,rid,created) VALUES(?,?,?,?,?,?,?)",
            c.teacher,
            me.id,
            -c.cost,
            action === "move" ? "改期扣课" : "预约扣课",
            c.title,
            booking.lastInsertRowid,
            now,
          );
        checkCredits(c.teacher, me.id, now);
      } else throw new Invalid("未知操作");
    }
    db.exec("COMMIT");
    transaction = false;
    res.end(JSON.stringify(output));
  } catch (e) {
    if (transaction) db.exec("ROLLBACK");
    if (!(e instanceof Invalid)) console.error(e);
    res.statusCode = e instanceof Invalid ? 400 : 500;
    res.end(
      JSON.stringify({
        error: e instanceof Invalid ? e.message : "请求失败，请重试",
      }),
    );
  }
}).listen(Number(process.env.PORT || 3000), "127.0.0.1", scheduleBackups);
