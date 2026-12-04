/* Bright Path Giving — coordinator chat API.
   Pages Function. Requires a KV namespace bound as CHAT_KV
   (variable name CHAT_KV) on the bright-path-giving Pages project.

   POST /api/chat
     body: { sessionId, name?, text, from: "visitor" | "coordinator" }
     Appends one message to chat:<sessionId> and updates the
     chat:sessions index. Returns { ok: true, id, ts }.
   GET /api/chat?session=<id>
     Returns { messages: [ { id, from, name, text, ts } ] } for that session.
   GET /api/chat?admin=1
     Returns { sessions: [ { sessionId, name, lastTs, lastFrom, count } ] }
     most-recent first, for the coordinator inbox / notifier.
*/

const MAX_TEXT = 1000;
const MAX_MESSAGES_PER_SESSION = 200;
const MAX_SESSIONS_INDEX = 200;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function cleanText(s) {
  return String(s || "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
}

function cleanId(s) {
  return String(s || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
}

export async function onRequest(context) {
  const { request, env } = context;
  const kv = env.CHAT_KV;
  if (!kv) {
    return json({ ok: false, error: "chat storage not configured" }, 503);
  }

  const url = new URL(request.url);

  if (request.method === "POST") {
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ ok: false, error: "invalid json" }, 400);
    }
    const sessionId = cleanId(body.sessionId);
    const from = body.from === "coordinator" ? "coordinator" : "visitor";
    const name = cleanText(body.name || "").slice(0, 80);
    const text = cleanText(body.text);
    if (!sessionId) return json({ ok: false, error: "sessionId required" }, 400);
    if (!text) return json({ ok: false, error: "text required" }, 400);

    const key = `chat:${sessionId}`;
    let messages = [];
    try {
      messages = (await kv.get(key, "json")) || [];
    } catch {
      messages = [];
    }
    if (!Array.isArray(messages)) messages = [];
    if (messages.length >= MAX_MESSAGES_PER_SESSION) {
      return json({ ok: false, error: "session full" }, 429);
    }
    const ts = Date.now();
    const id = `${ts}-${Math.random().toString(36).slice(2, 8)}`;
    messages.push({ id, from, name, text, ts });
    await kv.put(key, JSON.stringify(messages));

    // Update the sessions index (most recent first).
    let sessions = [];
    try {
      sessions = (await kv.get("chat:sessions", "json")) || [];
    } catch {
      sessions = [];
    }
    if (!Array.isArray(sessions)) sessions = [];
    sessions = sessions.filter((s) => s.sessionId !== sessionId);
    sessions.unshift({
      sessionId,
      name: name || "Visitor",
      lastTs: ts,
      lastFrom: from,
      count: messages.length,
    });
    sessions = sessions.slice(0, MAX_SESSIONS_INDEX);
    await kv.put("chat:sessions", JSON.stringify(sessions));

    return json({ ok: true, id, ts });
  }

  if (request.method === "GET") {
    if (url.searchParams.get("admin") === "1") {
      let sessions = [];
      try {
        sessions = (await kv.get("chat:sessions", "json")) || [];
      } catch {
        sessions = [];
      }
      if (!Array.isArray(sessions)) sessions = [];
      return json({ ok: true, sessions });
    }
    const sessionId = cleanId(url.searchParams.get("session"));
    if (!sessionId) return json({ ok: false, error: "session required" }, 400);
    let messages = [];
    try {
      messages = (await kv.get(`chat:${sessionId}`, "json")) || [];
    } catch {
      messages = [];
    }
    if (!Array.isArray(messages)) messages = [];
    return json({ ok: true, messages });
  }

  return json({ ok: false, error: "method not allowed" }, 405);
}
