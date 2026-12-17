/* Bright Path Giving — replies to update emails.
   GET  /api/reply-email?token=...  -> what the reply is about
   POST /api/reply-email { token, name, message } -> store the reply
   Replies are shown in the admin panel through /api/update-email history. */

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export async function onRequest(context) {
  const { request, env } = context;
  const kv = env.CHAT_KV;
  if (!kv) return json({ ok: false, error: "storage not configured" }, 503);
  const url = new URL(request.url);

  if (request.method === "GET") {
    const token = String(url.searchParams.get("token") || "");
    if (!token) return json({ ok: false, error: "token required" }, 400);
    let info = null;
    try { info = await kv.get("update-email:reply-token:" + token, "json"); } catch { info = null; }
    if (!info) return json({ ok: false, error: "reply link not found or expired" }, 404);
    return json({ ok: true, subject: info.subject || "Bright Path Giving update" });
  }

  if (request.method !== "POST") return json({ ok: false, error: "method not allowed" }, 405);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: "invalid json" }, 400); }
  const token = String(body.token || "");
  const name = String(body.name || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const message = String(body.message || "").trim().slice(0, 3000);
  if (!token) return json({ ok: false, error: "token required" }, 400);
  if (!message) return json({ ok: false, error: "message required" }, 400);
  let info = null;
  try { info = await kv.get("update-email:reply-token:" + token, "json"); } catch { info = null; }
  if (!info) return json({ ok: false, error: "reply link not found or expired" }, 404);

  let replies = [];
  try { replies = (await kv.get("update-email:replies", "json")) || []; } catch { replies = []; }
  if (!Array.isArray(replies)) replies = [];
  replies.unshift({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    at: new Date().toISOString(),
    email: info.email,
    name,
    subject: info.subject || "",
    historyId: info.historyId || "",
    message,
  });
  await kv.put("update-email:replies", JSON.stringify(replies.slice(0, 200)));
  return json({ ok: true });
}
