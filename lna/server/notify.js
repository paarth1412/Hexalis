// Notifications: the in-app bell, plus an email when it's worth one.
import { nowISO, todayIST } from "./util.js";
import { enqueue, processOutbox, queueState } from "./mail.js";
import { nowMinutesIST } from "./settings.js";

// userIds may repeat or include nulls; each person gets one copy.
//   email:    { subject, body? } to also email it (body defaults to the text)
//   security: true to email even if the person turned emails off
export async function notify(env, userIds, text, link = null, { email = null, security = false, inApp = true } = {}) {
  const at = nowISO();
  for (const id of new Set(userIds.filter(Boolean))) {
    if (inApp) {
      await env.DB.prepare("INSERT INTO notifications (user_id, text, link, created_at) VALUES (?, ?, ?, ?)").bind(id, text, link, at).run();
    }
    if (!email) continue;
    const u = await env.DB.prepare("SELECT email, name, active, email_notify FROM users WHERE id = ?").bind(id).first();
    if (!u || (!u.active && !security) || (!u.email_notify && !security)) continue;
    await enqueue(env, { userId: id, to: u.email, subject: email.subject, body: `Hi ${u.name.split(" ")[0]},\n\n${email.body || text}`, link });
  }
}

// An hour after their own shift ends (11:55 pm at the latest), remind anyone still
// checked in. Marking the row first means each reminder is only ever sent once.
async function checkoutReminders(env) {
  const today = todayIST();
  const { results } = await env.DB.prepare(
    `UPDATE attendance SET reminded = 1 WHERE date = ? AND check_out_at IS NULL AND reminded = 0
       AND (SELECT MIN(substr(u.shift_end, 1, 2) * 60 + substr(u.shift_end, 4, 2) + 60, 1435) FROM users u WHERE u.id = attendance.user_id) <= ?
     RETURNING user_id`
  ).bind(today, nowMinutesIST()).all();
  for (const r of results) {
    await notify(env, [r.user_id], `You haven't checked out today. Check out now, or request a correction tomorrow if you left earlier.`, "today",
      { email: { subject: "Reminder: you haven't checked out today" } });
  }
}

// Runs after each /lna response (context.waitUntil): reminders, then due emails.
// Each server instance does this at most once a minute; it never delays a page.
let lastRun = 0;
export async function background(env, origin) {
  if (!queueState.fresh && Date.now() - lastRun < 60000) return;
  queueState.fresh = false;
  lastRun = Date.now();
  try { await checkoutReminders(env); } catch (e) { console.error("reminders", e); }
  try { await processOutbox(env, origin); } catch (e) { console.error("outbox", e); }
}
