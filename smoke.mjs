import { acceptBookings } from "./acceptance.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
async function account(name, code) {
  let cookie = "";
  async function call(action, data = {}, ok = true) {
    const r = await fetch("http://127.0.0.1:3109/api", {
      method: "POST",
      headers: { cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...data }),
    });
    if (r.headers.has("set-cookie"))
      cookie = r.headers.get("set-cookie").split(";")[0];
    const body = await r.json();
    if (ok === "race") {
      assert([200, 400].includes(r.status), action + ": " + body.error);
      return { status: r.status, ...body };
    }
    assert.equal(r.status, ok ? 200 : 400, action + ": " + body.error);
    return body;
  }
  const credentials = {
    name,
    ...(code ? { code } : { role: "teacher", bio: name }),
    email: name + "@example.org",
    password: "password1",
  };
  assert.equal((await call("state")).classes.length, 0);
  await call("register", { ...credentials, role: "student", code: "" }, false);
  await call("register", credentials);
  await call("logout");
  assert.equal((await call("state")).me, null);
  await call("login", credentials);
  return call;
}
async function invite(t) {
  await t("invite");
  return (await t("state")).invitations.at(-1).code;
}
const admin = await account("admin"),
  teacher = await account("teacher");
execFileSync("node", ["server.ts", "admin", "admin@example.org"]);
const target = (await teacher("state")).me.id;
await teacher("invite", {}, false);
await teacher("publish", {}, false);
await admin("approve", { target });
const first = await invite(teacher);
const a = await account("alice", first),
  b = await account("bob", await invite(teacher));
await a("approve", { target }, false);
await a("invite", {}, false);
await b("join", { code: first }, false);
assert.equal((await a("state")).teachers.length, 1);
assert.equal((await teacher("state")).students.length, 2);
const lesson = { date: "2099-01-01", minutes: 60, title: "piano", seats: 1 };
for (const time of ["10:00", "11:00"])
  await teacher("publish", { ...lesson, time });
await teacher("publish", { ...lesson, time: "10:30" }, false);
await teacher("publish", { ...lesson, time: "13:00", seats: 2 });
const other = await account("other");

await admin("approve", { target: (await other("state")).me.id });
await other("publish", { ...lesson, time: "10:15" });
assert.equal((await a("state")).classes.length, 3);
assert.equal((await other("state")).classes.length, 1);
await a("book", { cid: 4 }, false);
const revoked = await invite(other);
await other("revoke", { code: revoked });
await a("join", { code: revoked }, false);
await a("join", { code: await invite(other) });
assert.equal((await a("state")).teachers.length, 2);
assert.equal((await a("state")).classes.length, 4);
assert.equal((await b("state")).classes.length, 3);
await a("book", { cid: 1 });
await a("book", { cid: 4 }, false);
await b("book", { cid: 2 });
await a("move", { rid: 1, cid: 2 }, false);
assert.equal((await a("state")).bookings[0].active, 1);
await b("cancel", { rid: 1 }, false);
await other("close", { cid: 1 }, false);
await b("cancel", { rid: 2 });
await a("move", { rid: 1, cid: 2 });
await a("book", { cid: 3 });
await a("book", { cid: 3 }, false);
const c = await account("carol", await invite(teacher));
for (const cid of [1, 3]) {
  const result = await Promise.allSettled([
    b("book", { cid }),
    c("book", { cid }),
  ]);
  assert.equal(result.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(result.find((x) => x.status === "rejected").reason.actual, 400);
}
assert.equal((await a("state")).users.length, 0);
assert.equal((await other("state")).bookings.length, 0);
assert.equal((await admin("state")).bookings.length, 6);
await teacher("close", { cid: 3 });
assert(!(await a("state")).bookings.some((x) => x.active && x.cid === 3));
const alice = (await a("state")).me.id;
const grant = {
  target: alice,
  label: "钢琴课时包",
  amount: "5",
  receipt: crypto.randomUUID(),
};
await a("grant", grant, false);
await other("grant", { ...grant, target: (await b("state")).me.id }, false);
await teacher("grant", { ...grant, amount: "-2" }, false);
await teacher("grant", grant);
await teacher("grant", grant, false);
const ledger = async (user) => (await user("state")).ledger;
assert.equal((await ledger(a))[0].balance, 5);
assert.equal((await ledger(b)).length, 0);
assert.equal((await ledger(other)).length, 0);
await other("publish", { ...lesson, time: "14:00", cost: 1 });
await a("book", { cid: 5 }, false);
for (const [time, cost] of [
  ["14:00", 3],
  ["15:00", 5],
  ["16:00", 6],
]) {
  await teacher("publish", { ...lesson, time, cost, seats: 3 });
}
await a("book", { cid: 6 });
assert.equal((await ledger(a))[0].balance, 2);
const rid = (await a("state")).bookings[0].id;
await a("move", { rid, cid: 8 }, false);
assert.equal((await ledger(a)).length, 2);
assert.equal((await a("state")).bookings[0].active, 1);
await a("move", { rid, cid: 7 });
assert.deepEqual(
  (await ledger(a)).map((l) => l.amount),
  [-5, 3, -3, 5],
);
assert.equal((await ledger(a))[0].balance, 0);
const moved = (await a("state")).bookings[0].id;
await a("cancel", { rid: moved });
await a("cancel", { rid: moved }, false);
assert.equal((await ledger(a))[0].balance, 5);
await teacher("grant", {
  ...grant,
  target: (await b("state")).me.id,
  receipt: crypto.randomUUID(),
});
await b("book", { cid: 6 });
await a("book", { cid: 6 });
await teacher("close", { cid: 6 });
await teacher("close", { cid: 6 }, false);
for (const user of [a, b]) assert.equal((await ledger(user))[0].balance, 5);
assert.equal((await ledger(c)).length, 0);
console.log(
  "PASS credit isolation, duplicate grants, move rollback, cancellation and group refunds",
);
const windowData = {
  ...lesson,
  date: "2099-01-02",
  time: "09:00",
  until: "12:20",
  cost: 2,
};
await a("preview", windowData, false);
await teacher("preview", { ...windowData, until: "09:30" }, false);
await teacher("preview", { ...windowData, date: "2099-02-30" }, false);
const before = await teacher("preview", windowData);
assert.equal(before.slots.length, 3);
assert.equal(before.unused, 20);
await teacher("publish", { ...windowData, time: "10:00", seats: 4 });
await teacher("open", { ...windowData, slots: before.slots }, false);
const plan = await teacher("preview", windowData);
assert.equal(plan.skipped, 1);
assert.deepEqual(plan.slots, [before.slots[0], before.slots[2]]);
await teacher("open", { ...windowData, slots: plan.slots, seats: 5 });
await teacher("open", { ...windowData, slots: plan.slots }, false);
const periods = (await a("state")).classes.filter((c) => c.windowId);
assert.equal(periods.length, 2);
assert(periods.every((c) => c.seats === 1));
await a("book", { cid: periods[0].id });
await b("book", { cid: periods[0].id }, false);
assert.equal((await ledger(a))[0].balance, 3);
await a("cancel", { rid: (await a("state")).bookings[0].id });
assert.equal((await ledger(a))[0].balance, 5);
await b("book", { cid: periods[0].id });
console.log(
  "PASS availability, partial conflicts, stale preview, slot reuse and credits",
);
await teacher("rest", { date: windowData.date }, false);
await a("rest", { date: "2099-01-31" }, false);
const daily = {
  ...lesson,
  mode: "fixed",
  time: "12:00",
  date: "2099-01-30",
  through: "2099-02-02",
  weekdays: "1,2,3,4,5,6,0",
};
const fixed = await teacher("preview", daily);
assert.equal(fixed.slots.length, 4);
const holiday = { date: "2099-01-31" };
await teacher("rest", holiday);
await teacher("publish", { ...daily, slots: fixed.slots }, false);
const updated = await teacher("preview", daily);
assert.equal(updated.skipped, 1);
await teacher("publish", { ...daily, slots: updated.slots });
const batch = { ...daily, mode: "open", time: "09:00", until: "11:00" };
const times = await teacher("preview", batch);
assert.equal(times.slots.length, 6);
await teacher("open", { ...batch, slots: times.slots });
const closed = { date: "2099-02-01" };
const paused = (await a("state")).classes.find(
  (c) => c.start === times.slots[2],
);
await teacher("rest", closed);
assert(!(await a("state")).classes.some((c) => c.id === paused.id));
await a("book", { cid: paused.id }, false);
await teacher("resume", closed);
await a("book", { cid: paused.id });
await teacher("rest", closed, false);
const weekly = await teacher("preview", {
  ...daily,
  date: "2099-03-01",
  through: "2099-03-14",
  weekdays: "1,3",
});
assert.equal(weekly.slots.length, 4);
assert(
  weekly.slots.every((t) =>
    [1, 3].includes(new Date(t + 28800000).getUTCDay()),
  ),
);
await teacher("preview", { ...daily, through: "2099-07-01" }, false);
console.log(
  "PASS cross-month recurrence, weekday filters, bulk availability, days off and booking protection",
);
const rules = {
  horizon: 1,
  notice: 1,
  cutoff: 72,
  late: "charge",
  gap: 15,
  approval: 1,
};
await a("rules", rules, false);
await teacher("rules", { ...rules, notice: 24 }, false);
async function setRules(changes = {}) {
  await teacher("rules", { ...rules, ...changes });
  return (await a("state")).policies.find((p) => p.teacher === target).revision;
}
const start = new Date(Date.now() + 56 * 3600000).toISOString();
const near = {
  ...lesson,
  date: start.slice(0, 10),
  time: start.slice(11, 16),
  cost: 1,
  title: "规则测试",
};
let revision = await setRules();
await teacher("publish", near);
const nearId = (await a("state")).classes.find(
  (c) => c.title === near.title,
).id;
await a("book", { cid: nearId, revision }, false);
revision = await setRules({ horizon: 5, notice: 60 });
await a("book", { cid: nearId, revision }, false);
const gapPlan = await teacher("preview", { ...windowData, date: "2099-06-01" });
assert.equal(gapPlan.slots[1] - gapPlan.slots[0], 75 * 60000);
const previousBalance = (await ledger(a))[0].balance;
revision = await setRules({ horizon: 5 });
async function requestSeat() {
  const response = await a("book", { cid: nearId, revision });
  assert(response.pending);
  return (await a("state")).bookings[0].id;
}
const shifted = (minutes) => {
  const stamp = new Date(Date.parse(start) + minutes * 60000).toISOString();
  return { ...near, date: stamp.slice(0, 10), time: stamp.slice(11, 16) };
};
await teacher("publish", shifted(74), false);
await teacher("publish", shifted(75));
const alternate = (await a("state")).classes.find(
  (c) => c.title === near.title && c.id !== nearId,
);
let requestId = await requestSeat();
await b("book", { cid: nearId, revision }, false);
await other("confirm", { rid: requestId }, false);
await teacher("decline", { rid: requestId });
await teacher("decline", { rid: requestId }, false);
assert.equal((await ledger(a))[0].balance, previousBalance);
await a("cancel", { rid: await requestSeat() });
assert.equal((await ledger(a))[0].balance, previousBalance);
requestId = await requestSeat();
await teacher("confirm", { rid: requestId });
revision = await setRules({ horizon: 5, cutoff: 0 });
await a("move", { rid: requestId, cid: alternate.id, revision }, false);
assert((await a("state")).bookings.find((r) => r.id === requestId).active);
await a("cancel", { rid: requestId }, false);
await a("cancel", { rid: requestId, acceptCharge: true });
assert.equal((await ledger(a))[0].balance, previousBalance - 1);
revision = await setRules({ horizon: 5, late: "block" });
requestId = await requestSeat();
await teacher("confirm", { rid: requestId });
await a("cancel", { rid: requestId, acceptCharge: true }, false);
await teacher("cancel", { rid: requestId });
assert.equal((await ledger(a))[0].balance, previousBalance - 1);
requestId = await requestSeat();
execFileSync("node", [
  "-e",
  `new (require("node:sqlite").DatabaseSync)(process.env.COURSECAL_DB).prepare("UPDATE classes SET start=0,end=1000 WHERE id=?").run(${nearId})`,
]);
assert.equal((await a("state")).bookings[0].status, "expired");
assert.equal((await ledger(a))[0].balance, previousBalance - 1);
console.log(
  "PASS booking windows, breaks, pending seats, decisions, snapshot policies, late fees, expiration",
);
const file = { target: alice, note: "仅钢琴老师可见", threshold: 3 };
await teacher("studentFile", file);
assert.equal(
  (await teacher("state")).students.find((u) => u.id === alice).note,
  file.note,
);
for (const user of [other, a, b, admin])
  assert(!JSON.stringify(await user("state")).includes(file.note));
assert.equal(
  (await a("state")).teachers.find((t) => t.id === target).threshold,
  3,
);
await a("studentFile", file, false);
await other(
  "studentFile",
  { ...file, target: (await b("state")).me.id },
  false,
);
const current = (await ledger(a))[0].balance;
const change = {
  target: alice,
  label: "更正",
  amount: 2,
  receipt: crypto.randomUUID(),
  expected: current,
};
await teacher("adjust", change);
await teacher("adjust", { ...change, expected: current + 2 }, false);
await teacher("adjust", { ...change, receipt: crypto.randomUUID() }, false);
await teacher(
  "adjust",
  {
    ...change,
    expected: current + 2,
    amount: -current - 3,
    receipt: crypto.randomUUID(),
  },
  false,
);
await teacher("adjust", {
  ...change,
  expected: current + 2,
  amount: -1,
  receipt: crypto.randomUUID(),
});
assert.equal((await ledger(a))[0].balance, current + 1);
const booking = (await a("state")).bookings.find((r) => r.active);
const record = { rid: booking.id, mark: "present" };
await teacher("attendance", record, false);
execFileSync("node", [
  "-e",
  `new (require("node:sqlite").DatabaseSync)(process.env.COURSECAL_DB).prepare("UPDATE classes SET start=0,end=1000 WHERE id=?").run(${booking.cid})`,
]);
await other("attendance", record, false);
await a("attendance", record, false);
await teacher("attendance", { ...record, mark: "invalid" }, false);
await teacher("attendance", record);
await teacher("attendance", { ...record, mark: "late" });
assert.equal(
  (await a("state")).bookings.find((b) => b.id === record.rid).mark,
  "late",
);
assert.equal((await ledger(a))[0].balance, current + 1);
console.log(
  "PASS student privacy, thresholds, credit adjustments and attendance",
);
const inbox = async (user) => (await user("inbox")).messages;
const lowCount = async () =>
  (await inbox(a)).filter((m) => m.kind === "credit").length;
await teacher("studentFile", { ...file, threshold: 0 });
const count = await lowCount();
await teacher("studentFile", { ...file, threshold: 100 });
await teacher("studentFile", { ...file, threshold: 100 });
assert.equal(await lowCount(), count + 1);
const notices = await inbox(a);
for (const title of [
  "预约成功",
  "预约已改期",
  "预约申请待确认",
  "预约已确认",
  "预约申请已拒绝",
  "预约未确认，已过期",
  "课程已停课",
  "课时余额偏低",
])
  assert(
    notices.some((m) => m.title === title),
    title,
  );
assert(!JSON.stringify(notices).includes(file.note));
await b("read", { id: notices[0].id }, false);
await a("read", { id: notices[0].id });
assert.equal((await inbox(a))[0].seen, 1);
assert.equal((await inbox(admin)).length, 0);
revision = await setRules({ horizon: 5, notice: 0, approval: 0, cutoff: 0 });
const upcoming = shifted(-48 * 60 + 30);
await teacher("publish", { ...upcoming, title: "小班提醒", seats: 3, cost: 0 });
const session = (await a("state")).classes.find((c) => c.title === "小班提醒");
await a("book", { cid: session.id, revision });
await b("book", { cid: session.id, revision });
await a("read", { id: notices[0].id, all: true });
const remindersOf = async (user) =>
  (await inbox(user)).filter((m) => m.kind === "lesson");
for (const user of [a, b, teacher]) {
  assert.equal((await remindersOf(user)).length, 1);
  assert.equal((await remindersOf(user)).length, 1);
}
assert.equal((await remindersOf(other)).length, 0);
assert.equal((await a("inbox", { countOnly: true })).unread, 2);
assert.equal((await inbox(a)).filter((m) => !m.seen).length, 2);
await a("cancel", { rid: (await a("state")).bookings[0].id });
assert.equal((await remindersOf(a)).length, 0);
assert.equal((await remindersOf(b)).length, 1);
assert.equal((await remindersOf(teacher)).length, 1);
await teacher("close", { cid: session.id });
assert.equal((await remindersOf(b)).length, 0);
assert.equal((await remindersOf(teacher)).length, 0);
console.log(
  "PASS inbox ownership, read watermark, event types, class reminder deduplication and cancellation",
);
const personal = { name: "新昵称", target: alice };
await b("identity", { ...personal, avatar: "data:image/svg+xml,bad" }, false);
await b("identity", personal);
assert.equal((await b("state")).me.name, personal.name);
assert.notEqual((await a("state")).me.name, personal.name);
await teacher("identity", { name: "新老师", bio: "钢琴课" });
assert((await b("state")).teachers.some((t) => t.bio === "钢琴课"));
await b("preferences", { muted: ["unknown"] }, false);
await b("preferences", { muted: ["booking", "lesson", "credit"] });
assert.equal((await b("state")).me.muted.length, 3);
assert.deepEqual((await teacher("state")).me.muted, []);
const beforeStudent = (await inbox(b)).length;
const beforeTeacher = (await inbox(teacher)).length;
await b("book", { cid: alternate.id, revision });
assert.equal((await inbox(b)).length, beforeStudent);
assert.deepEqual(
  (await inbox(teacher))
    .slice(0, -beforeTeacher)
    .map((m) => m.kind)
    .sort(),
  ["booking", "credit"],
);
await b("preferences", { muted: [] });
await b("cancel", { rid: (await b("state")).bookings[0].id });
assert.equal((await inbox(b)).length, beforeStudent + 1);
const credentials = { email: "bob@example.org", password: "password1" };
async function extraSession() {
  const res = await fetch("http://127.0.0.1:3109/api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "login", ...credentials }),
  });
  assert.equal(res.status, 200);
  const cookie = res.headers.get("set-cookie").split(";")[0];
  return async () =>
    (
      await (
        await fetch("http://127.0.0.1:3109/api", {
          method: "POST",
          headers: { "Content-Type": "application/json", cookie },
          body: JSON.stringify({ action: "state" }),
        })
      ).json()
    ).me;
}
const second = await extraSession();
assert.equal((await b("state")).me.otherSessions, 1);
await b("revokeOthers");
assert.equal(await second(), null);
assert.equal((await b("state")).me.otherSessions, 0);
const third = await extraSession();
const update = {
  password: "password1",
  newPassword: "sample-updated-456",
  repeatPassword: "sample-updated-456",
};
await b("changePassword", { ...update, password: "wrong" }, false);
await b("changePassword", { ...update, repeatPassword: "different" }, false);
assert(await third());
await b("changePassword", update);
assert.equal(await third(), null);
assert.equal((await b("state")).me, null);
await b("login", credentials, false);
await b("login", { ...credentials, password: update.newPassword });
console.log(
  "PASS personal profiles, scoped preferences, password rotation and session revocation",
);
await admin("toggle", { target });
assert.equal((await teacher("state")).me, null);
console.log(
  "PASS private schedules, invitations, accounts, approval, roles, conflicts, atomic moves, capacity, closure, suspension",
);

await acceptBookings({ account, admin, invite });
