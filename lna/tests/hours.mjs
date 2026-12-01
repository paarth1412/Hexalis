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
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
