const $ = (s) => document.querySelector(s);
const modal = $("dialog"),
  main = $("main");
const esc = (v) =>
  String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const day = (t) => new Date(t + 28800000).toISOString().slice(0, 10);
const clock = (t) => new Date(t + 28800000).toISOString().slice(11, 16);
const date = (t) =>
  day(t).slice(5).replace("-", "/") +
  " 周" +
  "日一二三四五六"[new Date(t + 28800000).getUTCDay()];
const when = (c) =>
  day(c.start) +
  " " +
  clock(c.start) +
  " – " +
  (day(c.start) != day(c.end) ? day(c.end) + " " : "") +
  clock(c.end);
const roles = {
  teacher: "教师",
  student: "学生",
  pending: "待审核",
  rejected: "未通过",
  admin: "管理员",
};
let state,
  me,
  timer,
  chosen = "",
  kind = "",
  view = "week",
  anchor = "";
let code = new URLSearchParams(location.hash.slice(1)).get("invite") || "";
const profile = location.pathname.match(/^\/t\/([a-f0-9-]+)$/)?.[1];
const btn = (label, act, id = "", cls = "") =>
  `<button type="button" class="${cls}" data-act="${act}" data-id="${id}">${label}</button>`;
const link = (url, label) => `<a href="${url}">${label}</a>`;
const empty = (text) => `<section class="empty">${text}</section>`;
function note(msg) {
  const box = $("[role=status]");
  box.textContent = msg;
  clearTimeout(timer);
  timer = setTimeout(() => (box.textContent = ""), 4000);
}
async function api(action, data = {}) {
  const r = await fetch("/api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...data, action }),
  });
  const json = await r.json();
  if (!r.ok) throw Error(json.error);
  return json;
}
const hero = `<svg viewBox="0 0 320 180" aria-hidden="true">
<path d="M14 133 Q75 36 160 102 T309 51" fill="none" stroke="#7893ec" stroke-dasharray="6 6" stroke-width="2"/>
<g transform="rotate(-10 156 90)" stroke="#182956" stroke-width="3">
<rect x="78" y="38" rx="15" width="159" height="120" fill="#264fda"/>
<rect x="71" y="31" rx="15" width="159" height="120" fill="white"/>
<path d="M71 64H230" /><path d="M100 22v20m50-20v20m50-20v20" stroke-linecap="round" stroke-width="9"/>
<path stroke="#dce5ff" stroke-width="14" stroke-dasharray="18 14" d="M94 86h115M94 114h115"/>
<circle cx="166" cy="113" r="21" fill="#ffcf49"/><path d="M156 112l7 7 13-14" fill="none"/>
</g><path d="M254 60l8-22 7 22 22 7-22 7-7 22-8-22-22-7zM31 69l5-14 5 14 14 5-14 5-5 14-5-14-14-5z" fill="#ffcf49" stroke="#182956" stroke-width="2"/></svg>`;
const available = (c) =>
  !c.paused && !c.cancelled && !c.blocked && c.start > state.now;
const find = (id) => state.classes.find((c) => c.id == id);
const mine = (c) =>
  state.bookings.find((b) => b.uid === me?.id && b.cid === c.id && b.active);
function entries(id) {
  return state.ledger.filter((entry) =>
    me.role === "teacher" ? entry.student === id : entry.teacher === id,
  );
}
function balance(id) {
  return entries(id)[0]?.balance ?? 0;
}
const marks = { present: "出席", late: "迟到", leave: "请假", absent: "缺席" };
function lowBalance(person) {
  const lines = entries(person.id);
  return lines.length > 0 && lines[0].balance <= person.threshold;
}
function rollCall(b) {
  return btn(
    marks[b.mark] || "登记出勤",
    "attendance",
    b.id,
    b.mark ? "quiet" : "",
  );
}
function studentFile(person) {
  if (!person) {
    main.innerHTML = empty(link("/students", "返回我的学生"));
    return;
  }
  const courses = state.bookings.filter(
    (b) => b.uid === person.id && find(b.cid).teacher === me.id,
  );
  const past = courses.filter(
    (b) => find(b.cid).start <= state.now && b.active,
  );
  const upcoming = courses.filter(
    (b) => find(b.cid).start > state.now && b.active,
  );
  const archived = courses.filter((b) => !b.active);
  function history(list, reverse = false) {
    return (
      list
        .sort(
          (a, b) =>
            (reverse ? -1 : 1) * (find(a.cid).start - find(b.cid).start),
        )
        .map((b) => {
          const c = find(b.cid);
          return `<div class="lesson-log"><div><b>${esc(c.title)}</b><small>${when(c)} · ${c.cost} 课时</small></div>
 ${c.start <= state.now && b.active ? rollCall(b) : bookingStatus(b)}</div>`;
        })
        .join("") || "<p>暂无记录</p>"
    );
  }
  main.innerHTML = `${link("/students", "返回学生列表")}<h1>学生档案</h1>${accountLine(person)}
 <section class="private-note"><div class="bar"><b>私人备注</b>${btn("编辑档案", "studentFile", person.id, "quiet")}</div>
 <p>${esc(person.note) || "尚未填写教学备注"}</p><small>备注仅你可见。余额不超过 ${person.threshold} 课时时提醒。</small></section>
 <h2>近期预约（${upcoming.length}）</h2>${history(upcoming)}
 <h2>课程历史（${past.length}）</h2>
 <div class="attendance-counts">${Object.entries({
   ...marks,
   unmarked: "未登记",
 })
   .map(
     ([key, label]) =>
       `<span>${label} <b>${past.filter((b) => (b.mark || "unmarked") === key).length}</b></span>`,
   )
   .join("")}</div>
 ${history(past, true)}
 <details class="archive"><summary>取消、改期及失效记录（${archived.length}）</summary>${history(archived, true)}</details>`;
}
function accountLine(person) {
  const teacher = me.role === "teacher",
    lines = entries(person.id);
  return `<div class="account"><div class="bar"><div><b>${avatar(person)} ${esc(person.name)}</b><small>${teacher ? esc(person.email) : "可用课时"}</small></div><div><strong>${balance(person.id)}</strong> 课时${lowBalance(person) ? '<small class="warning">课时偏低</small>' : ""}</div>
 ${teacher ? btn("发放课时包", "grant", person.id) + (location.pathname === "/students" ? link("/students/" + person.id, "查看档案") : btn("调整课时", "adjust", person.id, "quiet")) : link("/t/" + person.id, "查看课表")}</div>
 <details><summary>课时明细（${lines.length}）</summary>
 ${
   lines
     .map(
       (l) => `<div class="entry"><div>${esc(l.reason)} · ${esc(l.label)}
 ${l.start ? `<small>上课 ${day(l.start)} ${clock(l.start)}</small>` : ""}
 <small>记账 ${day(l.created)} ${clock(l.created)}</small></div>
 <div><b class="${l.amount > 0 ? "inflow" : "outflow"}">${l.amount > 0 ? "+" : ""}${l.amount}</b><small>余额 ${l.balance}</small></div></div>`,
     )
     .join("") || "<p>暂无课时变动</p>"
 }
 </details></div>`;
}
const symbols = {
  calendar:
    "M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM7 3v4m10-4v4M3 10h18M8 15l3 3 5-5",
  people:
    "M15 20v-2a6 5 0 0 0-12 0v2M9 4a3.5 3.5 0 1 0 .01 0M16 5a3 3 0 0 1 0 6m2 3q4 1 3 6",
  bell: "M4 17h16l-2-4V9a6 6 0 0 0-12 0v4ZM10 20q2 3 4 0",
  clock: "M12 3a9 9 0 1 0 .01 0M12 7v5l4 2",
  wallet:
    "M20 8V5a1 1 0 0 0-1-1L5 6q-2 0-2 2v10q0 2 2 2h15V8H4m16 4h-4a2 2 0 0 0 0 4h4",
  home: "M3 10l9-7 9 7M5 9v11h5v-6h4v6h5V9",
  back: "M15 6l-6 6 6 6",
  forward: "M9 6l6 6-6 6",
  plus: "M5 12h14M12 5v14",
};
function icon(key) {
  return `<svg class="symbol" aria-hidden="true" viewBox="0 0 24 24"><path d="${symbols[key]}"/></svg>`;
}
function dateName(ts) {
  const d = day(ts);
  const relative =
    d === day(state.now)
      ? "今天 · "
      : d === day(state.now + DAY)
        ? "明天 · "
        : "";
  return (
    relative +
    (d.slice(0, 4) === day(state.now).slice(0, 4) ? "" : d.slice(0, 4) + "年") +
    Number(d.slice(5, 7)) +
    "月" +
    Number(d.slice(8)) +
    "日 " +
    date(ts).slice(-2)
  );
}
function agenda(rows, render) {
  let last = "";
  return rows
    .map((c) => {
      const d = day(c.start);
      const heading =
        d === last ? "" : `<h2 class="day-title">${dateName(c.start)}</h2>`;
      last = d;
      return heading + render(c);
    })
    .join("");
}
function row(c, controls) {
  const status = c.cancelled
    ? "已停课"
    : c.paused
      ? "休息日暂停"
      : c.blocked
        ? "暂停预约"
        : c.end <= state.now
          ? "已结束"
          : c.start <= state.now
            ? "正在上课"
            : c.seats === c.taken
              ? "已满"
              : "余 " + (c.seats - c.taken) + " / " + c.seats + " 席";
  const tutor =
    c.teacher === me.id
      ? c.windowId
        ? "开放时段"
        : "固定课次"
      : link("/t/" + c.teacher, esc(c.name));
  return `<article class="${c.seats === 1 ? "solo" : "group"}">
 <div class="times"><strong>${clock(c.start)}</strong><small>${day(c.end) !== day(c.start) ? "次日 " : ""}${clock(c.end)}</small></div>
 <div class="subject"><b>${esc(c.title)}</b><small>${tutor} · ${(c.end - c.start) / 60000} 分钟 · ${c.cost ? c.cost + " 课时" : "免费"}</small></div>
 <div class="capacity"><span>${c.seats === 1 ? "一对一" : "小班课"}</span><small>${status}</small></div><aside>${controls}</aside></article>`;
}
function scheduleHeading(title, teacher = false) {
  const next = state.classes.find(
    (c) =>
      c.end > state.now &&
      !c.cancelled &&
      !c.paused &&
      (teacher
        ? c.teacher === me.id && c.taken
        : mine(c) &&
          mine(c).status !== "pending" &&
          (!profile || profile === c.teacher)),
  );
  return `<div class="schedule-title"><h1>${title}</h1><small>${icon("clock")}北京时间</small></div>
 ${next ? `<div class="upnext">${icon("calendar")}<div><b>${next.start <= state.now ? "进行中" : teacher ? "最近有预约的课" : "下一节课"}　${esc(next.title)}</b><small>${dateName(next.start)}　<span class="time-range">${clock(next.start)}–${day(next.start) !== day(next.end) ? "次日 " : ""}${clock(next.end)}</span>${teacher ? "" : "　" + esc(next.name)}</small></div>${teacher ? btn("查看当天", "date", day(next.start), "quiet") : link("/mine", "查看预约")}</div>` : ""}`;
}
const DAY = 86400000;
const weekdayNames = ["一", "二", "三", "四", "五", "六", "日"];
function period() {
  const focus = Date.parse(anchor || day(state.now));
  const d = new Date(focus);
  const month = view === "month";
  const begin = month
    ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)
    : focus - ((d.getUTCDay() + 6) % 7) * DAY;
  const end = month
    ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)
    : begin + 7 * DAY;
  return { begin, end };
}
function inView(c) {
  if (view === "all") return true;
  if (chosen) return day(c.start) === chosen;
  const { begin, end } = period();
  const t = Date.parse(day(c.start));
  return t >= begin && t < end;
}
function calendar(classes) {
  const { begin, end } = period();
  const month = view === "month";
  const buttons = [
    ["week", "周"],
    ["month", "月"],
    ["all", "全部"],
  ]
    .map(
      ([k, v]) =>
        `<button data-act="view" data-id="${k}" class="${view === k ? "" : "quiet"}" aria-pressed="${view === k}">${v}</button>`,
    )
    .join("");
  const title = month
    ? day(begin).slice(0, 4) + "年" + Number(day(begin).slice(5, 7)) + "月"
    : day(begin).replaceAll("-", ".") +
      " – " +
      day(end - DAY)
        .slice(day(begin).slice(0, 4) === day(end - DAY).slice(0, 4) ? 5 : 0)
        .replaceAll("-", ".");
  const totals = new Map();
  for (const c of classes) {
    if (c.cancelled || c.paused) continue;
    const key = day(c.start);
    totals.set(key, (totals.get(key) || 0) + 1);
  }
  const rest = state.daysOff.map(day);
  let cells = "<span></span>".repeat((new Date(begin).getUTCDay() + 6) % 7);
  for (let t = begin; t < end; t += DAY) {
    const key = day(t),
      n = totals.get(key);
    cells += `<button data-act="date" data-id="${key}" aria-pressed="${chosen === key}" aria-label="${key} ${rest.includes(key) ? "休息" : (n || 0) + "节"}" class="${day(state.now) === key ? "today" : ""}">${Number(key.slice(-2))}<small>${rest.includes(key) ? "休" : n ? n + "节" : "&nbsp;"}</small></button>`;
  }
  return `<div class="calendar"><div class="cal-controls">
 ${view === "all" ? "<b>全部日期</b>" : `<div class="change-range"><button aria-label="${month ? "上月" : "上周"}" data-act="prev" data-id="">${icon("back")}</button><b>${title}</b><button aria-label="${month ? "下月" : "下周"}" data-act="next" data-id="">${icon("forward")}</button></div>`}
 <div class="views">${buttons}</div>${btn("今天", "today", "", "quiet")}</div>
 ${view === "all" ? "" : `<div class="grid">${weekdayNames.map((n) => "<span>周" + n + "</span>").join("")}${cells}</div>`}
 ${chosen ? btn(chosen + " · 清除筛选", "date", "", "plain") : ""}</div>`;
}
function redraw() {
  if (me.role === "teacher" && !profile) dashboard();
  else explore();
}
const policyFor = (id) => state.policies.find((p) => p.teacher === id);
function windowMessage(c) {
  const p = policyFor(c.teacher);
  if (!p) return "暂停预约";
  const opens = c.start - p.horizon * DAY;
  if (p.horizon && state.now < opens)
    return day(opens).slice(5) + " " + clock(opens) + " 开放";
  return c.start - state.now < p.notice * 3600000 ? "已截止" : "";
}
function bookingStatus(b) {
  if (!b.active)
    return (
      {
        declined: "老师已拒绝",
        expired: "超时未确认",
        charged: "已取消，未退课时",
        moved: "已改期",
        closed: "已停课",
        cancelled: "已取消",
      }[b.status] || "已取消或改期"
    );
  return b.status === "pending" ? "待老师确认" : "已预约";
}
function studentControls(c, b) {
  if (!b.active) return bookingStatus(b);
  if (c.start <= state.now) return marks[b.mark] || "已开课 · 待点名";
  const late = c.start - state.now < b.cutoff * 3600000;
  const pending = b.status === "pending";
  return (
    (pending ? "待老师确认" : "") +
    (late ? "" : btn("改期", "move", b.id)) +
    (late && !pending && b.late === "block"
      ? "已过取消期限"
      : btn(pending ? "撤回申请" : "取消", "cancel", b.id, "quiet"))
  );
}
function results() {
  const list = state.classes.filter(
    (c) =>
      available(c) &&
      (!profile || profile === c.teacher) &&
      state.teachers.some((t) => t.id === c.teacher) &&
      (!kind || (kind === "solo") === (c.seats === 1)),
  );
  $("#calendar").innerHTML = calendar(list);
  $("#list").innerHTML =
    agenda(list.filter(inView), (c) =>
      row(
        c,
        mine(c)
          ? link("/mine", bookingStatus(mine(c)))
          : c.taken >= c.seats
            ? "已满"
            : me?.role === "admin" || me?.role === "teacher"
              ? link("/t/" + c.teacher, "教师主页")
              : windowMessage(c) || btn("预约", "book", c.id),
      ),
    ) || empty("暂无可约课程，请切换日期或联系老师。");
}
function explore() {
  const t = state.teachers.find((x) => x.id === profile);
  if (profile && !t) {
    main.innerHTML = empty("尚未加入这位老师的课表，" + link("/", "返回首页"));
    return;
  }
  main.innerHTML =
    scheduleHeading(t ? avatar(t) + " " + esc(t.name) : "我的课表") +
    `${t ? "<p>" + esc(t.bio) + "</p>" : ""}<div class="course-filters"><div class="teachers"><a href="/" ${!t ? 'aria-current="page"' : ""}>全部老师</a>${state.teachers.map((x) => `<a href="/t/${x.id}" ${x.id === profile ? 'aria-current="page"' : ""}>${avatar(x)}${esc(x.name)}</a>`).join("")}</div>
 <select aria-label="课程类型"><option value="">全部类型</option><option value="solo">一对一</option><option value="group">小班课</option></select></div>
 <div id="calendar"></div><div id="list"></div>`;
  $("main select").value = kind;
  $("main select").onchange = (e) => {
    kind = e.target.value;
    results();
  };
  results();
}
function dashboard() {
  const teaching = me.role === "teacher";
  main.innerHTML = `<h1>${teaching ? "教学日程" : "我的预约"}</h1><p>${esc(me.name)} · 北京时间</p>`;
  if (teaching) {
    if (location.pathname.startsWith("/students/"))
      return studentFile(
        state.students.find((u) => "/students/" + u.id === location.pathname),
      );
    if (location.pathname === "/students") {
      main.innerHTML = `<div class="bar"><h1>学生与课时</h1>${btn("邀请学生", "invite")}</div>
<section><h2>我的学生（${state.students.length}）</h2>
<div class="roster-filter"><input id="lookup" type="search" placeholder="按姓名或邮箱查找" aria-label="查找我的学生"><label class="repeat"><input type="checkbox" id="low">课时偏低（${state.students.filter(lowBalance).length}）</label></div>
<div id="roster"></div>
<p>每条邀请链接限一人使用，7 天内有效。请私下发给学生。</p>
${state.invitations
  .slice()
  .reverse()
  .map(
    (x) =>
      `<p>邀请 ${x.code.slice(0, 6)} · ${day(x.expires)} ${clock(x.expires)} 到期 ${btn("复制链接", "share", x.code)} ${btn("撤销", "revoke", x.code, "quiet")}</p>`,
  )
  .join("")}</section>`;
      const filter = () => {
        const query = $("#lookup").value.trim().toLowerCase();
        const matches = state.students.filter(
          (u) =>
            (!$("#low").checked || lowBalance(u)) &&
            (u.name + " " + u.email).toLowerCase().includes(query),
        );
        $("#roster").innerHTML =
          matches.map(accountLine).join("") ||
          empty(
            state.students.length
              ? "没有匹配的学生"
              : "点击邀请学生，分享专属链接。",
          );
      };
      $("#lookup").oninput = filter;
      $("#low").onchange = filter;
      return filter();
    }
    const requests = state.bookings.filter(
      (b) =>
        b.active && b.status === "pending" && find(b.cid).teacher === me.id,
    );
    main.innerHTML =
      scheduleHeading("教学日程", true) +
      `<div class="schedule-tools"><div>${btn(icon("plus") + "固定课次", "publish")}${btn(icon("clock") + "开放时段", "open", "", "quiet")}</div><div>${btn("休息日", "rest", "", "plain")}${btn("预约规则", "rules", "", "plain")}</div></div><small class="confirmation">${policyFor(me.id).approval ? "老师确认后生效" : "自动确认预约"}</small>`;
    if (requests.length)
      main.innerHTML += `<div class="requests"><h2>待确认（${requests.length}）</h2>${requests
        .map((b) => {
          const c = find(b.cid);
          return `<section><b>${esc(c.title)} · ${esc(b.name)}</b><p>${when(c)}<br>${esc(b.email)}</p>${btn("确认", "confirm", b.id)} ${btn("拒绝", "decline", b.id, "quiet")}</section>`;
        })
        .join("")}</div>`;
    main.innerHTML += calendar(
      state.classes.filter((c) => c.teacher === me.id),
    );
    main.innerHTML +=
      agenda(
        state.classes.filter((c) => inView(c) && c.teacher === me.id),
        (c) =>
          row(c, available(c) ? btn("停课", "close", c.id, "quiet") : "") +
          state.bookings
            .filter((b) => b.cid === c.id && b.active)
            .map(
              (b) =>
                `<section class="roster-row">${esc(b.name)} · ${esc(b.email)} ${c.start <= state.now ? rollCall(b) : b.status === "pending" ? "待确认" : available(c) ? btn("取消预约", "cancel", b.id, "quiet") : ""}</section>`,
            )
            .join(""),
      ) || empty("当前范围没有课程，可切换日期或发布课次。");
  }
  if (teaching) return;
  const bookings = state.bookings
    .filter((b) => b.uid === me.id)
    .map((b) => ({ ...find(b.cid), reservation: b }));
  const future = bookings
    .filter((c) => c.reservation.active && c.end > state.now)
    .sort((a, b) => a.start - b.start);
  const past = bookings
    .filter((c) => !future.includes(c))
    .sort((a, b) => b.start - a.start);
  const render = (c) => row(c, studentControls(c, c.reservation));
  main.innerHTML +=
    agenda(future, render) ||
    empty("暂无即将开始的课程。" + link("/", "去选课"));
  if (past.length)
    main.innerHTML +=
      '<h2 class="history-title">历史预约</h2>' + agenda(past, render);
}
function admin() {
  const users = state.users
    .filter((u) => u.role !== "admin")
    .sort(
      (a, b) => Number(b.role === "pending") - Number(a.role === "pending"),
    );
  main.innerHTML =
    "<h1>平台管理</h1><h2>教师审核与用户管理</h2>" +
    users
      .map(
        (u) =>
          `<section><b>${esc(u.name)}</b> · ${roles[u.role]} · ${esc(u.email)}<p>${esc(u.bio)}</p>${u.role === "pending" ? btn("通过", "approve", u.id) + btn("拒绝", "reject", u.id, "quiet") : ""}${btn(u.blocked ? "恢复账号" : "停用账号", "toggle", u.id, "quiet")}</section>`,
      )
      .join("") +
    "<h2>预约记录 · 北京时间</h2>" +
    state.bookings
      .map((b) => {
        const c = find(b.cid);
        return `<section>${esc(b.name)} · ${esc(b.email)} / ${esc(c.name)} · ${esc(c.title)} / ${when(c)} · ${bookingStatus(b)}</section>`;
      })
      .join("");
}
let messages = [],
  filterMessages = "all",
  requestVersion = 0;
function badge(count) {
  const el = $("#unread");
  if (el) el.textContent = count > 99 ? "99+" : count || "";
}
function renderMessages() {
  const unread = messages.filter((m) => !m.seen).length;
  badge(unread);
  const list = messages.filter((m) => filterMessages === "all" || !m.seen);
  main.innerHTML = `<h1>消息中心</h1>
 <div class="bar mailbox"><div>${btn("全部", "filter", "all", filterMessages === "all" ? "" : "quiet")} ${btn("未读 " + unread, "filter", "unread", filterMessages === "unread" ? "" : "quiet")}</div>
 ${unread ? btn("全部已读", "readAll", messages[0].id, "plain") : ""}</div>
 <small>北京时间 · 预约变动、课前 1 小时提醒和课时余额通知</small>
 ${
   list
     .map((m) => {
       const teacher = me.role === "teacher",
         credit = m.kind === "credit";
       const path = teacher
         ? credit
           ? "/students"
           : "/"
         : credit
           ? "/credits"
           : "/mine";
       return `<section class="letter ${m.seen ? "" : "new"}"><div class="bar"><b>${esc(m.title)}</b><small>${day(m.created)} ${clock(m.created)}</small></div>
 <p>${esc(m.body)}</p><div class="actions">${link(path, credit ? "查看课时" : teacher ? "查看教学日程" : "查看我的预约")}${m.seen ? "" : btn("标为已读", "read", m.id, "quiet")}</div></section>`;
     })
     .join("") ||
   empty(
     filterMessages === "all"
       ? "暂无消息，预约动态将在这里显示。"
       : "没有未读消息。",
   )
 }`;
}
async function syncMessages() {
  if (!$("#unread")) return;
  const version = ++requestVersion;
  const inBox = location.pathname === "/messages" && !code;
  const result = await api("inbox", { countOnly: !inBox });
  if (version !== requestVersion) return;
  if (result.owner !== me?.id) {
    location.reload();
    return;
  }
  if (!inBox) return badge(result.unread);
  if (
    JSON.stringify(result.messages) === JSON.stringify(messages) &&
    $(".mailbox")
  )
    return;
  messages = result.messages;
  renderMessages();
}
setInterval(() => {
  if (!document.hidden) syncMessages().catch(() => {});
}, 30000);
const categories = {
  booking: "预约与改期",
  lesson: "课前 1 小时提醒",
  credit: "课时余额偏低",
};
function avatar(user) {
  return user.avatar
    ? `<img class="avatar" alt="" src="${esc(user.avatar)}">`
    : `<span class="avatar" aria-hidden="true">${esc(Array.from(user.name)[0])}</span>`;
}
function settings() {
  const enabled = Object.keys(categories).filter((k) => !me.muted.includes(k));
  main.innerHTML = `<div class="settings"><h1>个人中心</h1>
 <section class="portrait">${avatar(me)}<div><small>${roles[me.role]}</small><h2>${esc(me.name)}</h2><small>${esc(me.email)}</small></div>${btn("编辑资料", "identity")}</section>
 ${me.role === "teacher" ? `<section><b>教学简介</b><p>${esc(me.bio)}</p>${link("/t/" + me.id, "查看教师主页")}</section>` : ""}
 ${
   ["teacher", "student"].includes(me.role)
     ? `<section><div class="bar"><b>站内通知</b>${btn("通知偏好", "preferences", "", "quiet")}</div>
 ${Object.entries(categories)
   .map(
     ([k, v]) =>
       `<p class="bar">${v}<small>${enabled.includes(k) ? "已开启" : "已关闭"}</small></p>`,
   )
   .join("")}</section>`
     : ""
 }
 <section><h2>账号安全</h2><div class="bar"><div>登录密码<small>修改后需在所有设备重新登录</small></div>${btn("修改密码", "changePassword", "", "quiet")}</div>
 <div class="bar"><div>其他登录会话<small>当前有 ${me.otherSessions} 个其他有效会话</small></div>${me.otherSessions ? btn("退出其他会话", "revokeOthers", "", "quiet") : ""}</div>
 </section>${btn("退出当前账号", "logout", "", "plain")}</div>`;
}
async function cropAvatar(file) {
  if (
    !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
    file.size > 5 * 1024 * 1024
  )
    throw Error("请选择 5 MB 以内的 JPG、PNG 或 WebP 图片");
  const image = await createImageBitmap(file);
  try {
    const size = Math.min(image.width, image.height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, 128, 128);
    ctx.drawImage(
      image,
      (image.width - size) / 2,
      (image.height - size) / 2,
      size,
      size,
      0,
      0,
      128,
      128,
    );
    return canvas.toDataURL("image/jpeg", 0.8);
  } finally {
    image.close();
  }
}
async function refresh() {
  requestVersion++;
  state = await api("state", { code });
  me = state.me;
  const student = me?.role === "student";
  const tabs = student
    ? [
        ["/", "我的课表"],
        ["/mine", "我的预约"],
        ["/credits", "我的课时"],
      ]
    : me?.role === "teacher"
      ? [
          ["/", "教学日程"],
          ["/students", "学生与课时"],
          ["/t/" + me.id, "我的主页"],
        ]
      : [];
  if (tabs.length)
    tabs.push([
      "/messages",
      '消息<span id="unread" aria-live="polite"></span>',
    ]);
  const icons = student
    ? ["calendar", "clock", "wallet", "bell"]
    : ["calendar", "people", "home", "bell"];
  document.body.classList.toggle("workspace", !!tabs.length);
  $("header").innerHTML = `<a href="/" class="brand"><i>✓</i> CourseCal</a>
  ${tabs.length ? `<nav>${tabs.map(([path, text], i) => `<a href="${path}" ${location.pathname === path || (path === "/students" && location.pathname.startsWith("/students/")) || (student && profile && path === "/") ? 'aria-current="page"' : ""}>${icon(icons[i])}<span>${text}</span></a>`).join("")}</nav>` : ""}
  <div class="identity">${me ? `<a class="account-link" aria-label="个人中心" href="/account">${avatar(me)}<span>${esc(me.name)}<small>个人中心</small></span></a>` + btn("退出", "logout", "", "quiet") : btn("登录", "login")}</div>`;
  badge(state.unread);
  if (tabs.length && !code && location.pathname === "/messages")
    return syncMessages();
  function welcome(title, body) {
    main.innerHTML = `<div class="hero"><div><h1>${title}</h1>${body}</div>${hero}</div>`;
  }
  if (code) {
    if (!state.inviter)
      return welcome(
        "邀请已失效",
        "<p>链接已过期、已撤销或已被使用，请联系老师获取新邀请。</p>" +
          link("/", "返回首页"),
      );
    return welcome(
      esc(state.inviter) + " 邀请你加入",
      "<p>加入后即可查看课表并预约，老师会看到你的姓名和邮箱。</p>" +
        (!me
          ? btn("注册并加入", "register") +
            btn("已有账号登录", "login", "", "quiet")
          : student
            ? btn("确认加入", "join") + link("/", "暂不加入")
            : "请退出后使用学生账号登录。"),
    );
  }
  if (!me)
    return welcome(
      "我的约课日历",
      "<p>学生首次注册，请打开老师发来的邀请链接。已有账号可直接登录。</p>" +
        btn("登录", "login") +
        btn("教师注册", "register", "", "quiet"),
    );
  if (location.pathname === "/account") return settings();
  if (student && location.pathname === "/credits") {
    main.innerHTML = `<h1>我的课时</h1><p>每位老师的课时单独使用。预约时扣除，取消按预约规则处理，停课时退回。时间均为北京时间。</p>${state.teachers.map(accountLine).join("") || empty("暂无可用的教师课表")}`;
    return;
  }
  if (me.role === "admin") return admin();
  if (me.role === "pending")
    return welcome(
      "教师申请审核中",
      "审核通过后，刷新页面即可邀请学生和发布课程。",
    );
  if (me.role === "rejected")
    return welcome("教师申请未通过", btn("重新申请", "apply"));
  if ((me.role === "teacher" && !profile) || location.pathname === "/mine")
    return dashboard();
  if (!state.teachers.length)
    return welcome(
      "等待老师邀请",
      "请打开老师发来的邀请链接，使用当前账号加入课表。",
    );
  explore();
}
const input = (label, name, type = "text", attrs = "") =>
  `<label>${label}<input name="${name}" type="${type}" required ${attrs}></label>`;
function show(action, id) {
  const auth = ["login", "register"].includes(action),
    sign = action === "register";
  const title = {
    login: "登录",
    register: code ? "注册并加入" : "教师注册",
    apply: "申请成为教师",
    identity: "保存个人资料",
    preferences: "保存通知偏好",
    changePassword: "确认修改密码",
    revokeOthers: "退出其他会话",
    profile: "编辑简介",
    studentFile: "保存档案",
    attendance: "保存出勤",
    adjust: "确认调整课时",
    grant: "确认发放",
    rules: "保存预约规则",
    confirm: "确认接受预约",
    decline: "拒绝并退回课时",
    rest: "设置休息日",
    publish: "发布固定课次",
    open: "开放一对一时段",
    book: "确认预约",
    cancel: "取消预约",
    move: "确认改期",
    close: "停课并取消全部预约",
    toggle: "确认更改账号状态",
    approve: "通过教师申请",
    reject: "拒绝教师申请",
  }[action];
  let fields = "",
    revision = "",
    acceptCharge = false;
  let chosenAvatar;
  if (action === "identity") {
    fields = `<div id="portrait-preview">${avatar(me)}</div><label>更换头像<input type="file" id="picture" accept="image/jpeg,image/png,image/webp"></label><small>5 MB 以内，自动居中裁剪。头像和昵称对关联师生可见。</small>${btn("恢复默认头像", "clearAvatar", "", "plain")}
 <label>昵称<input required name="name" maxlength="32" value="${esc(me.name)}"></label>
 ${me.role === "teacher" ? `<label>教学简介<textarea required name="bio" maxlength="300">${esc(me.bio)}</textarea></label>` : ""}`;
  }
  if (action === "preferences") {
    fields =
      Object.entries(categories)
        .map(
          ([key, label]) =>
            `<label class="repeat"><input type="checkbox" name="${key}" ${me.muted.includes(key) ? "" : "checked"}>${label}</label>`,
        )
        .join("") +
      "<small>仅影响你的新消息，关闭后仍可查看历史消息和课表。</small>";
  }
  if (action === "changePassword")
    fields =
      input(
        "当前密码",
        "password",
        "password",
        'autocomplete="current-password" maxlength="128"',
      ) +
      input(
        "新密码（8–128 位）",
        "newPassword",
        "password",
        'autocomplete="new-password" minlength="8" maxlength="128"',
      ) +
      input(
        "再次输入新密码",
        "repeatPassword",
        "password",
        'autocomplete="new-password" minlength="8" maxlength="128"',
      ) +
      "<small>修改后所有设备将退出登录。</small>";
  if (action === "revokeOthers")
    fields = "<p>其他设备及浏览器将退出登录，本次登录保留。</p>";
  if (action === "rules") {
    const p = policyFor(me.id);
    const num = (key, label, max) =>
      input(label, key, "number", `min="0" max="${max}" value="${p[key]}"`);
    const choice = (key, label, options) =>
      `<label>${label}<select name="${key}">${options.map(([v, l]) => `<option value="${v}" ${p[key] === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>`;
    fields =
      "<small>预约规则适用于新预约和改期，已约课程保留原取消规则。</small>" +
      num("horizon", "最多提前几天预约（0 为不限）", 365) +
      num("notice", "至少提前几小时预约", 8760) +
      num("cutoff", "至少提前几小时免费取消或改期", 8760) +
      choice("late", "超过期限后不可改期，取消方式为", [
        ["block", "不可自行取消"],
        ["charge", "允许取消，不退课时"],
      ]) +
      num("gap", "新排课程之间休息几分钟", 240) +
      choice("approval", "确认方式", [
        [0, "自动确认"],
        [1, "由老师确认"],
      ]);
  }
  if (action === "confirm" || action === "decline") {
    const b = state.bookings.find((b) => b.id == id),
      c = find(b.cid);
    fields = `<p>${esc(b.name)} · ${esc(c.title)}<br>${when(c)}</p>`;
  }
  if (auth)
    fields =
      (sign ? input("姓名", "name", "text", 'maxlength="32"') : "") +
      input("邮箱", "email", "email") +
      input(
        "密码（至少 8 位）",
        "password",
        "password",
        'minlength="8" maxlength="128"',
      );
  if (sign && !code)
    fields +=
      '<label>教学简介<textarea name="bio" required maxlength="300"></textarea></label>';
  if (action === "apply" || action === "profile")
    fields = `<p>姓名为 ${esc(me.name)}。审核通过后可发布课次。</p><label>教学简介<textarea required maxlength="300" name="bio">${esc(me.bio)}</textarea></label>`;
  if (action === "studentFile") {
    const u = state.students.find((p) => p.id === id);
    fields =
      `<p>${esc(u.name)} · ${esc(u.email)}</p><label>私人备注（仅你可见）<textarea name="note" maxlength="1000" placeholder="学习目标、课堂进度、下节课计划">${esc(u.note)}</textarea></label>` +
      input(
        "余额提醒值（课时）",
        "threshold",
        "number",
        `min="0" max="1000" value="${u.threshold}"`,
      ) +
      "<small>有课时记录且余额不超过此值时，师生双方会看到站内提醒。</small>";
  }
  if (action === "attendance") {
    const b = state.bookings.find((b) => b.id == id),
      c = find(b.cid);
    fields = `<p>${esc(b.name)} · ${esc(c.title)}<br>${when(c)}</p><label>出勤状态<select required name="mark"><option value="">选择状态</option>${Object.entries(
      marks,
    )
      .map(
        ([k, v]) =>
          `<option value="${k}" ${b.mark === k ? "selected" : ""}>${v}</option>`,
      )
      .join(
        "",
      )}</select></label><small>登记或更改出勤不会扣除或退回课时。</small>`;
  }
  if (action === "adjust") {
    const u = state.students.find((p) => p.id === id);
    fields =
      `<p>${esc(u.name)} · ${esc(u.email)}<br>当前余额 ${balance(id)} 课时</p>
 <input type="hidden" name="receipt" value="${crypto.randomUUID()}"><input type="hidden" name="expected" value="${balance(id)}">
 <label>调整方式<select name="direction"><option value="1">增加</option><option value="-1">扣减</option></select></label>` +
      input("调整数量", "amount", "number", 'min="1" max="1000"') +
      input("调整原因（学生可见）", "label", "text", 'maxlength="50"') +
      '<output id="estimate" aria-live="polite"></output>';
  }
  if (action === "grant") {
    const u = state.students.find((u) => u.id === id);
    fields =
      `<p>${esc(u.name)} · ${esc(u.email)}<br>当前余额 ${balance(id)} 课时</p><input type="hidden" name="receipt" value="${crypto.randomUUID()}">` +
      input(
        "课时包名称",
        "label",
        "text",
        'maxlength="50" placeholder="例如 基础钢琴 10 次课"',
      ) +
      input("发放课时数", "amount", "number", 'min="1" max="1000"') +
      "<small>确认后立即入账，不会发起付款。</small>";
  }
  if (action === "publish" || action === "open")
    fields =
      input("课程名称", "title", "text", 'maxlength="60"') +
      input("日期", "date", "date", 'min="' + day(state.now) + '"') +
      input("开始时间（北京时间）", "time", "time") +
      input(
        "时长（分钟）",
        "minutes",
        "number",
        'min="10" max="480" value="60"',
      ) +
      (action === "open"
        ? input("结束时间（同一天）", "until", "time")
        : input(
            "名额（1 为一对一）",
            "seats",
            "number",
            'min="1" max="100" value="1"',
          ));
  if (action === "publish" || action === "open")
    fields += input(
      "每人每次扣除课时（0 为免费）",
      "cost",
      "number",
      'min="0" max="1000" value="0"',
    );
  const scheduling = action === "open" || action === "publish";
  if (scheduling)
    fields += `<label class="repeat"><input type="checkbox" id="repeat">按周重复</label>
  <fieldset hidden disabled><legend>每周上课日</legend><div class="weekdays">${weekdayNames.map((n, i) => `<label><input type="checkbox" value="${(i + 1) % 7}">${n}</label>`).join("")}</div>
  ${input("重复至（含当天，最多 90 天）", "through", "date")}<small>可多选星期，自动跳过冲突和休息日。每批最多 300 节。</small></fieldset>`;
  if (action === "rest")
    fields = `<p>暂停当天未约课程，解除后恢复。如有预约，请先处理。</p>
  ${state.daysOff
    .filter((t) => t + DAY > state.now)
    .map(
      (t) => `<p>${day(t)} ${btn("解除休息", "resume", day(t), "quiet")}</p>`,
    )
    .join("")}
  ${input("休息日期", "date", "date", 'min="' + day(state.now) + '"')}`;
  if (["cancel", "move", "book", "close"].includes(action)) {
    const c = find(
      ["move", "cancel"].includes(action)
        ? state.bookings.find((b) => b.id == id).cid
        : id,
    );
    fields = `<p>${esc(c.title)} · ${esc(c.name)}<br>${when(c)} 北京时间</p>`;
    const p = policyFor(c.teacher);
    if (action === "book" || action === "move") {
      if (!p) return note("该教师暂不可预约");
      revision = p.revision;
      fields += `<div class="policy"><b>${p.approval ? "等待老师确认" : "自动确认"}</b><p>${p.horizon ? "提前 " + p.horizon + " 天开放，" : ""}${p.notice ? "课前 " + p.notice + " 小时截止预约" : "开课前可预约"}。</p>
     ${p.cutoff ? "至少提前 " + p.cutoff + " 小时可免费取消或改期。之后不可改期，" + (p.late === "charge" ? "取消不退课时。" : "不可自行取消。") : "开课前可免费取消或改期。"}
     ${p.approval ? "<p>申请会占用名额并预扣课时，撤回、被拒或开课时仍未确认均退回。" + (action === "move" ? "提交后原名额将释放，新申请未通过也不会恢复原预约。" : "") + "</p>" : ""}</div>`;
    }
    if (action === "cancel" && me.role === "student") {
      const b = state.bookings.find((b) => b.id == id);
      acceptCharge =
        !!c.cost &&
        b.status === "confirmed" &&
        b.late === "charge" &&
        c.start - state.now < b.cutoff * 3600000;
      if (acceptCharge)
        fields += `<label class="repeat"><input type="checkbox" required>我了解临时取消不退还 ${c.cost} 课时</label>`;
    }
    if (action === "book" && c.cost) {
      const left = balance(c.teacher);
      fields += `<p>本次扣除 ${c.cost} 课时，当前可用 ${left} 课时。</p>${left < c.cost ? "<p>余额不足，请联系老师。</p>" : ""}`;
    }
    if ((action === "close" || action === "cancel") && !acceptCharge && c.cost)
      fields += `<p>每位受影响的学生将退回 ${c.cost} 课时。</p>`;
    if (action === "move") {
      fields += `<p>原课退回 ${c.cost} 课时，再按新课次扣除。当前余额 ${balance(c.teacher)} 课时。</p>`;
      const options = state.classes.filter(
        (x) =>
          available(x) &&
          !windowMessage(x) &&
          x.id !== c.id &&
          x.teacher === c.teacher &&
          x.title === c.title &&
          (x.seats === 1) === (c.seats === 1) &&
          x.taken < x.seats,
      );
      if (!options.length)
        return note("暂无同一教师、同名且同类型的其他可约课次");
      fields +=
        '<label>改到<select name="cid">' +
        options
          .map(
            (x) =>
              `<option value="${x.id}">${when(x)} · ${x.cost} 课时</option>`,
          )
          .join("") +
        "</select></label>";
    }
  }
  modal.innerHTML = `<div class="bar"><h2 id="heading">${title}</h2>${btn("关闭", "dismiss", "", "plain")}</div><form>${fields}<div id="preview" aria-live="polite"></div><p role="alert"></p><button>${action === "open" ? "预览可约时间" : title}</button></form>${auth ? btn(sign ? "已有账号？登录" : "没有账号？" + (code ? "注册并加入" : "教师注册") + "", sign ? "login" : "register", "", "plain") : ""}`;
  if ((scheduling || action === "rest") && chosen && chosen >= day(state.now))
    $("form [name=date]").value = chosen;
  modal.showModal();
  if (action === "identity") {
    const picker = $("#picture"),
      preview = $("#portrait-preview"),
      submit = $("form button:last-child"),
      alert = $("[role=alert]");
    const clear = $("[data-act=clearAvatar]");
    clear.onclick = (e) => {
      e.stopPropagation();
      chosenAvatar = "";
      picker.value = "";
      preview.innerHTML = avatar({ ...me, avatar: null });
      alert.textContent = "";
    };
    picker.onchange = async () => {
      const file = picker.files[0];
      if (!file) return;
      submit.disabled = clear.disabled = picker.disabled = true;
      try {
        chosenAvatar = await cropAvatar(file);
        preview.innerHTML = avatar({ ...me, avatar: chosenAvatar });
        alert.textContent = "";
      } catch (error) {
        picker.value = "";
        alert.textContent =
          error instanceof DOMException
            ? "无法读取图片，请重新选择"
            : error.message;
      } finally {
        submit.disabled = clear.disabled = picker.disabled = false;
      }
    };
  }

  if (action === "adjust")
    $("form").oninput = () => {
      const f = $("form").elements;
      const after =
        balance(id) + Number(f.direction.value) * Number(f.amount.value);
      $("#estimate").textContent =
        after < 0 ? "扣减数量超过余额" : "调整后余额 " + after + " 课时";
    };
  let planned = null;
  const resetPlan = () => {
    planned = null;
    $("#preview").replaceChildren();
    $("form button:last-child").textContent =
      action === "open" || $("#repeat").checked ? "预览可约时间" : title;
  };
  if (scheduling)
    $("form").oninput = () => {
      const repeat = $("#repeat").checked;
      $("fieldset").hidden = $("fieldset").disabled = !repeat;
      resetPlan();
    };
  $("form").onsubmit = async (e) => {
    e.preventDefault();
    const submit = e.submitter;
    submit.disabled = true;
    try {
      const key = ["book", "close"].includes(action)
        ? "cid"
        : ["move", "cancel", "confirm", "decline", "attendance"].includes(
              action,
            )
          ? "rid"
          : "target";
      const values = Object.fromEntries(new FormData(e.target));
      if (action === "identity") values.avatar = chosenAvatar;
      if (action === "preferences")
        values.muted = Object.keys(categories).filter((key) => !values[key]);
      if (action === "adjust")
        values.amount = Number(values.direction) * Number(values.amount);
      const repeating = scheduling && $("#repeat").checked;
      const raw = JSON.stringify(values);
      if (repeating)
        values.weekdays = Array.from(
          document.querySelectorAll(".weekdays input:checked"),
          (x) => x.value,
        ).join(",");
      if ((action === "open" || repeating) && !planned) {
        const result = await api("preview", {
          ...values,
          mode: action === "publish" ? "fixed" : "open",
        });
        if (!e.target.isConnected) return;
        submit.disabled = false;
        if (raw !== JSON.stringify(Object.fromEntries(new FormData(e.target))))
          return;
        planned = result.slots;
        $("[role=alert]").textContent = "";
        $("#preview").innerHTML =
          `<p>可约 ${planned.length} 节 · 跳过冲突或休息日 ${result.skipped} 节 · 每日剩余 ${result.unused} 分钟</p>
        <div class="slots">${planned.map((t) => `<span>${day(t)}<br>${clock(t)}–${clock(t + Number(values.minutes) * 60000)}</span>`).join("")}</div>`;
        submit.textContent = "确认开放 " + planned.length + " 节";
        submit.scrollIntoView({ block: "nearest" });
        return;
      }
      const result = await api(action, {
        revision,
        acceptCharge,
        slots: planned,
        ...(sign ? { code, role: code ? "student" : "teacher" } : {}),
        [key]: id,
        ...values,
      });
      if (action === "changePassword") {
        modal.close();
        history.replaceState(null, "", "/");
        await refresh();
        show("login");
        note("密码已更新，请重新登录");
        return;
      }
      if (scheduling || action === "rest") {
        anchor = planned ? day(planned[0]) : values.date;
        chosen = "";
        if (view === "all") view = "week";
      }
      if (sign && code) {
        history.replaceState(null, "", "/");
        code = "";
      }
      modal.close();
      await refresh();
      note(
        result.pending
          ? "申请已提交，等待老师确认"
          : {
              identity: "个人资料已保存",
              preferences: "通知偏好已保存",
              revokeOthers: "其他会话已退出",
              rules: "预约规则已保存",
              confirm: "已确认预约",
              decline: "已拒绝申请",
              apply: "申请已提交，等待审核",
              book: "预约成功，可在我的预约中查看",
              move: "已改期",
              cancel: "预约已取消",
              studentFile: "档案已保存",
              attendance: "出勤已保存",
              adjust: "课时已调整",
              grant: "课时包已发放",
              publish: "已发布",
              rest: "已设置休息日",
              open: "时段已开放",
              register: "注册成功",
              login: "已登录",
            }[action] || "已更新",
      );
    } catch (error) {
      if (!e.target.isConnected) return;
      if (scheduling) resetPlan();
      $("[role=alert]").textContent = error.message;
      submit.disabled = false;
    }
  };
}

document.onclick = async (e) => {
  const button = e.target.closest("[data-act]");
  if (!button) return;
  const { act, id } = button.dataset;
  if (act === "filter") {
    filterMessages = id;
    renderMessages();
    return;
  }
  if (act === "read" || act === "readAll") {
    try {
      await api("read", { id, all: act === "readAll" });
      await syncMessages();
    } catch (error) {
      note(error.message);
    }
    return;
  }
  if (act === "dismiss") return modal.close();
  if (act === "logout") {
    await api("logout");
    location.reload();
    return;
  }
  if (["invite", "revoke", "join"].includes(act)) {
    button.disabled = true;
    try {
      await api(act, { code: act === "join" ? code : id });
      if (act === "join") {
        location.replace("/");
        return;
      }
      await refresh();
      note(act === "invite" ? "邀请已生成，请复制链接" : "链接已撤销");
    } catch (error) {
      note(error.message);
      button.disabled = false;
    }
    return;
  }
  if (act === "share") {
    const url = location.origin + "/#invite=" + id;
    try {
      await navigator.clipboard.writeText(url);
      note("已复制邀请链接");
    } catch {
      prompt("复制邀请链接", url);
    }
    return;
  }
  if (act === "resume") {
    e.preventDefault();
    try {
      await api("resume", { date: id });
      modal.close();
      await refresh();
      note("已解除休息日");
    } catch (error) {
      $("[role=alert]").textContent = error.message;
    }
    return;
  }
  if (["prev", "next", "date", "view", "today"].includes(act)) {
    const { begin, end } = period();
    chosen = "";
    if (act === "today") {
      anchor = day(state.now);
      chosen = anchor;
      if (view === "all") view = "week";
    }
    if (act === "view") view = id;
    if (act === "date") {
      chosen = id;
      if (id) {
        anchor = id;
        if (view === "all") view = "week";
      }
    }
    if (act === "prev" || act === "next")
      anchor = day(act === "prev" ? begin - DAY : end);
    const previousDate = document.querySelector('.grid [aria-pressed="true"]')
      ?.dataset.id;
    redraw();
    const focusId = act === "date" && !id ? previousDate : id;
    document
      .querySelector(`.calendar [data-act="${act}"][data-id="${focusId}"]`)
      ?.focus({ preventScroll: true });
    return;
  }
  show(act, id);
};
refresh().catch(() => (main.textContent = "无法加载课表，请刷新重试。"));
window.addEventListener("hashchange", () => location.reload());
