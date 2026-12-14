import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

// Run through smoke.sh with its temporary database and fresh authenticated sessions.
export async function acceptBookings({ account, admin, invite }) {
  const date = "2098-05-09";
  const piano = await account("Lin");
  const art = await account("Chen");
  const id = async (user) => (await user("state")).me.id;
  const lin = await id(piano),
    chen = await id(art);
  for (const target of [lin, chen]) await admin("approve", { target });
  const students = [];
  for (let i = 0; i < 8; i++) {
    const user = await account("learner" + i, await invite(piano));
    students.push(user);
  }
  const [a, b] = students;
  await a("join", { code: await invite(art) });
  const grant = async (teacher, user, amount) =>
    teacher("grant", {
      target: await id(user),
      label: "春季课时包",
      amount,
      receipt: crypto.randomUUID(),
    });
  for (const student of students) await grant(piano, student, 4);
  await grant(art, a, 1);
  async function publish(teacher, time, cost, seats = 1) {
    await teacher("publish", {
      date,
      time,
      cost,
      seats,
      minutes: 60,
      title: teacher === piano ? "钢琴" : "水彩",
    });
    const start = Date.parse(date + "T" + time + "+08:00");
    return (await teacher("state")).classes.find((c) => c.start === start).id;
  }
  async function checkLedger(user, teacher, amounts) {
    const rows = (await user("state")).ledger
      .filter((r) => r.teacher === teacher)
      .reverse();
    assert.deepEqual(
      rows.map((r) => r.amount),
      amounts,
    );
    let balance = 0;
    for (const row of rows) {
      balance += row.amount;
      assert.equal(row.balance, balance);
      assert(balance >= 0);
    }
  }
  const active = async (user) =>
    (await user("state")).bookings.filter((r) => r.active);
  // Reverse dispatch without changing which participant each result belongs to.
  function dispatch(items, send) {
    if (process.env.REVERSE_RACES !== "1") return items.map(send);
    return items.toReversed().map(send).reverse();
  }
  async function compete(calls, error, expected = 1) {
    const results = await Promise.all(calls);
    const wins = results.filter((r) => r.status === 200);
    assert.equal(wins.length, expected, JSON.stringify(results));
    for (const r of results) if (r.status === 400) assert.match(r.error, error);
    return results.findIndex((r) => r.status === 200);
  }
  const solo = await publish(piano, "09:00", 2);
  const painting = await publish(art, "09:30", 1);
  assert.deepEqual(
    (await b("state")).classes.map((c) => c.id),
    [solo],
  );
  await b("book", { cid: painting }, false);
  const winner = await compete(
    dispatch(students, (s) => s("book", { cid: solo }, "race")),
    /已满/,
  );
  const student = students[winner];
  const [reservation] = await active(piano);
  assert.equal(reservation.uid, await id(student));
  for (const s of students)
    await checkLedger(s, lin, s === student ? [4, -2] : [4]);
  await compete(
    dispatch([student, piano], (s) =>
      s("cancel", { rid: reservation.id }, "race"),
    ),
    /预约不存在/,
  );
  assert.equal((await active(piano)).length, 0);
  const initial = (s) => (s === student ? [4, -2, 2] : [4]);
  await checkLedger(student, lin, initial(student));
  console.log(
    "PASS eight students competing for one seat and simultaneous teacher/student cancellation",
  );

  const history = initial(a);
  const chosen = await compete(
    dispatch([solo, painting], (cid) => a("book", { cid }, "race")),
    /冲突/,
  );
  const [booked] = await active(a);
  assert.equal(booked.cid, [solo, painting][chosen]);
  await checkLedger(a, lin, chosen === 0 ? [...history, -2] : history);
  await checkLedger(a, chen, chosen === 1 ? [1, -1] : [1]);
  await a("cancel", { rid: booked.id });
  if (chosen === 0) history.push(-2, 2);
  const artHistory = chosen === 1 ? [1, -1, 1] : [1];
  const second = await publish(art, "11:00", 1);
  await compete(
    dispatch([painting, second], (cid) => a("book", { cid }, "race")),
    /余额不足/,
  );
  await checkLedger(a, chen, [...artHistory, -1]);
  await checkLedger(a, lin, history);
  assert.equal((await active(a)).length, 1);
  await a("cancel", { rid: (await active(a))[0].id });
  artHistory.push(-1, 1);
  console.log(
    "PASS overlapping teachers, isolated credits and two bookings spending the last credit",
  );

  const pricey = await publish(piano, "12:00", 5);
  const later = await publish(piano, "13:00", 3);
  await a("book", { cid: solo });
  const [{ id: rid }] = await active(a);
  const failed = await a("move", { rid, cid: pricey }, false);
  assert.match(failed.error, /余额不足/);
  assert.equal((await active(a))[0].id, rid);
  await checkLedger(a, lin, [...history, -2]);
  await compete(
    dispatch([a, b], (s) =>
      s(
        s === a ? "move" : "book",
        s === a ? { rid, cid: later } : { cid: later },
        "race",
      ),
    ),
    /已满/,
  );
  const moved = (await active(a))[0].cid === later;
  assert.equal((await active(a))[0].cid, moved ? later : solo);
  assert.equal((await active(b)).length, moved ? 0 : 1);
  history.push(-2);
  if (moved) history.push(2, -3);
  await checkLedger(a, lin, history);
  await piano("close", { cid: later });
  await piano("close", { cid: solo });
  history.push(moved ? 3 : 2);
  await checkLedger(a, lin, history);
  const bHistory = initial(b);
  if (!moved) bHistory.push(-3, 3);
  await checkLedger(b, lin, bHistory);
  console.log(
    "PASS failed reschedule rollback and rescheduling against a new booking",
  );

  const group = await publish(piano, "14:00", 2, 3);
  await piano("rules", {
    approval: 1,
    notice: 0,
    cutoff: 0,
    gap: 0,
    horizon: 0,
    late: "block",
  });
  const { revision } = (await piano("state")).policies[0];
  await compete(
    dispatch(students, (s) => s("book", { cid: group, revision }, "race")),
    /已满/,
    3,
  );
  const requests = await active(piano);
  assert.equal(requests.length, 3);
  assert(requests.every((r) => r.status === "pending"));
  await piano("confirm", { rid: requests[0].id });
  await piano("rest", { date }, false);
  await compete(
    [1, 2].map(() => piano("close", { cid: group }, "race")),
    /权限/,
  );
  assert.equal((await active(piano)).length, 0);
  for (const s of students) {
    const expected = s === a ? history : s === b ? bHistory : initial(s);
    const row = (await s("state")).bookings.find((r) => r.cid === group);
    if (row) {
      assert.equal(row.status, "closed");
      expected.push(-2, 2);
    }
    await checkLedger(s, lin, expected);
  }
  console.log(
    "PASS pending and confirmed group seats, duplicate closure and per-student refunds",
  );

  await a("book", { cid: second });
  const [{ id: lesson }] = await active(a);
  await art("attendance", { rid: lesson, mark: "leave" }, false);
  // Advance only this lesson in the disposable test database.
  const db = new DatabaseSync(process.env.COURSECAL_DB);
  try {
    const start = Date.now() - 60000;
    assert.equal(
      db
        .prepare("UPDATE classes SET start=?,end=? WHERE id=? AND teacher=?")
        .run(start, start + 3600000, second, chen).changes,
      1,
    );
  } finally {
    db.close();
  }
  await art("attendance", { rid: lesson, mark: "leave" });
  assert.equal((await active(a))[0].mark, "leave");
  await a("cancel", { rid: lesson }, false);
  await checkLedger(a, chen, [...artHistory, -1]);
  await checkLedger(a, lin, history);
  console.log(
    "PASS leave after class starts preserves the original debit and the other teacher's balance",
  );

  const teacherRows = [
    ...(await piano("state")).ledger,
    ...(await art("state")).ledger,
  ];
  const studentRows = (
    await Promise.all(students.map((s) => s("state")))
  ).flatMap((state) => state.ledger);
  const byId = (x, y) => x.id - y.id;
  assert.deepEqual(teacherRows.sort(byId), studentRows.sort(byId));
  console.log(
    "PASS teacher/student reconciliation of all",
    teacherRows.length,
    "ledger entries",
  );
}
