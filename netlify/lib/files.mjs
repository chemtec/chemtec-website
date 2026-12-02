// Chemtec customer portal: customer documents (9 Oct 2026, Alex: "we are just uploading documents... to each user
// account"). Two types: a report (a Field Service Report, a boiler report, a test sheet) and an invoice (a PDF, a
// courtesy copy only: no balances, no statements, no QuickBooks).
// v1.2 (22 Oct 2026): the report type is still STORED as "test-sheet" (records already written keep working); only
// what people read changed: the label says Report and the file name says report. Each document belongs to ONE customer login. Only an admin uploads or
// deletes (from the admin page they already have); a customer sees and opens only their own. No new role, no new login.
//
//   the store   Netlify Blobs, store "portal-files" (site wide, strong consistency). Never served publicly: only the
//               portal's own functions read it, and only after checking the session.
//                 doc/<owner>/<id>        the record (JSON): type, date, title, size, who uploaded it and when, opens
//                 pdf/<owner>/<id>        the file itself (the key name stays "pdf/" for every kind, so nothing moves)
//                 rate/<what>-<username>  recent times only, for the upload and open limits
//               owner = the customer's login key (their account number in lowercase, as in "portal-users")
//               ownerSince = that login's createdAt, so an account number deleted and added again later never
//               sees the earlier customer's documents (they are hidden from the new login and cleaned up on delete)
//               id    = 32 random hex characters (128 bits from node:crypto), so an address cannot be guessed
//   the rules   PDF, JPG or PNG (v1.2.1, 2 Dec 2026, Alex: "we also need jpg as well"; some reports are photos). The
//               kind is decided by the file's first bytes (its magic bytes), never by its name or the browser's type
//               alone: %PDF- is a PDF, FF D8 FF is a JPG, 89 50 4E 47 0D 0A 1A 0A is a PNG. The browser's type must
//               still be one of the three and the same family as the bytes (a PDF sent as a PDF, a picture as a
//               picture), and the record stores the REAL type found in the bytes. A picture must also be readable:
//               at least 100 bytes, a real size in its header (a JPG's frame header, a PNG's IHDR), and at most
//               12,000 px a side and 50 megapixels, so no file can crash a customer's browser tab. Anything else is
//               refused. A JPG or PNG over 4 MB is made smaller in the admin's browser before it is sent, and a JPG
//               that carries camera details (location, time, phone) is saved again without them (the server
//               never resizes). At most 4 MB (Netlify Functions
//               buffer at most 6 MB per request and per answer, and base64 adds about a third, so about 4.5 MB of
//               real file fits; 4 MB keeps a margin). Uploads: 60 an hour per admin. Opens: 120 every 10 minutes per login.
//   the portal never sends email: after an upload the admin page offers Copy notice email (../lib/email-templates.mjs).
//
// Built by Apex Solved for Chemtec Products Company, 9 Oct 2026. v1.2.1 (JPG and PNG uploads), 2 Dec 2026.

import { randomBytes, createHash } from "node:crypto";
import { getStore } from "@netlify/blobs";
import { USERNAME_RE } from "./session.mjs";

export const FILES_STORE = "portal-files";
export const MAX_FILE_BYTES = 4 * 1024 * 1024; // 4 MB: Netlify buffers 6 MB and base64 adds about a third
export const MAX_FILE_LABEL = "4 MB";
// v1.2.1 (2 Dec 2026): the kinds a document can be. The key is the content type stored on the record and sent back.
export const KINDS = {
  "application/pdf": { label: "PDF", ext: "pdf" },
  "image/jpeg": { label: "JPG", ext: "jpg" },
  "image/png": { label: "PNG", ext: "png" },
};
// the browser's own type must be one of these (it never decides the kind: the bytes do)
export const DECLARED_TYPES = new Set(["application/pdf", "image/jpeg", "image/jpg", "image/pjpeg", "image/png"]);
export const WRONG_KIND = "Upload a PDF, JPG or PNG file.";
// v1.2.1 (2 Dec 2026, after the review): a picture must be readable and of a size a browser can show
export const BAD_IMAGE = "That picture could not be read. Open it, save it again as a JPG or PNG, then upload it.";
export const HUGE_IMAGE = "That picture is too large to show on a screen. Save it smaller (under 12,000 pixels a side), then upload it.";
export const MIN_IMAGE_BYTES = 100;
export const MAX_IMAGE_SIDE = 12000;
export const MAX_IMAGE_PIXELS = 50 * 1000 * 1000;
export const MAX_BODY_BYTES = MAX_FILE_BYTES + 64 * 1024; // the file plus the form fields and the multipart wrapping
// the stored type key: its label (what people read)
export const TYPES = { "test-sheet": "Report", invoice: "Invoice" };
// the stored type key: the word in the file name a browser shows or saves
const FILE_WORDS = { "test-sheet": "report", invoice: "invoice" };
export const ID_RE = /^[a-f0-9]{32}$/;
export const TITLE_MAX = 120;
export const UPLOADS_PER_HOUR = 60;
export const OPENS_PER_WINDOW = 120;
export const OPEN_WINDOW_MS = 10 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function filesStore() {
  return getStore({ name: FILES_STORE, consistency: "strong" });
}

/** A new document id: 128 random bits as 32 lowercase hex characters. */
export function newId() {
  return randomBytes(16).toString("hex");
}

/** The owner part of a key: a stored login key (lowercase), or null. */
export function cleanOwner(raw) {
  const o = String(raw ?? "").trim().toLowerCase();
  return USERNAME_RE.test(o) ? o : null;
}

export const docKey = (owner, id) => `doc/${owner}/${id}`;
export const pdfKey = (owner, id) => `pdf/${owner}/${id}`;

/** True when these bytes start with the PDF header %PDF- (the magic bytes). */
export function isPdf(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  return b.length > 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d;
}

/** True when these bytes start with the JPEG marker FF D8 FF. */
export function isJpeg(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** True when these bytes start with the 8 byte PNG signature 89 50 4E 47 0D 0A 1A 0A. */
export function isPng(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  return b.length > 8 && PNG_SIGNATURE.every((x, i) => b[i] === x);
}

/** The real content type of these bytes, from their magic bytes only: application/pdf, image/jpeg, image/png, or null. */
export function detectKind(bytes) {
  if (isPdf(bytes)) return "application/pdf";
  if (isJpeg(bytes)) return "image/jpeg";
  if (isPng(bytes)) return "image/png";
  return null;
}

/** True when the browser's own type is the same family as the kind found in the bytes: a PDF sent as a PDF, a JPG or
 * PNG sent as a picture (a JPG named .png is fine: it is stored and served as what it really is). */
export function declaredMatches(declared, contentType) {
  const d = String(declared || "").toLowerCase();
  if (!DECLARED_TYPES.has(d) || !contentType) return false;
  return (d === "application/pdf") === (contentType === "application/pdf");
}

/** The width and height in a JPG's frame header (SOF0 to SOF15, not C4, C8 or CC), walking the segments from the
 * start; null when there is none before the image data, or the file is broken. */
export function jpegSize(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (!isJpeg(b)) return null;
  let i = 2;
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) { i += 1; continue; } // a fill byte
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; } // markers with no length
    if (m === 0xd9 || m === 0xda) return null; // the end, or the image data, before any frame header
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2) return null;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (len < 7 || i + 8 >= b.length) return null;
      const height = (b[i + 5] << 8) | b[i + 6];
      const width = (b[i + 7] << 8) | b[i + 8];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += 2 + len;
  }
  return null;
}

/** The width and height in a PNG's IHDR chunk (it must come first, right after the signature), or null. */
export function pngSize(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (!isPng(b) || b.length < 33) return null;
  const u32 = (o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  if (u32(8) !== 13 || b[12] !== 0x49 || b[13] !== 0x48 || b[14] !== 0x44 || b[15] !== 0x52) return null;
  const width = u32(16);
  const height = u32(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** A picture's check before it is stored: { ok: true, width, height } or { ok: false, error } in plain words.
 * PDFs are not checked here (their rules are unchanged since v1.1). */
export function imageCheck(bytes, contentType) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (b.length < MIN_IMAGE_BYTES) return { ok: false, error: BAD_IMAGE };
  const size = contentType === "image/jpeg" ? jpegSize(b) : contentType === "image/png" ? pngSize(b) : null;
  if (!size) return { ok: false, error: BAD_IMAGE };
  if (size.width > MAX_IMAGE_SIDE || size.height > MAX_IMAGE_SIDE || size.width * size.height > MAX_IMAGE_PIXELS) return { ok: false, error: HUGE_IMAGE };
  return { ok: true, width: size.width, height: size.height };
}

/** A stored record's content type. Records written before v1.2.1 have none or application/pdf: they are PDFs. */
export function recordType(rec) {
  const t = rec && typeof rec.contentType === "string" ? rec.contentType : "";
  return Object.prototype.hasOwnProperty.call(KINDS, t) ? t : "application/pdf";
}

/** "PDF", "JPG" or "PNG", for the lists. */
export function kindLabel(contentType) {
  return (KINDS[contentType] || KINDS["application/pdf"]).label;
}

/** A document type ("test-sheet", shown as Report, or "invoice"), or null. */
export function cleanType(raw) {
  const t = String(raw ?? "").trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(TYPES, t) ? t : null;
}

/** A real calendar date as YYYY-MM-DD, from 1982 (the year Chemtec started) to next year, or null. */
export function cleanDate(raw, now = new Date()) {
  const s = String(raw ?? "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  if (y < 1982 || y > now.getUTCFullYear() + 1) return null;
  return s;
}

/** "2026-10-09" as "October 9, 2026" (fixed English month names, so every server and browser says the same). */
export function longDate(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ""));
  if (!m) return "";
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
}

/** The file name a browser shows or saves: only letters, digits, dashes, the date and the kind's own extension
 * (.pdf, .jpg or .png from the stored content type), so it is safe in a header. */
export function safeFileName(type, date, contentType = "application/pdf") {
  const t = FILE_WORDS[cleanType(type)] || "document";
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(date || "")) ? date : "undated";
  const ext = (KINDS[contentType] || KINDS["application/pdf"]).ext;
  return `Chemtec-${t}-${d}.${ext}`;
}

/** The name the file had on the admin's computer, cut down to plain characters (shown to admins only). */
export function cleanOriginalName(raw) {
  const s = String(raw ?? "")
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9 ._()-]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return s || "file";
}

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** A new document record. Every upload says who, when, what type, how big. */
export function newDocRecord({ id, owner, ownerSince, accountNumber, type, date, title, size, hash, originalName, uploadedBy, contentType = "application/pdf", now = new Date() }) {
  const ct = Object.prototype.hasOwnProperty.call(KINDS, contentType) ? contentType : "application/pdf";
  return {
    id,
    owner,
    ownerSince: ownerSince || null,
    accountNumber: accountNumber || owner,
    type,
    date,
    title,
    size,
    sha256: hash,
    contentType: ct,
    fileName: safeFileName(type, date, ct),
    originalName: cleanOriginalName(originalName),
    uploadedAt: now.toISOString(),
    uploadedBy,
    opens: 0,
    firstOpenedAt: null,
    lastOpenedAt: null,
  };
}

function typeLabel(type) {
  return TYPES[type] || "Document";
}

/** What the customer sees about one of their documents: no admin names, no counters. */
export function customerDoc(rec) {
  return {
    id: rec.id,
    type: rec.type,
    typeLabel: typeLabel(rec.type),
    date: rec.date,
    dateLabel: longDate(rec.date),
    title: rec.title || "",
    size: Number(rec.size) || 0,
    contentType: recordType(rec),
    kind: kindLabel(recordType(rec)),
    uploadedAt: rec.uploadedAt || null,
    href: `/api/files/${rec.id}`,
  };
}

/** What an admin sees about a document. */
export function adminDoc(rec) {
  return {
    ...customerDoc(rec),
    owner: rec.owner,
    accountNumber: rec.accountNumber || rec.owner,
    fileName: safeFileName(rec.type, rec.date, recordType(rec)), // from the type, date and kind, so records stored before v1.2 say report too
    originalName: rec.originalName || "",
    sha256: rec.sha256 || "",
    uploadedBy: rec.uploadedBy || "",
    opens: Number(rec.opens) || 0,
    firstOpenedAt: rec.firstOpenedAt || null,
    lastOpenedAt: rec.lastOpenedAt || null,
    href: `/api/admin/files/${encodeURIComponent(rec.owner)}/${rec.id}`,
  };
}

/** Newest first: the document's own date, then when it was uploaded. */
export function newestFirst(a, b) {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  const x = a.uploadedAt || "";
  const y = b.uploadedAt || "";
  return x === y ? 0 : x < y ? 1 : -1;
}

/** Every document record for one owner, newest first. `since` = the login's createdAt (documents of an earlier
 * login with the same account number are left out). */
export async function listDocs(owner, since) {
  const o = cleanOwner(owner);
  if (!o) return [];
  const s = filesStore();
  const { blobs } = await s.list({ prefix: `doc/${o}/` });
  const out = [];
  for (let i = 0; i < blobs.length; i += 8) {
    const batch = await Promise.all(blobs.slice(i, i + 8).map((b) => s.get(b.key, { type: "json" }).catch(() => null)));
    for (const r of batch) if (r && typeof r === "object" && r.owner === o && ID_RE.test(r.id || "") && (since === undefined || r.ownerSince === since)) out.push(r);
  }
  return out.sort(newestFirst);
}

/** How many documents each owner has: { owner: count }. One list call, no reads. */
export async function countDocsByOwner() {
  const { blobs } = await filesStore().list({ prefix: "doc/" });
  const counts = {};
  for (const b of blobs) {
    const parts = String(b.key).split("/");
    if (parts.length === 3 && ID_RE.test(parts[2])) counts[parts[1]] = (counts[parts[1]] || 0) + 1;
  }
  return counts;
}

/** One record, or null. `since` as in listDocs. */
export async function getDoc(owner, id, since) {
  const o = cleanOwner(owner);
  if (!o || !ID_RE.test(String(id || ""))) return null;
  const rec = await filesStore().get(docKey(o, id), { type: "json" });
  return rec && typeof rec === "object" && rec.owner === o && rec.id === id && (since === undefined || rec.ownerSince === since) ? rec : null;
}

/** The file's bytes (a PDF, JPG or PNG; the key is still pdf/<owner>/<id>), or null. */
export async function getPdf(owner, id) {
  const o = cleanOwner(owner);
  if (!o || !ID_RE.test(String(id || ""))) return null;
  const buf = await filesStore().get(pdfKey(o, id), { type: "arrayBuffer" });
  return buf ? new Uint8Array(buf) : null;
}

export const getFileBytes = getPdf;

/** True when the stored bytes really are the kind the record says (checked again on every open). */
export function bytesMatchRecord(rec, bytes) {
  return !!bytes && detectKind(bytes) === recordType(rec);
}

/** Remove one document: the file first, then its record (so no record ever outlives a removal half done). */
export async function deleteDoc(owner, id) {
  const s = filesStore();
  await s.delete(pdfKey(owner, id));
  await s.delete(docKey(owner, id));
}

/** Remove every document of one owner (when their login is deleted). Returns how many records went. */
export async function deleteAllDocs(owner) {
  const o = cleanOwner(owner);
  if (!o) return 0;
  const s = filesStore();
  const [docs, pdfs] = await Promise.all([s.list({ prefix: `doc/${o}/` }), s.list({ prefix: `pdf/${o}/` })]);
  // 8 at a time, so years of monthly reports still fit in one function run
  const keys = [...pdfs.blobs, ...docs.blobs].map((b) => b.key);
  for (let i = 0; i < keys.length; i += 8) await Promise.all(keys.slice(i, i + 8).map((k) => s.delete(k)));
  return docs.blobs.length;
}

/**
 * Count one customer open on the record (best effort: an open is never refused because this write failed).
 * Conditional on the record's etag, so a document deleted at the same moment is not written back.
 */
export async function recordOpen(owner, id, now = new Date()) {
  const s = filesStore();
  const key = docKey(owner, id);
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const cur = await s.getWithMetadata(key, { type: "json" });
      if (!cur || !cur.data) return;
      const rec = cur.data;
      rec.opens = (Number(rec.opens) || 0) + 1;
      rec.firstOpenedAt = rec.firstOpenedAt || now.toISOString();
      rec.lastOpenedAt = now.toISOString();
      const w = cur.etag ? await s.setJSON(key, rec, { onlyIfMatch: cur.etag }) : await s.setJSON(key, rec);
      if (!w || w.modified !== false) return;
    }
  } catch (err) {
    console.error(`[portal] could not count an open (${(err && err.name) || "error"})`);
  }
}

/**
 * Take one slot of a rate limit BEFORE the action: at most `limit` in any `windowMs`. The recent times live in the
 * store under rate/<what>-<username>, written conditionally on the etag (on Netlify), so two requests at the same
 * moment cannot both take the last slot. Returns { ok: true } or { ok: false, retryAfter, busy? }.
 */
export async function takeSlot(what, username, limit, windowMs, now = Date.now()) {
  const s = filesStore();
  const key = `rate/${what}-${String(username || "unknown").replace(/[^a-z0-9._-]/g, "_")}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const cur = await s.getWithMetadata(key, { type: "json" });
    const old = cur && cur.data && Array.isArray(cur.data.times) ? cur.data.times : [];
    const recent = old.filter((t) => Number.isFinite(t) && t > now - windowMs && t <= now + 60 * 1000).sort((a, b) => a - b);
    if (recent.length >= limit) {
      return { ok: false, retryAfter: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)) };
    }
    recent.push(now);
    const next = { times: recent, updatedAt: new Date(now).toISOString() };
    let w;
    if (!cur) w = await s.setJSON(key, next, { onlyIfNew: true });
    else if (cur.etag) w = await s.setJSON(key, next, { onlyIfMatch: cur.etag });
    else w = await s.setJSON(key, next); // the netlify dev emulator gives no etag
    if (!w || w.modified !== false) return { ok: true };
  }
  return { ok: false, busy: true, retryAfter: 5 };
}

export const takeUploadSlot = (admin, now) => takeSlot("upload", admin, UPLOADS_PER_HOUR, HOUR_MS, now);
export const takeOpenSlot = (username, now) => takeSlot("open", username, OPENS_PER_WINDOW, OPEN_WINDOW_MS, now);

/**
 * The request body, read up to `max` bytes and no further. { bytes } or { tooBig: true }.
 * Netlify itself stops at 6 MB (base64 included); this keeps the same limit everywhere else too (netlify dev, tests).
 */
export async function readBodyCapped(req, max = MAX_BODY_BYTES) {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return { tooBig: true };
  if (!req.body) return { bytes: new Uint8Array(0) };
  const reader = req.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      try {
        await reader.cancel();
      } catch {
        /* nothing to do */
      }
      return { tooBig: true };
    }
    chunks.push(value);
  }
  return { bytes: Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))) };
}

/** The headers every file answer carries: the stored kind's real type, inline, nosniff, private no-store. An image
 * also gets a locked down Content-Security-Policy (no scripts, no forms, never framed, a sandbox), so even a file that is a JPG on
 * the outside and something else inside can only ever show as a picture. A PDF does not: Chrome's PDF viewer does not
 * open under a sandbox. */
export function fileHeaders(rec, size) {
  const ct = recordType(rec);
  const h = {
    "content-type": ct,
    "content-disposition": `inline; filename="${safeFileName(rec.type, rec.date, ct)}"`,
    "content-length": String(size),
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store, max-age=0",
    "x-robots-tag": "noindex",
    "referrer-policy": "no-referrer",
    "cross-origin-resource-policy": "same-origin",
  };
  if (ct !== "application/pdf") h["content-security-policy"] = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox";
  return h;
}
export const pdfHeaders = fileHeaders; // the v1.2 name

/** A navigation (someone opened the link in a tab), rather than the page's own script asking for JSON. */
export function isNavigation(req) {
  const mode = req.headers.get("sec-fetch-mode");
  if (mode) return mode === "navigate";
  return /text\/html/i.test(req.headers.get("accept") || "");
}

/** The Netlify Blobs calls behind each documents action, for the admin page's "What you did this session". */
export function filesCall(op, owner, id) {
  const sdk = `getStore({ name: "${FILES_STORE}", consistency: "strong" })`;
  const base = `https://api.netlify.com/api/v1/blobs/<site-id>/site:${FILES_STORE}`;
  const auth = "Authorization: Bearer <Netlify token>";
  const d = `doc/${owner || "<account>"}/${id || "<id>"}`;
  const p = `pdf/${owner || "<account>"}/${id || "<id>"}`;
  switch (op) {
    case "list":
      return {
        sdk: `${sdk}.list({ prefix: "doc/${owner || "<account>"}/" })  then  .get(key, { type: "json" }) for each key`,
        rest: `GET ${base}?prefix=doc/${owner || "<account>"}/  (${auth})  then  GET ${base}/<key> for each key`,
      };
    case "upload":
      return {
        sdk: `${sdk}.set("${p}", <the file bytes: PDF, JPG or PNG>)  then  .setJSON("${d}", { type, date, title, size, sha256, uploadedBy, uploadedAt, ... }, { onlyIfNew: true })`,
        rest: `PUT ${base}/${p}  then  PUT ${base}/${d}  (${auth}, If-None-Match: *)  body: the JSON record`,
      };
    case "delete":
      return { sdk: `${sdk}.delete("${p}")  then  .delete("${d}")`, rest: `DELETE ${base}/${p}  then  DELETE ${base}/${d}  (${auth})` };
    default:
      return { sdk, rest: base };
  }
}
