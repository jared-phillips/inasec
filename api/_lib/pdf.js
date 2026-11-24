/*
  A very small PDF writer: enough for a one-page invoice and nothing more.

  Why not a library: this is a static-site-plus-functions stack with no build step, every function bundle is
  shipped whole, and the only thing we need to draw is left and right aligned text, a rule and a shaded box.
  The two base-14 fonts below need no embedding, so the whole file is a few hundred lines and no dependency
  that can break a deploy. If invoices ever need logos, tables or wrapping across pages, swap this for pdfkit.

  Coordinates are top-left origin, in points (A4 = 595.28 x 841.89), because that is how a page reads.
*/

// Adobe base-14 character widths (per 1000 units), ASCII 32-126. Needed to right-align money, which is the
// only reason a text layout engine is involved at all.
const W_REG = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const W_BOLD = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];

// WinAnsi has these, but typing them as escapes keeps the file ASCII and the output predictable.
const FOLD = { "—": "-", "–": "-", "’": "'", "‘": "'", "“": '"', "”": '"',
  " ": " ", "…": "...", "×": "x", "•": "-" };

function ascii(s) {
  return String(s === null || s === undefined ? "" : s).replace(/[—–’‘“” …×•]/g, (c) => FOLD[c])
    .replace(/[^\x20-\x7e]/g, "");
}
function esc(s) { return ascii(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)"); }

function widthOf(s, size, bold) {
  const t = ascii(s), table = bold ? W_BOLD : W_REG;
  let w = 0;
  for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i) - 32; w += (c >= 0 && c < table.length ? table[c] : 556); }
  return (w * size) / 1000;
}

// Greedy wrap to a pixel width, so a long note doesn't run off the page.
function wrap(s, size, bold, maxWidth) {
  const words = ascii(s).split(/\s+/).filter(Boolean), lines = [];
  let line = "";
  for (const word of words) {
    const next = line ? line + " " + word : word;
    if (widthOf(next, size, bold) <= maxWidth || !line) line = next;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  return lines;
}

const SIZES = { A4: [595.28, 841.89], Letter: [612, 792] };

function doc(opts = {}) {
  const [pw, ph] = SIZES[opts.size] || SIZES.A4;
  const pages = [];
  let ops = [];
  const start = () => { ops = []; pages.push(ops); };
  start();

  const Y = (y) => ph - y;                       // top-left origin -> PDF's bottom-left
  const col = (c) => {
    if (!c) return null;
    const m = String(c).replace("#", "");
    const n = parseInt(m.length === 3 ? m.replace(/(.)/g, "$1$1") : m, 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  };

  const api = {
    width: pw, height: ph,
    page() { start(); return api; },
    /* Draw text. x is the left edge, or the right edge with align:"right". Returns the y after the last line. */
    text(s, x, y, o = {}) {
      const size = o.size || 10, bold = !!o.bold, lead = o.leading || size * 1.35;
      const lines = o.width ? wrap(s, size, bold, o.width) : [ascii(s)];
      const c = col(o.color);
      lines.forEach((ln, i) => {
        const yy = y + i * lead;
        let xx = x;
        if (o.align === "right") xx = x - widthOf(ln, size, bold);
        if (o.align === "center") xx = x - widthOf(ln, size, bold) / 2;
        ops.push("BT", `/${bold ? "F2" : "F1"} ${size} Tf`, c ? `${c[0].toFixed(3)} ${c[1].toFixed(3)} ${c[2].toFixed(3)} rg` : "0 0 0 rg",
          `1 0 0 1 ${xx.toFixed(2)} ${Y(yy).toFixed(2)} Tm`, `(${esc(ln)}) Tj`, "ET");
      });
      return y + lines.length * lead;
    },
    line(x1, y1, x2, y2, o = {}) {
      const c = col(o.color) || [0.8, 0.82, 0.85];
      ops.push(`${c[0].toFixed(3)} ${c[1].toFixed(3)} ${c[2].toFixed(3)} RG`, `${(o.width || 0.7).toFixed(2)} w`,
        `${x1.toFixed(2)} ${Y(y1).toFixed(2)} m ${x2.toFixed(2)} ${Y(y2).toFixed(2)} l S`);
      return api;
    },
    rect(x, y, w, h, o = {}) {
      const c = col(o.fill) || [0.96, 0.97, 0.98];
      ops.push(`${c[0].toFixed(3)} ${c[1].toFixed(3)} ${c[2].toFixed(3)} rg`, `${x.toFixed(2)} ${Y(y + h).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
      return api;
    },
    measure: (s, size, bold) => widthOf(s, size, bold),
    wrapLines: (s, size, bold, w) => wrap(s, size, bold, w),

    end(meta = {}) {
      const objs = [];
      const add = (body) => { objs.push(body); return objs.length; };     // 1-based object numbers
      const kidIds = [];
      const pagesId = objs.length + 1 + 0;                                 // filled in below
      // Reserve: 1 = Catalog, 2 = Pages, 3 = F1, 4 = F2, then page + content pairs.
      add("<< /Type /Catalog /Pages 2 0 R >>");
      add("PAGES_PLACEHOLDER");
      add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
      add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
      pages.forEach((p) => {
        const stream = p.join("\n");
        const contentId = add(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
        const pageId = add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw.toFixed(2)} ${ph.toFixed(2)}] ` +
          `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`);
        kidIds.push(pageId);
      });
      objs[1] = `<< /Type /Pages /Count ${kidIds.length} /Kids [${kidIds.map((i) => i + " 0 R").join(" ")}] >>`;
      const infoBits = [];
      if (meta.title) infoBits.push(`/Title (${esc(meta.title)})`);
      if (meta.author) infoBits.push(`/Author (${esc(meta.author)})`);
      infoBits.push(`/Producer (InaSec)`);
      if (meta.date) infoBits.push(`/CreationDate (D:${meta.date})`);
      const infoId = add(`<< ${infoBits.join(" ")} >>`);

      let out = "%PDF-1.4\n%âãÏÓ\n";
      const offsets = [];
      objs.forEach((body, i) => {
        offsets[i] = Buffer.byteLength(out, "latin1");
        out += `${i + 1} 0 obj\n${body}\nendobj\n`;
      });
      const xref = Buffer.byteLength(out, "latin1");
      out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
      offsets.forEach((o) => { out += String(o).padStart(10, "0") + " 00000 n \n"; });
      out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
      void pagesId;
      return Buffer.from(out, "latin1");
    },
  };
  return api;
}

module.exports = { doc, widthOf, wrap, ascii };
