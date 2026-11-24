/*
  Invoices and statements, as PDFs, generated on demand from what already happened on the job.

  Three documents, all from the same data:

    customer   The tax invoice for the job: the tradie's call-out (supplied by them, collected by us) and our
               booking fee (supplied by us), what the card was charged, and any return-visit credit. Repair
               work is named but never charged -- the customer pays the tradie for that directly, and the
               document says so, because a customer who sees one total and pays two of them has been misled.
    tradie     The same job from the tradie's side: what the customer paid, our share, what we transferred and
               when. One of these per job is what a sole trader needs in front of them at BAS time.
    period     Every job in a date range on one page, with the totals. A BAS quarter in a single PDF.

  GST is only ever shown where we know the supplier is registered: a tradie's registration comes from the ABR
  lookup (tradies.gst_registered), ours from config company.gstRegistered. When we don't know, no GST line is
  printed -- most sole traders under the threshold aren't registered, and inventing a line would be worse than
  leaving it out. A document can't call itself a tax invoice without the issuer's ABN, so until config
  company.abn is filled in these come out headed "Receipt" with a line saying as much.
*/
const db = require("./db");
const R = require("./rules");
const J = require("./jobs");
const pdf = require("./pdf");

const num = db.num;
// A negative line reads "-$57.00", never "$-57.00".
const money = (n) => (Number(n || 0) < 0 ? "-$" + Math.abs(Number(n)).toFixed(2) : "$" + Number(n || 0).toFixed(2));
const gstOf = (n) => R.round2(Number(n || 0) / 11);
const INK = "#11151a", MUTED = "#5b6670", RULE = "#d8dde3";

function sydney(d, withTime) {
  if (!d) return "";
  const o = { timeZone: "Australia/Sydney", day: "numeric", month: "short", year: "numeric" };
  if (withTime) { o.hour = "numeric"; o.minute = "2-digit"; }
  return new Date(d).toLocaleString("en-AU", o).replace(",", "");
}
const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z").replace("T", "");

// Everything either document needs about one job, read once.
async function jobData(jobId) {
  const job = await db.one("select * from jobs where id = $1", [jobId]);
  if (!job) return null;
  const tradie = job.tradie_id ? await db.one("select * from tradies where id = $1", [job.tradie_id]) : null;
  const offer = job.offer_id ? await db.one("select * from offers where id = $1", [job.offer_id]) : null;
  const pay = await db.one(`select * from payments where job_id = $1 and kind = 'call_out' order by created_at desc limit 1`, [jobId]);
  const payouts = await db.q("select * from payouts where job_id = $1 order by created_at", [jobId]);
  const customer = await db.one("select * from users where id = $1", [job.customer_id]);
  return { job, tradie, offer, pay, payouts, customer };
}

// The lines on the customer's invoice, in the order they're read.
function customerLines(d) {
  const { job, offer } = d;
  const out = [];
  const band = offer ? J.bandLabel(offer.tier) : "";
  if (job.cancel_fee) {
    out.push({ what: "Cancellation fee", note: job.cancel_reason || "Cancelled after your tradie set off", amount: num(job.cancel_fee), gstable: false });
  } else {
    out.push({
      what: "Emergency call-out" + (band ? " (" + band + ")" : ""),
      note: (job.issue || "") + (job.arrived_at ? ", attended " + sydney(job.arrived_at, true) : ""),
      amount: num(job.call_out), gstable: "tradie",
    });
    out.push({ what: "InaSec booking fee", note: "Dispatch, payment and support", amount: num(job.booking_fee), gstable: "us" });
    if (num(job.credit)) out.push({ what: "Return-visit credit", note: "From job " + (job.reattempt_of || ""), amount: -num(job.credit), gstable: false });
  }
  return out;
}

/* ---------------------------------------------------------------- shared furniture */

function header(doc, d, title, subtitle) {
  const C = R.C(), co = C.company || {};
  let y = 54;
  doc.text(C.brand || "InaSec", 42, y, { size: 17, bold: true, color: INK });
  const idLine = [co.legalName || null, co.abn ? "ABN " + co.abn : null, co.acn ? "ACN " + co.acn : null].filter(Boolean).join("  ·  ");
  doc.text(idLine || "Company details to be confirmed", 42, y + 20, { size: 8.5, color: MUTED });
  doc.text([co.email || "", C.domain || ""].filter(Boolean).join("  ·  "), 42, y + 32, { size: 8.5, color: MUTED });
  doc.text(title, 553, y, { size: 17, bold: true, align: "right", color: INK });
  doc.text(subtitle, 553, y + 20, { size: 9, align: "right", color: MUTED });
  y += 52;
  doc.line(42, y, 553, y, { color: RULE });
  return y + 22;
}

function footer(doc, note) {
  doc.line(42, 790, 553, 790, { color: RULE });
  doc.text(note, 42, 800, { size: 7.6, color: MUTED, width: 511 });
}

// Two columns of label/value, the way an invoice reads.
function facts(doc, y, left, right) {
  const draw = (pairs, x) => {
    let yy = y;
    pairs.filter(Boolean).forEach(([k, v]) => {
      doc.text(k, x, yy, { size: 8, color: MUTED });
      yy = doc.text(String(v === null || v === undefined || v === "" ? "—" : v), x, yy + 10, { size: 9.5, color: INK, width: 230 }) + 6;
    });
    return yy;
  };
  return Math.max(draw(left, 42), draw(right, 320));
}

function table(doc, y, lines) {
  doc.text("Description", 42, y, { size: 8, bold: true, color: MUTED });
  doc.text("Amount", 553, y, { size: 8, bold: true, align: "right", color: MUTED });
  y += 12;
  doc.line(42, y, 553, y, { color: RULE });
  y += 14;
  lines.forEach((l) => {
    const after = doc.text(l.what, 42, y, { size: 10, color: INK, width: 400 });
    doc.text(money(l.amount), 553, y, { size: 10, align: "right", color: INK });
    y = after;
    if (l.note) y = doc.text(l.note, 42, y + 1, { size: 8.4, color: MUTED, width: 400 });
    y += 10;
  });
  doc.line(42, y, 553, y, { color: RULE });
  return y + 6;
}

function totalBox(doc, y, label, amount, extra) {
  doc.rect(42, y, 511, extra ? 46 : 34, { fill: "#f3f5f8" });
  doc.text(label, 54, y + 13, { size: 11, bold: true, color: INK });
  doc.text(money(amount), 541, y + 13, { size: 12, bold: true, align: "right", color: INK });
  if (extra) doc.text(extra, 54, y + 30, { size: 8.2, color: MUTED });
  return y + (extra ? 46 : 34) + 18;
}

/* ---------------------------------------------------------------- the customer's invoice */

function customerPdf(d) {
  const C = R.C(), co = C.company || {};
  const { job, tradie, pay } = d;
  const taxInvoice = !!co.abn;
  const doc = pdf.doc();
  let y = header(doc, d, taxInvoice ? "Tax invoice" : "Receipt", job.id);

  y = facts(doc, y, [
    ["Billed to", [job.customer_name || (d.customer && d.customer.first_name) || "Customer", job.address].filter(Boolean).join("\n") === "" ? null : (job.customer_name || (d.customer && d.customer.first_name) || "Customer")],
    ["Service address", job.address],
    ["Date of supply", sydney(job.arrived_at || job.completed_at || job.booked_at || job.created_at)],
  ], [
    ["Call-out supplied by", tradie ? tradie.business_name + (tradie.abn ? "\nABN " + tradie.abn : "") + (tradie.licence_number ? "\nLicence " + tradie.licence_number : "") : "—"],
    ["Collected by", (co.legalName || C.brand) + " as agent for your tradie"],
    ["Payment", pay && pay.status === "captured" ? "Card, " + sydney(pay.updated_at || pay.created_at) : pay ? "Card authorisation (" + pay.status + ")" : "—"],
  ]);

  const lines = customerLines(d);
  y = table(doc, y + 14, lines);

  const charged = pay && num(pay.amount_captured) ? num(pay.amount_captured) : lines.reduce((a, l) => a + Number(l.amount), 0);
  const refunded = pay ? num(pay.amount_refunded) : 0;

  // GST, component by component, and only where we know the supplier is registered.
  const gstLines = [];
  if (tradie && tradie.gst_registered && !job.cancel_fee && num(job.call_out)) gstLines.push("call-out " + money(gstOf(job.call_out)));
  if (co.gstRegistered && num(job.booking_fee) && !job.cancel_fee) gstLines.push("booking fee " + money(gstOf(job.booking_fee)));
  const gstNote = gstLines.length ? "Includes GST: " + gstLines.join(", ") + "." : null;

  y = totalBox(doc, y + 8, refunded ? "Paid, less refunds" : "Total paid", R.round2(charged - refunded), gstNote);

  if (job.repair_at) {
    doc.rect(42, y, 511, 50, { fill: "#fff8e8" });
    doc.text("Repair work is not on this invoice", 54, y + 12, { size: 9.5, bold: true, color: INK });
    doc.text((num(job.repair_agreed) ? "Your tradie recorded " + money(job.repair_agreed) + " for the repair itself. " : "Your tradie recorded a note about the repair itself. ") +
      "InaSec doesn't charge or collect that — you pay your tradie directly, so ask them for their own invoice for it." +
      (job.repair_note ? " Their note: " + job.repair_note : ""), 54, y + 26, { size: 8.4, color: MUTED, width: 487 });
    y += 62;
  }

  footer(doc, [
    taxInvoice ? null : "This is a receipt, not a tax invoice: our company ABN isn't recorded against this document yet.",
    (C.invoices || {}).terms || null,
    "Questions about this invoice: " + (co.email || (C.privacy || {}).contact || "") + (C.supportPhone ? " or " + C.supportPhone : "") + ".",
  ].filter(Boolean).join(" "));

  return doc.end({ title: (taxInvoice ? "Tax invoice " : "Receipt ") + job.id, author: C.brand, date: stamp() });
}

/* ---------------------------------------------------------------- the tradie's statement */

function tradiePdf(d) {
  const C = R.C(), co = C.company || {};
  const { job, tradie, offer, pay, payouts } = d;
  const callOut = payouts.find((p) => p.kind === "call_out") || payouts[0] || null;
  const doc = pdf.doc();
  let y = header(doc, d, "Job statement", job.id);

  y = facts(doc, y, [
    ["For", tradie ? tradie.business_name + (tradie.abn ? "\nABN " + tradie.abn : "") : "—"],
    ["Job", (job.issue || "") + "\n" + J.suburb(job.address, job.postcode)],
    ["Attended", sydney(job.arrived_at, true) || "—"],
  ], [
    ["Arrival band", offer ? J.bandLabel(offer.tier) || offer.eta_min + " min" : "—"],
    ["Completed", sydney(job.completed_at, true) || "—"],
    ["Payout", callOut ? callOut.status + (callOut.released_at ? ", " + sydney(callOut.released_at) : callOut.release_after ? ", due " + sydney(callOut.release_after) : "") : "—"],
  ]);

  const gross = callOut ? num(callOut.gross) : num(job.call_out);
  const fee = callOut ? num(callOut.platform_fee) : null;
  const net = callOut ? num(callOut.amount) : null;
  const lines = [
    { what: "Call-out collected from the customer", note: "Charged " + (pay ? money(num(pay.amount_captured)) : money(R.total(job.call_out))) + " in total, including the " + money(job.booking_fee) + " InaSec booking fee paid by the customer", amount: gross },
  ];
  if (fee !== null) lines.push({ what: "InaSec service fee" + (job.platform_pct ? " (" + Math.round(Number(job.platform_pct) * 100) + "% of the call-out)" : ""), note: co.gstRegistered ? "Includes GST of " + money(gstOf(fee)) : "Our fee for dispatch, payment handling and support", amount: -fee });
  y = table(doc, y + 14, lines);

  const paidNote = [];
  if (tradie && tradie.gst_registered && net !== null) paidNote.push("Your call-out includes GST of " + money(gstOf(gross)) + ".");
  if (co.gstRegistered && fee !== null) paidNote.push("GST on our service fee: " + money(gstOf(fee)) + ".");
  if (callOut && callOut.status === "forfeited") paidNote.push("Forfeited: " + (callOut.note || "arrived outside the band you offered") + ".");
  if (callOut && callOut.stripe_transfer_id) paidNote.push("Stripe transfer " + callOut.stripe_transfer_id + ".");
  y = totalBox(doc, y + 8, net === null ? "Due to you" : callOut && callOut.released_at ? "Paid to you" : "Due to you", net === null ? R.split(job.call_out, job.platform_pct).amount : net, paidNote.join(" ") || null);

  if (job.repair_at) {
    y = doc.text("Repair work on this job: " + (num(job.repair_agreed) ? money(job.repair_agreed) : "no price recorded") +
      (job.repair_note ? " — " + job.repair_note : "") +
      ". Paid to you directly by the customer, so it is not part of this statement and you invoice it yourself.",
      42, y, { size: 8.6, color: MUTED, width: 511 }) + 10;
  }

  footer(doc, "A record of one job, for your own books. It isn't a tax invoice from you to the customer, and it isn't tax advice — your accountant will tell you how to treat the service fee. " +
    (tradie && tradie.gst_registered === null ? "We don't have your GST registration recorded, so no GST is broken out above." : ""));
  return doc.end({ title: "Job statement " + job.id, author: C.brand, date: stamp() });
}

/* ---------------------------------------------------------------- a period statement, for BAS */

async function periodData(tradieId, from, to) {
  const jobs = await db.q(`select j.*, p.amount as paid_amount, p.amount_captured, o.tier,
      po.gross, po.platform_fee, po.amount as net, po.status as payout_status, po.released_at
    from jobs j
    left join payments p on p.job_id = j.id and p.kind = 'call_out'
    left join offers o on o.id = j.offer_id
    left join payouts po on po.job_id = j.id and po.kind = 'call_out'
    where j.tradie_id = $1 and j.completed_at >= $2 and j.completed_at < ($3::date + 1)
    order by j.completed_at`, [tradieId, from, to]);
  const tradie = await db.one("select * from tradies where id = $1", [tradieId]);
  return { tradie, jobs };
}

function periodPdf({ tradie, jobs }, from, to) {
  const C = R.C(), co = C.company || {};
  const doc = pdf.doc();
  let y = header(doc, {}, "Statement", sydney(from) + " to " + sydney(to));
  y = facts(doc, y, [["For", tradie ? tradie.business_name + (tradie.abn ? "\nABN " + tradie.abn : "") : "—"]],
    [["Jobs completed", jobs.length]]);
  y += 14;

  const sum = jobs.reduce((a, j) => ({
    gross: a.gross + (num(j.gross) || num(j.call_out) || 0),
    fee: a.fee + (num(j.platform_fee) || 0),
    net: a.net + (num(j.net) || 0),
    repair: a.repair + (num(j.repair_agreed) || 0),
  }), { gross: 0, fee: 0, net: 0, repair: 0 });

  const cols = [[42, "Date", "left"], [110, "Job", "left"], [178, "Suburb", "left"], [330, "Call-out", "right"], [420, "Our fee", "right"], [510, "To you", "right"]];
  const head = () => {
    cols.forEach(([x, label, align]) => doc.text(label, align === "right" ? x + 43 : x, y, { size: 8, bold: true, color: MUTED, align }));
    y += 12; doc.line(42, y, 553, y, { color: RULE }); y += 12;
  };
  head();
  jobs.forEach((j) => {
    if (y > 740) { doc.page(); y = header(doc, {}, "Statement", sydney(from) + " to " + sydney(to)) + 10; head(); }
    doc.text(sydney(j.completed_at), 42, y, { size: 8.6 });
    doc.text(j.id, 110, y, { size: 8.6 });
    doc.text(J.suburb(j.address, j.postcode), 178, y, { size: 8.6, width: 145 });
    doc.text(money(num(j.gross) || num(j.call_out)), 373, y, { size: 8.6, align: "right" });
    doc.text(money(num(j.platform_fee)), 463, y, { size: 8.6, align: "right" });
    doc.text(money(num(j.net)), 553, y, { size: 8.6, align: "right" });
    y += 14;
  });
  doc.line(42, y, 553, y, { color: RULE });
  y += 10;
  const note = [];
  if (tradie && tradie.gst_registered) note.push("Your call-outs include GST of " + money(gstOf(sum.gross)) + ".");
  if (co.gstRegistered) note.push("GST on our fees: " + money(gstOf(sum.fee)) + ".");
  if (sum.repair) note.push("Repair work recorded on these jobs and paid to you directly: " + money(sum.repair) + " (not collected by us, not included above).");
  y = totalBox(doc, y + 4, "Paid or due to you", R.round2(sum.net), note.join(" ") || null);
  doc.text("Call-outs collected " + money(sum.gross) + "  ·  InaSec fees " + money(sum.fee), 42, y, { size: 8.6, color: MUTED });

  footer(doc, "Completed jobs in this period. For your own books; not tax advice. Repair work you were paid directly for is not included.");
  return doc.end({ title: "InaSec statement " + sydney(from) + " to " + sydney(to), author: C.brand, date: stamp() });
}

/* ---------------------------------------------------------------- what the routes call */

const ready = (job) => ["arrived", "completed", "confirmed", "disputed"].includes(job.status) || !!job.cancel_fee;

async function forCustomer(jobId) {
  const d = await jobData(jobId);
  if (!d) return null;
  if (!ready(d.job)) return { notYet: true };
  return { buffer: customerPdf(d), filename: (R.C().company || {}).abn ? `InaSec-tax-invoice-${jobId}.pdf` : `InaSec-receipt-${jobId}.pdf` };
}

async function forTradie(jobId) {
  const d = await jobData(jobId);
  if (!d) return null;
  if (!ready(d.job)) return { notYet: true };
  return { buffer: tradiePdf(d), filename: `InaSec-statement-${jobId}.pdf` };
}

async function forPeriod(tradieId, from, to) {
  const d = await periodData(tradieId, from, to);
  return { buffer: periodPdf(d, from, to), filename: `InaSec-statement-${from}-to-${to}.pdf`, jobs: d.jobs.length };
}

module.exports = { forCustomer, forTradie, forPeriod, jobData, customerPdf, tradiePdf, periodPdf, periodData, ready };
