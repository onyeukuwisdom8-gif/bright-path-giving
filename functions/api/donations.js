/* Bright Path Giving — donation records API.
   Pages Function. Uses the same KV namespace as the chat API,
   bound as CHAT_KV on the bright-path-giving Pages project.

   POST /api/donations
     body: { ref, amount, method, frequency?, name?, email?, note?,
             tx_ref?, transaction_id?, date? }
     Stores one donation record (key donation:<ref>) with status
     "pending" and updates the donations:index list (most recent
     first). Returns { ok: true, ref, status: "pending" }.
     Called by the donation flow after a card payment succeeds or
     after a crypto / bank transfer is confirmed. Fire-and-forget:
     the flow never waits on it and never fails the donor if the
     server is unavailable. No email is sent here — the donor only
     receives a receipt after the company approves the payment
     (see the approve action below).
   POST /api/donations  { action: "approve", ref }
     Called by the admin panel's Pending payments section. Loads the
     record, sets status to "approved", updates the index, and only
     then sends the donor their receipt email via Resend (when
     RESEND_API_KEY is set). Approving a payment that is already
     approved does nothing and does NOT send a second email.
     Returns { ok: true, ref, status: "approved" }.
     Records created before this approval flow existed have no
     status field; they are treated as already approved, because
     their receipt was sent automatically under the old flow.
   GET /api/donations?admin=1
     Returns { donations: [ { ref, amount, method, frequency, name,
     email, note, tx_ref, transaction_id, date, status,
     approved_at } ] } most-recent first, for the admin panel's
     Donation record list and Pending payments section.
*/

const MAX_RECORDS_INDEX = 500;

/* Automatic email receipt (Resend). Set RESEND_API_KEY on the Pages
   project and verify the sender domain in Resend first. If the key is
   not set, receipts are skipped and the donation still records. */
const RESEND_API = "https://api.resend.com/emails";

function money(n) {
  return "$" + Number(n || 0).toFixed(2);
}

function receiptHtml(record) {
  const name = record.name || "Friend";
  const freq = record.frequency === "monthly" ? "Monthly gift" : "One-time gift";
  const date = record.date ? new Date(record.date).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }) : "";
  return (
    "<div style=\"font-family:Georgia,serif;color:#1c2b21;max-width:560px;margin:0 auto;padding:24px\">" +
    "<h1 style=\"font-size:26px;margin:0 0 8px\">Thank you, " + escapeHtml(name) + ".</h1>" +
    "<p style=\"font-size:16px;line-height:1.6\">Your gift to Bright Path Giving means the world to the children and families we care for. Here is your receipt.</p>" +
    "<table style=\"width:100%;border-collapse:collapse;margin:20px 0;font-size:15px\">" +
    "<tr><td style=\"padding:8px 0;border-bottom:1px solid #e5e0d5;color:#5c6b5f\">Amount</td><td style=\"padding:8px 0;border-bottom:1px solid #e5e0d5;text-align:right\"><strong>" + money(record.amount) + (record.frequency === "monthly" ? " / month" : "") + "</strong></td></tr>" +
    "<tr><td style=\"padding:8px 0;border-bottom:1px solid #e5e0d5;color:#5c6b5f\">Type</td><td style=\"padding:8px 0;border-bottom:1px solid #e5e0d5;text-align:right\">" + escapeHtml(freq) + "</td></tr>" +
    "<tr><td style=\"padding:8px 0;border-bottom:1px solid #e5e0d5;color:#5c6b5f\">Payment method</td><td style=\"padding:8px 0;border-bottom:1px solid #e5e0d5;text-align:right\">" + escapeHtml(record.method) + "</td></tr>" +
    "<tr><td style=\"padding:8px 0;border-bottom:1px solid #e5e0d5;color:#5c6b5f\">Reference</td><td style=\"padding:8px 0;border-bottom:1px solid #e5e0d5;text-align:right\">" + escapeHtml(record.ref) + "</td></tr>" +
    "<tr><td style=\"padding:8px 0;border-bottom:1px solid #e5e0d5;color:#5c6b5f\">Date</td><td style=\"padding:8px 0;border-bottom:1px solid #e5e0d5;text-align:right\">" + escapeHtml(date) + "</td></tr>" +
    "</table>" +
    "<p style=\"font-size:15px;line-height:1.6\">If anything looks wrong, or you would like to change or cancel a monthly gift, just reply to this email and we will put it right.</p>" +
    "<p style=\"font-size:15px;line-height:1.6\">With gratitude,<br><strong>Bright Path Giving</strong><br><a href=\"https://www.brightpathgiving.site\" style=\"color:#173d2b\">www.brightpathgiving.site</a></p>" +
    "</div>"
  );
}

function receiptText(record) {
  const name = record.name || "Friend";
  const freq = record.frequency === "monthly" ? "Monthly gift" : "One-time gift";
  const date = record.date ? new Date(record.date).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }) : "";
  return (
    "Thank you, " + name + ".\n\n" +
    "Your gift to Bright Path Giving means the world to the children and families we care for. Here is your receipt.\n\n" +
    "Amount: " + money(record.amount) + (record.frequency === "monthly" ? " / month" : "") + "\n" +
    "Type: " + freq + "\n" +
    "Payment method: " + record.method + "\n" +
    "Reference: " + record.ref + "\n" +
    "Date: " + date + "\n\n" +
    "If anything looks wrong, or you would like to change or cancel a monthly gift, just reply to this email and we will put it right.\n\n" +
    "With gratitude,\nBright Path Giving\nhttps://www.brightpathgiving.site"
  );
}

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function sendReceiptEmail(env, record) {
  const apiKey = env.RESEND_API_KEY;
  if (!apiKey || !record.email) return;
  const from = env.RESEND_FROM || "Bright Path Giving <donations@brightpathgiving.site>";
  try {
    const res = await fetch(RESEND_API, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + apiKey,
      },
      body: JSON.stringify({
        from,
        to: record.email,
        subject: "Thank you for your gift to Bright Path Giving",
        html: receiptHtml(record),
        text: receiptText(record),
      }),
    });
    if (!res.ok) {
      // Receipt failed; the donation itself is already recorded.
      console.error("receipt email failed", res.status);
    }
  } catch (e) {
    console.error("receipt email error", e);
  }
}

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

    /* --- Approve a pending payment (admin panel) --- */
    if (body.action === "approve") {
      const ref = cleanRef(body.ref);
      if (!ref) return json({ ok: false, error: "ref required" }, 400);
      let record = null;
      try {
        record = await kv.get(`donation:${ref}`, "json");
      } catch {
        record = null;
      }
      if (!record) return json({ ok: false, error: "donation not found" }, 404);
      // Already approved (or created before this flow, so its receipt
      // was already sent): do nothing and never send a second email.
      if (!record.status || record.status === "approved") {
        return json({ ok: true, ref, status: "approved", already: true });
      }
      record.status = "approved";
      record.approved_at = new Date().toISOString();
      await kv.put(`donation:${ref}`, JSON.stringify(record));
      // Update the index entry so the admin list shows the new status.
      let index = [];
      try {
        index = (await kv.get("donations:index", "json")) || [];
      } catch {
        index = [];
      }
      if (!Array.isArray(index)) index = [];
      index = index.map((r) => (r && r.ref === ref ? record : r));
      await kv.put("donations:index", JSON.stringify(index));
      // Only now, after the company has approved, send the donor
      // their confirmation email.
      if (context.waitUntil) {
        context.waitUntil(sendReceiptEmail(env, record));
      } else {
        await sendReceiptEmail(env, record);
      }
      return json({ ok: true, ref, status: "approved" });
    }

    /* --- Record a new donation (always pending) --- */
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
      status: "pending",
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

    // No email here. The receipt is sent only when the company
    // approves this payment from the admin panel (see above).
    return json({ ok: true, ref, status: "pending" });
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
