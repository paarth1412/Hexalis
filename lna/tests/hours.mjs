// Runs the real API handlers on an in-memory database with every migration applied,
// at chosen clock times.   Run: node lna/tests/hours.mjs
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSync } from "esbuild";
const root = new URL("../", import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "lna-"));
buildSync({ entryPoints: [root + "server/api.js"], bundle: true, format: "esm", platform: "neutral", external: ["node:*"], outfile: dir + "/api.mjs",
  alias: { "cloudflare:sockets": root + "tests/sockets-stub.mjs" } });
const { handleApi } = await import(dir + "/api.mjs");
rmSync(dir, { recursive: true });
const dir2 = mkdtempSync(join(tmpdir(), "lna-"));
buildSync({ entryPoints: [root + "server/notify.js"], bundle: true, format: "esm", platform: "neutral", external: ["node:*"], outfile: dir2 + "/notify.mjs", alias: { "cloudflare:sockets": root + "tests/sockets-stub.mjs" } });

const db = new DatabaseSync(":memory:");
for (const f of readdirSync(root + "migrations").sort()) db.exec(readFileSync(root + "migrations/" + f, "utf8"));
const prepare = (q, a = []) => ({
  bind: (...b) => prepare(q, b),
  first: async () => db.prepare(q).get(...a) ?? null,
  all: async () => ({ results: db.prepare(q).all(...a) }),
  run: async () => db.prepare(q).run(...a),
});
const env = { DB: { prepare, batch: async (l) => Promise.all(l.map((x) => x.all())) } };
db.exec("UPDATE users SET joining_date = '2026-01-01'");
const user = (e) => db.prepare("SELECT * FROM users WHERE email = ?").get(e + "@hexalis.in");
const emp = user("mohit.sharma"), adm = user("deepak");

const RealDate = Date; let clock = 0;
globalThis.Date = class extends RealDate { constructor(...a) { a.length ? super(...a) : super(clock); } static now() { return clock; } };
const at = (day, t) => { clock = RealDate.parse(`${day}T${t}${t.length < 6 ? ":00" : ""}+05:30`); };
async function call(me, path, body) {
  const r = await handleApi(env, new Request("https://hexalis.in/lna/api/" + path, body ? { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}), me, path.split("?")[0].split("/"));
  return { status: r.status, ...(await r.json()) };
}
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log(`  ${c ? "✓" : "✗"} ${n}${c ? "" : " → " + JSON.stringify(x)}`); };
const clear = () => db.exec("DELETE FROM attendance; DELETE FROM corrections");

const D = "2026-12-02", SUN = "2026-12-06"; // a Wednesday and a Sunday
for (const [a, b, late, early] of [["10:00", "18:00", 0, 0], ["10:00:59", "18:00", 0, 0], ["10:01", "18:00", 1, 0], ["09:30", "18:30", 0, 0],
  ["10:00", "17:59", 0, 1], ["12:00", "15:00", 1, 1], ["08:00", "23:00", 0, 0]]) {
  clear(); at(D, a); const i = await call(emp, "check-in", { mode: "office" }); at(D, b); const o = await call(emp, "check-out", {});
  const r = db.prepare("SELECT late, early, day_status FROM attendance").get();
  ok(`${a}–${b}: ${late ? "late arrival " : ""}${early ? "early departure" : ""}`, i.status === 200 && o.status === 200 && r.late === late && r.early === early && r.day_status === null, r);
}
clear(); at(SUN, "13:00"); db.exec("UPDATE settings SET value = '0' WHERE key = 'weekend'"); await call(adm, "admin/settings", { idle_minutes: "60" }); await call(emp, "check-in", { mode: "office" }); at(SUN, "14:00"); await call(emp, "check-out", {});
let r = db.prepare("SELECT late, early FROM attendance").get(); ok("no flags on a weekly off", !r.late && !r.early, r);
clear(); at("2026-12-03", "12:00");
r = await call(emp, "corrections", { date: D, kind: "both", check_in: "10:30", check_out: "17:30", mode: "office", reason: "x" });
const c = (await call(adm, "approvals")).items[0]; await call(adm, `approvals/correction/${c.id}`, { decision: "approved" });
r = db.prepare("SELECT late, early FROM attendance").get(); ok("corrections get the same flags", r.late === 1 && r.early === 1, r);
for (const type of ["detail", "summary"]) { r = await call(adm, `reports?type=${type}&from=2026-12-01&to=2026-12-03`); ok(`${type} report columns line up`, r.rows?.length && r.rows.every((x) => x.length === r.columns.length) && !r.columns.some((x) => /Half|Full|Short|^Day$/.test(x)), r); }
r = await call(adm, "team?date=" + D); ok("team screen counts both", r.counts?.late === 1 && r.counts?.early === 1, r);
// ---- individual shifts
const edit = (u, x) => call(adm, `admin/people/${u.id}`, { name: u.name, role: u.role, department: "", ...x });
const gov = () => user("govind.jaiswal");
ok("everyone starts on 10:00-18:00", db.prepare("SELECT COUNT(*) n FROM users WHERE shift_start='10:00' AND shift_end='18:00'").get().n === db.prepare("SELECT COUNT(*) n FROM users").get().n);
r = await edit(gov(), { shift_start: "13:00", shift_end: "21:00" }); ok("admin sets one person's shift", r.status === 200 && gov().shift_start === "13:00", r);
ok("…nobody else's changes", user("mohit.sharma").shift_start === "10:00");
r = await edit(gov(), {}); ok("a save without shift times keeps them", gov().shift_end === "21:00", gov());
for (const x of [{ shift_start: "20:00", shift_end: "08:00" }, { shift_start: "25:00" }, { shift_end: "" }]) { r = await edit(gov(), x); ok("bad shift refused " + JSON.stringify(x), r.status === 400, r); }
r = await call(emp, `admin/people/${gov().id}`, { shift_start: "11:00" }); ok("employees can't change shifts", r.status === 403, r);
for (const [who, a, b, late, early] of [["govind.jaiswal", "12:30", "21:00", 0, 0], ["govind.jaiswal", "13:01", "20:59", 1, 1], ["mohit.sharma", "12:30", "21:00", 1, 0], ["mohit.sharma", "07:00", "18:00", 0, 0]]) {
  clear(); at(D, a); await call(user(who), "check-in", { mode: "office" }); at(D, b); await call(user(who), "check-out", {});
  r = db.prepare("SELECT late, early FROM attendance").get(); ok(`${who} (${user(who).shift_start}) ${a}–${b}: late ${late}, early ${early}`, r.late === late && r.early === early, r);
}
clear(); at(D, "19:00"); r = await call(adm, "team");
const st = Object.fromEntries(r.people.map((p) => [p.email.split("@")[0], p.flag]));
ok("team at 7 pm: Mohit absent, Govind (until 9 pm) only late", st["mohit.sharma"] === "absent" && st["govind.jaiswal"] === "not_in_late", st);
r = await call(gov(), "me"); ok("each person sees their own shift", r.shift.start === "13:00", r);
at("2026-12-03", "12:00"); clear();
await call(gov(), "corrections", { date: D, kind: "both", check_in: "12:45", check_out: "20:30", mode: "office", reason: "x" });
await call(adm, `approvals/correction/${(await call(adm, "approvals")).items[0].id}`, { decision: "approved" });
r = db.prepare("SELECT late, early FROM attendance").get(); ok("correction uses that person's shift", r.late === 0 && r.early === 1, r);
r = await call(adm, "admin/people", { name: "New", email: "new@hexalis.in", role: "employee" }); ok("new person defaults to 10:00-18:00", user("new").shift_end === "18:00", r);
r = await call(adm, "admin/people", { name: "N2", email: "n2@hexalis.in", role: "employee", shift_start: "08:00", shift_end: "16:00" }); ok("…or any shift given", user("n2").shift_start === "08:00", r);
// reminders
const { background } = await import(dir2 + "/notify.mjs"); rmSync(dir2, { recursive: true });
const reminded = async (t) => { at(D, t); await background(env, "x"); return db.prepare("SELECT u.email FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.text LIKE 'You haven%' ").all().map((x) => x.email.split(".")[0]).sort().join(); };
clear(); db.exec("DELETE FROM notifications"); at(D, "09:00"); await call(emp, "check-in", { mode: "office" }); await call(gov(), "check-in", { mode: "office" });
for (const [t, want] of [["18:59", ""], ["19:00", "mohit"], ["20:00", "mohit"], ["22:00", "govind,mohit"], ["23:00", "govind,mohit"]]) { r = await reminded(t); ok(`reminders by ${t}: ${want || "nobody"}`, r === want, r); }
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
