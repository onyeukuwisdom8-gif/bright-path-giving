/* Bright Path Giving — donation records API.
   Pages Function. Uses the same KV namespace as the chat API,
   bound as CHAT_KV on the bright-path-giving Pages project.

   POST /api/donations
     body: { ref, amount, method, frequency?, name?, email?, note?,
             tx_ref?, transaction_id?, date? }
     Stores one donation record (key donation:<ref>) and updates the
     donations:index list (most recent first). Returns { ok: true, ref }.
     Called by the donation flow after a card payment succeeds or after
     a crypto / bank transfer is confirmed. Fire-and-forget: the flow
     never waits on it and never fails the donor if it is unavailable.
   GET /api/donations?admin=1
     Returns { donations: [ { ref, amount, method, frequency, name,
     email, note, tx_ref, transaction_id, date } ] } most-recent first,
     for the admin panel's Donation record list.
*/

const MAX_RECORDS_INDEX = 500;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function cleanText(s, max) {
  return String(s || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function cleanRef(s) {
  return String(s || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
}

export async function onRequest(context) {
  const { request, env } = context;
  const kv = env.CHAT_KV;
  if (!kv) {
    return json({ ok: false, error: "donation storage not configured" }, 503);
  }

  const url = new URL(request.url);

  if (request.method === "POST") {
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ ok: false, error: "invalid json" }, 400);
    }
    const ref = cleanRef(body.ref);
    const amount = Number(body.amount);
    const method = cleanText(body.method, 40);
    if (!ref) return json({ ok: false, error: "ref required" }, 400);
    if (!isFinite(amount) || amount <= 0) return json({ ok: false, error: "amount required" }, 400);
    if (!method) return json({ ok: false, error: "method required" }, 400);

    const record = {
      ref,
      amount,
      method,
      frequency: body.frequency === "monthly" ? "monthly" : "one-time",
      name: cleanText(body.name, 80),
      email: cleanText(body.email, 120),
      note: cleanText(body.note, 300),
      tx_ref: cleanRef(body.tx_ref),
      transaction_id: cleanText(body.transaction_id, 80),
      date: cleanText(body.date, 40) || new Date().toISOString(),
    };

    await kv.put(`donation:${ref}`, JSON.stringify(record));

    // Update the index (most recent first, deduped by ref).
    let index = [];
    try {
      index = (await kv.get("donations:index", "json")) || [];
    } catch {
      index = [];
    }
    if (!Array.isArray(index)) index = [];
    index = index.filter((r) => r && r.ref !== ref);
    index.unshift(record);
    index = index.slice(0, MAX_RECORDS_INDEX);
    await kv.put("donations:index", JSON.stringify(index));

    return json({ ok: true, ref });
  }

  if (request.method === "GET") {
    if (url.searchParams.get("admin") === "1") {
      let index = [];
      try {
        index = (await kv.get("donations:index", "json")) || [];
      } catch {
        index = [];
      }
      if (!Array.isArray(index)) index = [];
      return json({ ok: true, donations: index });
    }
    return json({ ok: false, error: "admin=1 required" }, 400);
  }

  return json({ ok: false, error: "method not allowed" }, 405);
}
