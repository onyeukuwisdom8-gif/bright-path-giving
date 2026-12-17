/* Bright Path Giving — send an update email to registered donor emails.
   POST /api/update-email
   body: { adminPassword, subject, message, recipient }
   recipient: "all" or one email already present in donation records.

   The first successful password check locks a SHA-256 hash of the
   admin password in KV; later sends must use the same password.
   Emails are sent one by one via Resend, using the same sender as
   donation receipts. Daily recipient cap protects donors from spam. */

const RESEND_API = "https://api.resend.com/emails";
const MAX_RECIPIENTS_PER_DAY = 10;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function updateHtml(subject, message, replyUrl) {
  const paragraphs = message
    .split(/\n{2,}/)
    .map((p) => "<p style=\"font-size:16px;line-height:1.6\">" + escapeHtml(p).replace(/\n/g, "<br>") + "</p>")
    .join("");
  return (
    "<div style=\"font-family:Georgia,serif;color:#1c2b21;max-width:560px;margin:0 auto;padding:24px\">" +
    "<h1 style=\"font-size:26px;margin:0 0 16px\">" + escapeHtml(subject) + "</h1>" +
    paragraphs +
    "<p style=\"font-size:15px;line-height:1.6;margin-top:24px\">With gratitude,<br><strong>Bright Path Giving</strong><br>" +
    "<a href=\"https://bright-path-giving.pages.dev\" style=\"color:#173d2b\">bright-path-giving.pages.dev</a></p>" +
    (replyUrl ? "<p style=\"margin:24px 0\"><a href=\"" + replyUrl + "\" style=\"background:#173d2b;color:#ffffff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:bold\">Reply to Bright Path Giving</a></p>" : "") +
    "<p style=\"font-size:13px;color:#5c6b5f;line-height:1.5\">You are receiving this because your email is registered with Bright Path Giving.</p>" +
    "</div>"
  );
}

function updateText(subject, message, replyUrl) {
  return (
    subject + "\n\n" + message +
    "\n\nWith gratitude,\nBright Path Giving\nhttps://bright-path-giving.pages.dev" +
    (replyUrl ? "\n\nReply here: " + replyUrl : "") +
    "\n\nYou are receiving this because your email is registered with Bright Path Giving."
  );
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method !== "POST") return json({ ok: false, error: "method not allowed" }, 405);
  const kv = env.CHAT_KV;
  if (!kv) return json({ ok: false, error: "storage not configured" }, 503);
  if (!env.RESEND_API_KEY) return json({ ok: false, error: "email not configured" }, 503);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "invalid json" }, 400);
  }

  const adminPassword = String(body.adminPassword || "");
  const subject = String(body.subject || "").replace(/\s+/g, " ").trim().slice(0, 120);
  const message = String(body.message || "").trim().slice(0, 5000);
  const recipient = String(body.recipient || "all").trim().toLowerCase();
  if (adminPassword.length < 8) return json({ ok: false, error: "admin password required" }, 400);
  if (!subject) return json({ ok: false, error: "subject required" }, 400);
  if (!message) return json({ ok: false, error: "message required" }, 400);

  const passwordHash = await sha256Hex(adminPassword);
  const savedHash = await kv.get("update-email:admin-hash");
  if (!savedHash) {
    await kv.put("update-email:admin-hash", passwordHash);
  } else if (savedHash !== passwordHash) {
    return json({ ok: false, error: "wrong admin password" }, 403);
  }

  if (body.action === "history") {
    let history = [];
    let replies = [];
    try { history = (await kv.get("update-email:history", "json")) || []; } catch { history = []; }
    try { replies = (await kv.get("update-email:replies", "json")) || []; } catch { replies = []; }
    return json({ ok: true, history: Array.isArray(history) ? history : [], replies: Array.isArray(replies) ? replies : [] });
  }

  let index = [];
  try {
    index = (await kv.get("donations:index", "json")) || [];
  } catch {
    index = [];
  }
  if (!Array.isArray(index)) index = [];
  const registered = Array.from(new Set(
    index.map((r) => String((r && r.email) || "").trim().toLowerCase()).filter(Boolean)
  ));
  const targets = recipient === "all" ? registered : registered.filter((e) => e === recipient);
  if (!targets.length) return json({ ok: false, error: "no registered email found" }, 400);

  const day = new Date().toISOString().slice(0, 10);
  const countKey = "update-email:count:" + day;
  const sentToday = Number((await kv.get(countKey)) || 0);
  if (sentToday + targets.length > MAX_RECIPIENTS_PER_DAY) {
    return json({ ok: false, error: "daily email limit reached" }, 429);
  }

  const from = env.RESEND_FROM || "Bright Path Giving <donations@brightpathgiving.site>";
  let sent = 0;
  const failures = [];
  const historyId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  for (const email of targets) {
    const replyToken = crypto.randomUUID().replace(/-/g, "");
    const replyUrl = "https://bright-path-giving.pages.dev/?email-reply=" + replyToken;
    try {
      await kv.put("update-email:reply-token:" + replyToken, JSON.stringify({ email, historyId, subject, at: new Date().toISOString() }), { expirationTtl: 60 * 60 * 24 * 180 });
      const res = await fetch(RESEND_API, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + env.RESEND_API_KEY,
        },
        body: JSON.stringify({
          from,
          to: email,
          subject,
          html: updateHtml(subject, message, replyUrl),
          text: updateText(subject, message, replyUrl),
        }),
      });
      if (res.ok) {
        sent += 1;
      } else {
        failures.push({ email, status: res.status });
      }
    } catch (e) {
      failures.push({ email, status: "network" });
    }
  }

  if (sent > 0) {
    await kv.put(countKey, String(sentToday + sent), { expirationTtl: 60 * 60 * 48 });
  }
  let history = [];
  try { history = (await kv.get("update-email:history", "json")) || []; } catch { history = []; }
  if (!Array.isArray(history)) history = [];
  history.unshift({ id: historyId, at: new Date().toISOString(), subject, message, recipient, targets, sent, failed: failures.length, from });
  await kv.put("update-email:history", JSON.stringify(history.slice(0, 100)));
  return json({ ok: sent > 0, sent, failed: failures.length, failures, from, historyId });
}
