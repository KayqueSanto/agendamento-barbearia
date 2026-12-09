// Agendamento Barbearia — multi-loja
// Node.js + SQLite (node:sqlite, sem dependências externas).
// Banco em data/app.db, criado vazio no primeiro uso.
import http from "node:http";
import { createReadStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID, scryptSync, timingSafeEqual, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = join(__dirname, "public");
const DB_PATH = join(__dirname, "data", "app.db");
mkdirSync(join(__dirname, "data"), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA foreign_keys = ON");
db.exec(`
CREATE TABLE IF NOT EXISTS platform (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS shops (
  id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  tagline TEXT DEFAULT '', address TEXT DEFAULT '', whatsapp TEXT DEFAULT '',
  instagram TEXT DEFAULT '', timezone TEXT DEFAULT 'America/Sao_Paulo',
  admin_pin_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
  max_days_ahead INTEGER NOT NULL DEFAULT 30, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY, shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL, price REAL NOT NULL DEFAULT 0, duration INTEGER NOT NULL DEFAULT 30,
  description TEXT DEFAULT '', active INTEGER NOT NULL DEFAULT 1, ord INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS barbers (
  phone TEXT NOT NULL DEFAULT '',
  id TEXT PRIMARY KEY, shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL, specialty TEXT DEFAULT '', color TEXT DEFAULT '#f59e0b', max_days_ahead INTEGER NOT NULL DEFAULT 30,
  active INTEGER NOT NULL DEFAULT 1, ord INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS working_hours (
  id TEXT PRIMARY KEY, shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL, open TEXT, close TEXT, lunch_start TEXT, lunch_end TEXT,
  closed INTEGER NOT NULL DEFAULT 0, barber_id TEXT NOT NULL DEFAULT '', UNIQUE(shop_id, weekday, barber_id)
);
CREATE TABLE IF NOT EXISTS blocks (
  id TEXT PRIMARY KEY, shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  date TEXT NOT NULL, end_date TEXT, barber_id TEXT, reason TEXT DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY, shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  code TEXT NOT NULL, customer_name TEXT NOT NULL, phone TEXT NOT NULL,
  service_id TEXT, service_name TEXT NOT NULL, service_price REAL NOT NULL DEFAULT 0,
  barber_id TEXT, barber_name TEXT NOT NULL, date TEXT NOT NULL,
  start_min INTEGER NOT NULL, end_min INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS daily_stats (
  shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  date TEXT NOT NULL, booked INTEGER NOT NULL DEFAULT 0,
  cancelled INTEGER NOT NULL DEFAULT 0, rescheduled INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (shop_id, date)
);
`);

// ---------- PIN (hash scrypt, nunca guarda o PIN em texto) ----------
function hashPin(pin) {
  const salt = randomBytes(16).toString("hex");
  return `scrypt:${salt}:${scryptSync(String(pin), salt, 64).toString("hex")}`;
}
function checkPin(pin, hash) {
  if (!hash || !hash.startsWith("scrypt:")) return false;
  const [, salt, stored] = hash.split(":");
  const calc = scryptSync(String(pin), salt, 64);
  const buf = Buffer.from(stored, "hex");
  return buf.length === calc.length && timingSafeEqual(buf, calc);
}
const platformGet = (k) => db.prepare("SELECT value FROM platform WHERE key=?").get(k)?.value ?? null;
const platformSet = (k, v) => db.prepare("INSERT INTO platform(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, v);

try { db.prepare("ALTER TABLE barbers ADD COLUMN phone TEXT NOT NULL DEFAULT ''").run(); } catch (e) {}
try { db.prepare("ALTER TABLE blocks ADD COLUMN end_date TEXT").run(); } catch (e) {}
try { db.prepare("ALTER TABLE barbers ADD COLUMN max_days_ahead INTEGER NOT NULL DEFAULT 30").run(); } catch (e) {}
try {
  const cols = db.prepare("PRAGMA table_info(working_hours)").all();
  const hasBarberCol = cols.some((c) => c.name === "barber_id");
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='working_hours'").get()?.sql || "";
  if (!hasBarberCol || sql.includes("UNIQUE(shop_id, weekday)")) {
    // Se a coluna ainda não existe, o SELECT não pode citar barber_id: usa '' no lugar.
    const barberSel = hasBarberCol ? "COALESCE(barber_id, '')" : "''";
    db.exec(`CREATE TABLE IF NOT EXISTS working_hours_new (
      id TEXT PRIMARY KEY, shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      weekday INTEGER NOT NULL, open TEXT, close TEXT, lunch_start TEXT, lunch_end TEXT,
      closed INTEGER NOT NULL DEFAULT 0, barber_id TEXT NOT NULL DEFAULT '', UNIQUE(shop_id, weekday, barber_id)
    );
    INSERT OR IGNORE INTO working_hours_new(id, shop_id, weekday, open, close, lunch_start, lunch_end, closed, barber_id)
      SELECT id, shop_id, weekday, open, close, lunch_start, lunch_end, closed, ${barberSel} FROM working_hours;
    DROP TABLE working_hours;
    ALTER TABLE working_hours_new RENAME TO working_hours;`);
  }
} catch (e) { console.error("migração working_hours:", e.message); }
try { db.prepare("UPDATE blocks SET end_date=date WHERE end_date IS NULL OR end_date=''").run(); } catch (e) {}
// ---------- datas / horários ----------

// Aviso de WhatsApp para o barbeiro (API do WhatsApp Business, modelo "agendamento_novo").
// Configure as variáveis de ambiente WHATSAPP_TOKEN e WHATSAPP_PHONE_NUMBER_ID.
// Nunca trava o agendamento: se falhar, só registra no log.
async function notifyBarberWhatsApp(barber, customerName, serviceName, date, start) {
  try {
    const token = process.env.WHATSAPP_TOKEN || "";
    const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID || "";
    const to = String(barber?.phone || "").replace(/\D/g, "");
    if (!token || !phoneId || !to) return;
    const phone = to.startsWith("55") ? to : "55" + to;
    const fmtD = date.split("-").reverse().join("/");
    await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp", to: phone, type: "template",
        template: { name: "agendamento_novo", language: { code: "pt_BR" },
          components: [{ type: "body", parameters: [
            { type: "text", text: customerName },
            { type: "text", text: serviceName },
            { type: "text", text: fmtD },
            { type: "text", text: start },
          ] }] },
      }),
    });
  } catch (e) { console.warn("WhatsApp do barbeiro não enviado:", e.message); }
}
const todayISO = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const nowMin = () => { const n = new Date(); return n.getHours() * 60 + n.getMinutes(); };
const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const toMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const toHHMM = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const slugify = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "barbearia";
const money = (v) => Math.round((Number(v) || 0) * 100) / 100;

function shopPublic(row) {
  return { id: row.id, code: row.code, name: row.name, tagline: row.tagline, address: row.address, whatsapp: row.whatsapp, instagram: row.instagram, max_days_ahead: row.max_days_ahead, active: !!row.active };
}
function getShop(code) { return db.prepare("SELECT * FROM shops WHERE code=?").get(code) || null; }
function getShopById(id) { return db.prepare("SELECT * FROM shops WHERE id=?").get(id) || null; }
function requireOwnerPin(pin) {
  const hash = platformGet("owner_pin_hash");
  return !!hash && !!pin && checkPin(pin, hash);
}
// Admin de uma loja: aceita o PIN da loja OU o PIN master do dono.
function checkAdminPin(shop, pin) {
  if (!pin) return { ok: false };
  if (checkPin(pin, shop.admin_pin_hash)) return { ok: true, master: false };
  const ownerHash = platformGet("owner_pin_hash");
  if (ownerHash && checkPin(pin, ownerHash)) return { ok: true, master: true };
  return { ok: false };
}
function bumpStat(shopId, date, field) {
  db.prepare(`INSERT INTO daily_stats(shop_id,date,${field}) VALUES(?,?,1)
    ON CONFLICT(shop_id,date) DO UPDATE SET ${field}=${field}+1`).run(shopId, date);
}

// ---------- limpeza automática ----------
// Só ficam os agendamentos dos últimos 90 dias não cancelados.
// Apaga os anteriores a 90 dias e os cancelados.
function cleanupBookings() {
  const cutoff = addDays(todayISO(), -90);
  const old = db.prepare("DELETE FROM bookings WHERE date < ?").run(cutoff);
  const canc = db.prepare("DELETE FROM bookings WHERE status='cancelled'").run();
  platformSet("last_cleanup", new Date().toISOString());
  return { deleted_old: old.changes, deleted_cancelled: canc.changes, at: platformGet("last_cleanup") };
}
function scheduleCleanup() {
  const now = new Date();
  const next = new Date(now); next.setHours(3, 30, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  setTimeout(() => { cleanupBookings(); setInterval(cleanupBookings, 24 * 60 * 60 * 1000); }, next - now);
}

// Horário de funcionamento por barbeiro: se o barbeiro tem horário próprio,
// vale o dele; se não tem, vale o horário da loja (barber_id = '').
function whFor(shopId, barberId, weekday) {
  const own = barberId ? db.prepare("SELECT * FROM working_hours WHERE shop_id=? AND barber_id=? AND weekday=?").get(shopId, barberId, weekday) : null;
  if (own) return own;
  return db.prepare("SELECT * FROM working_hours WHERE shop_id=? AND (barber_id IS NULL OR barber_id='') AND weekday=?").get(shopId, weekday);
}

// ---------- disponibilidade ----------
function availability(shop, date, serviceId, barberId) {
  const service = db.prepare("SELECT * FROM services WHERE id=? AND shop_id=?").get(serviceId, shop.id);
  if (!service) return { error: "Serviço não encontrado" };
  const d = new Date(date + "T12:00:00Z");
  const weekday = d.getUTCDay();
  const dur = service.duration;
  const barbers = (barberId ? [db.prepare("SELECT * FROM barbers WHERE id=? AND shop_id=? AND active=1").get(barberId, shop.id)].filter(Boolean)
    : db.prepare("SELECT * FROM barbers WHERE shop_id=? AND active=1 ORDER BY ord").all(shop.id));
  const slots = [];
  const isToday = date === todayISO();
  for (const b of barbers) {
    const wh = whFor(shop.id, b.id, weekday);
    if (!wh || wh.closed || !wh.open || !wh.close) continue;
    const open = toMin(wh.open), close = toMin(wh.close);
    const lunchS = wh.lunch_start ? toMin(wh.lunch_start) : null;
    const lunchE = wh.lunch_end ? toMin(wh.lunch_end) : null;
    for (let start = open; start + dur <= close; start += 30) {
      if (isToday && start <= nowMin() + 15) continue; // horário de hoje já passou
      const end = start + dur;
      if (lunchS !== null && start < lunchE && end > lunchS) continue; // cai no almoço
      const blockedDay = db.prepare("SELECT 1 FROM blocks WHERE shop_id=? AND date<=? AND COALESCE(end_date,date)>=? AND (barber_id IS NULL OR barber_id=?)").get(shop.id, date, date, b.id);
      if (blockedDay) continue;
      const clash = db.prepare(`SELECT 1 FROM bookings WHERE shop_id=? AND barber_id=? AND date=? AND status='confirmed'
        AND start_min < ? AND end_min > ?`).get(shop.id, b.id, date, end, start);
      if (!clash) slots.push({ start: toHHMM(start), end: toHHMM(end), barber_id: b.id, barber_name: b.name });
    }
  }
  return { slots, service: { id: service.id, name: service.name, price: service.price, duration: service.duration } };
}

// ---------- HTTP ----------
function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}
async function readBody(req) {
  let raw = "";
  for await (const c of req) raw += c;
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };
function serveStatic(req, res) {
  const url = decodeURIComponent(req.url.split("?")[0]);
  let path = url === "/" ? "/index.html" : url;
  if (path.includes("..")) { res.writeHead(400); return res.end(); }
  const file = join(PUBLIC_DIR, path);
  if (!existsSync(file)) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("Não encontrado"); }
  res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
  createReadStream(file).pipe(res);
}
const genCode = () => Math.random().toString(36).slice(2, 8).toUpperCase();

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    const p = url.pathname;
    const m = req.method;

    if (m === "GET" && p === "/api/health") return send(res, 200, { ok: true, shops: db.prepare("SELECT COUNT(*) c FROM shops").get().c });
    if (m === "GET" && p === "/api/owner/status") return send(res, 200, { owner_set: !!platformGet("owner_pin_hash"), last_cleanup: platformGet("last_cleanup") });

    // ----- dono do app -----
    if (m === "POST" && p === "/api/owner/setup") {
      const b = await readBody(req);
      if (platformGet("owner_pin_hash")) return send(res, 400, { error: "PIN do dono já definido" });
      if (!b.pin || String(b.pin).length < 4) return send(res, 400, { error: "PIN do dono precisa ter ao menos 4 dígitos" });
      platformSet("owner_pin_hash", hashPin(b.pin));
      return send(res, 200, { ok: true });
    }
    if (m === "POST" && p === "/api/owner/login") {
      const b = await readBody(req);
      return send(res, requireOwnerPin(b.pin) ? 200 : 401, requireOwnerPin(b.pin) ? { ok: true } : { error: "PIN incorreto" });
    }
    if (m === "POST" && p === "/api/owner/cleanup") {
      const b = await readBody(req);
      if (!requireOwnerPin(b.pin)) return send(res, 401, { error: "PIN do dono incorreto" });
      return send(res, 200, { ok: true, ...cleanupBookings() });
    }
    if (m === "GET" && p === "/api/owner/shops") {
      const pin = url.searchParams.get("pin") || "";
      if (!requireOwnerPin(pin)) return send(res, 401, { error: "PIN do dono incorreto" });
      return send(res, 200, { shops: db.prepare("SELECT * FROM shops ORDER BY name").all().map(s => ({ ...shopPublic(s), admin_pin_set: true })) });
    }
    if (m === "POST" && p === "/api/owner/shops") {
      const b = await readBody(req);
      if (!requireOwnerPin(b.pin)) return send(res, 401, { error: "PIN do dono incorreto" });
      if (!b.name) return send(res, 400, { error: "Nome da barbearia obrigatório" });
      if (!b.adminPin || String(b.adminPin).length < 4) return send(res, 400, { error: "PIN inicial do admin precisa ter ao menos 4 dígitos" });
      let code = slugify(b.code || b.name);
      let n = 2; while (db.prepare("SELECT 1 FROM shops WHERE code=?").get(code)) code = `${slugify(b.name)}-${n++}`;
      const id = randomUUID();
      db.prepare("INSERT INTO shops(id,code,name,tagline,address,whatsapp,instagram,admin_pin_hash,max_days_ahead,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .run(id, code, b.name, b.tagline || "", b.address || "", b.whatsapp || "", b.instagram || "", hashPin(b.adminPin), b.max_days_ahead || 30, new Date().toISOString());
      const defaults = [[1, "09:00", "19:00"], [2, "09:00", "19:00"], [3, "09:00", "19:00"], [4, "09:00", "19:00"], [5, "09:00", "19:00"], [6, "09:00", "17:00"], [0, null, null]];
      for (const [wd, o, c] of defaults) db.prepare("INSERT INTO working_hours(id,shop_id,weekday,open,close,lunch_start,lunch_end,closed) VALUES(?,?,?,?,?,?,?,?)")
        .run(randomUUID(), id, wd, o, c, wd === 0 ? null : "12:00", wd === 0 ? null : "13:00", wd === 0 ? 1 : 0);
      if (b.template) {
        const svcs = [["Corte social", 45, 40], ["Degradê", 50, 40], ["Barba", 35, 30], ["Corte + Barba", 75, 70], ["Sobrancelha", 20, 15], ["Pigmentação", 60, 45]];
        svcs.forEach(([name, price, dur], i) => db.prepare("INSERT INTO services(id,shop_id,name,price,duration,ord) VALUES(?,?,?,?,?,?)").run(randomUUID(), id, name, price, dur, i));
        [["Barbeiro 1", "Cortes clássicos"], ["Barbeiro 2", "Degradê e barba"]].forEach(([name, sp], i) => db.prepare("INSERT INTO barbers(id,shop_id,name,specialty,ord) VALUES(?,?,?,?,?)").run(randomUUID(), id, name, sp, i));
      }
      return send(res, 200, { ok: true, shop: shopPublic(getShopById(id)) });
    }
    const ownerShop = p.match(/^\/api\/owner\/shops\/([^/]+)\/(deactivate|reactivate|reset|delete|code)$/);
    if (m === "POST" && ownerShop) {
      const b = await readBody(req);
      if (!requireOwnerPin(b.pin)) return send(res, 401, { error: "PIN do dono incorreto" });
      const shop = getShopById(ownerShop[1]);
      if (!shop) return send(res, 404, { error: "Loja não encontrada" });
      const action = ownerShop[2];
      if (action === "deactivate") db.prepare("UPDATE shops SET active=0 WHERE id=?").run(shop.id);
      if (action === "reactivate") db.prepare("UPDATE shops SET active=1 WHERE id=?").run(shop.id);
      if (action === "reset") { for (const t of ["bookings", "blocks", "services", "barbers", "daily_stats"]) db.prepare(`DELETE FROM ${t} WHERE shop_id=?`).run(shop.id); }
      if (action === "delete") db.prepare("DELETE FROM shops WHERE id=?").run(shop.id);
      if (action === "code") {
        const code = slugify(b.code || "");
        if (!code) return send(res, 400, { error: "Código inválido" });
        if (db.prepare("SELECT 1 FROM shops WHERE code=? AND id<>?").get(code, shop.id)) return send(res, 400, { error: "Esse código já existe" });
        db.prepare("UPDATE shops SET code=? WHERE id=?").run(code, shop.id);
      }
      return send(res, 200, { ok: true });
    }

    // ----- lojas / público -----
    if (m === "GET" && p === "/api/shops") {
      return send(res, 200, { shops: db.prepare("SELECT * FROM shops WHERE active=1 ORDER BY name").all().map(shopPublic) });
    }
    const pub = p.match(/^\/api\/shops\/([^/]+)$/);
    if (m === "GET" && pub) {
      const shop = getShop(decodeURIComponent(pub[1]));
      if (!shop || !shop.active) return send(res, 404, { error: "Barbearia não encontrada" });
      return send(res, 200, {
        shop: shopPublic(shop),
        services: db.prepare("SELECT id,name,price,duration,description FROM services WHERE shop_id=? AND active=1 ORDER BY ord").all(shop.id),
        barbers: db.prepare("SELECT id,name,specialty,color,phone,max_days_ahead FROM barbers WHERE shop_id=? AND active=1 ORDER BY ord").all(shop.id),
        hours: db.prepare("SELECT weekday,open,close,lunch_start,lunch_end,closed,barber_id FROM working_hours WHERE shop_id=? ORDER BY weekday").all(shop.id),
      });
    }
    const avail = p.match(/^\/api\/shops\/([^/]+)\/availability$/);
    if (m === "GET" && avail) {
      const shop = getShop(decodeURIComponent(avail[1]));
      if (!shop || !shop.active) return send(res, 404, { error: "Barbearia não encontrada" });
      const date = url.searchParams.get("date"), serviceId = url.searchParams.get("serviceId"), barberId = url.searchParams.get("barberId") || null;
      if (!date || !serviceId) return send(res, 400, { error: "Informe data e serviço" });
      let limit = shop.max_days_ahead;
      if (barberId) { const bb = db.prepare("SELECT max_days_ahead FROM barbers WHERE id=? AND shop_id=?").get(barberId, shop.id); if (bb) limit = bb.max_days_ahead; }
      if (date < todayISO() || date > addDays(todayISO(), limit)) return send(res, 200, { slots: [], out_of_range: true, max_days_ahead: limit });
      return send(res, 200, availability(shop, date, serviceId, barberId));
    }

    // ----- agendamentos (cliente) -----
    const book = p.match(/^\/api\/shops\/([^/]+)\/bookings$/);
    if (m === "POST" && book) {
      const shop = getShop(decodeURIComponent(book[1]));
      if (!shop || !shop.active) return send(res, 404, { error: "Barbearia não encontrada" });
      const b = await readBody(req);
      const service = db.prepare("SELECT * FROM services WHERE id=? AND shop_id=? AND active=1").get(b.serviceId, shop.id);
      if (!service) return send(res, 400, { error: "Serviço inválido" });
      if (!b.customerName || !b.phone || !b.date || !b.start) return send(res, 400, { error: "Preencha nome, WhatsApp, data e horário" });
      if (b.date === todayISO() && toMin(b.start) <= nowMin() + 15) return send(res, 400, { error: "Esse horário de hoje já passou. Escolha um horário futuro." });
      const barberId = b.barberId || null;
      const candidates = barberId ? [barberId] : db.prepare("SELECT id FROM barbers WHERE shop_id=? AND active=1 ORDER BY ord").all(shop.id).map(r => r.id);
      const start = toMin(b.start), end = start + service.duration;
      let chosen = null;
      for (const bid of candidates) {
        const barber = db.prepare("SELECT * FROM barbers WHERE id=? AND shop_id=? AND active=1").get(bid, shop.id);
        if (!barber) continue;
        const blocked = db.prepare("SELECT 1 FROM blocks WHERE shop_id=? AND date<=? AND COALESCE(end_date,date)>=? AND (barber_id IS NULL OR barber_id=?)").get(shop.id, b.date, b.date, bid);
        if (blocked) continue;
        const clash = db.prepare(`SELECT 1 FROM bookings WHERE shop_id=? AND barber_id=? AND date=? AND status='confirmed' AND start_min < ? AND end_min > ?`).get(shop.id, bid, b.date, end, start);
        if (!clash) { chosen = barber; break; }
      }
      if (!chosen) return send(res, 409, { error: "Esse horário acabou de ser ocupado. Escolha outro horário." });
      const id = randomUUID();
      db.prepare("INSERT INTO bookings(id,shop_id,code,customer_name,phone,service_id,service_name,service_price,barber_id,barber_name,date,start_min,end_min,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(id, shop.id, genCode(), b.customerName, b.phone.replace(/\D/g, ""), service.id, service.name, service.price, chosen.id, chosen.name, b.date, start, end, "confirmed", new Date().toISOString());
      bumpStat(shop.id, todayISO(), "booked");
      notifyBarberWhatsApp(chosen, b.customerName, service.name, b.date, toHHMM(start));
      const row = db.prepare("SELECT * FROM bookings WHERE id=?").get(id);
      return send(res, 200, { ok: true, booking: bookingOut(row) });
    }
    if (m === "GET" && book) {
      const shop = getShop(decodeURIComponent(book[1]));
      if (!shop) return send(res, 404, { error: "Barbearia não encontrada" });
      const phone = (url.searchParams.get("phone") || "").replace(/\D/g, "");
      if (!phone) return send(res, 400, { error: "Informe o WhatsApp" });
      const rows = db.prepare("SELECT * FROM bookings WHERE shop_id=? AND phone=? AND status='confirmed' AND date >= ? ORDER BY date, start_min").all(shop.id, phone, todayISO());
      return send(res, 200, { bookings: rows.map(bookingOut) });
    }
    const bookAct = p.match(/^\/api\/shops\/([^/]+)\/bookings\/([^/]+)\/(cancel|reschedule)$/);
    if (m === "POST" && bookAct) {
      const shop = getShop(decodeURIComponent(bookAct[1]));
      if (!shop) return send(res, 404, { error: "Barbearia não encontrada" });
      const b = await readBody(req);
      const row = db.prepare("SELECT * FROM bookings WHERE id=? AND shop_id=?").get(bookAct[2], shop.id);
      if (!row) return send(res, 404, { error: "Agendamento não encontrado" });
      if (row.status !== "confirmed") return send(res, 400, { error: "Esse agendamento já não está ativo" });
      if (b.phone && row.phone !== String(b.phone).replace(/\D/g, "")) return send(res, 403, { error: "Esse agendamento não é desse WhatsApp" });
      if (bookAct[3] === "cancel") {
        db.prepare("UPDATE bookings SET status='cancelled' WHERE id=?").run(row.id);
        bumpStat(shop.id, todayISO(), "cancelled");
        return send(res, 200, { ok: true });
      }
      // reagendar: mesmo serviço e barbeiro, só horários livres
      const service = db.prepare("SELECT * FROM services WHERE id=?").get(row.service_id);
      const start = toMin(b.start), end = start + (service?.duration || row.end_min - row.start_min);
      const blocked = db.prepare("SELECT 1 FROM blocks WHERE shop_id=? AND date<=? AND COALESCE(end_date,date)>=? AND (barber_id IS NULL OR barber_id=?)").get(shop.id, b.date, b.date, row.barber_id);
      const clash = db.prepare(`SELECT 1 FROM bookings WHERE shop_id=? AND barber_id=? AND date=? AND status='confirmed' AND id<>? AND start_min < ? AND end_min > ?`).get(shop.id, row.barber_id, b.date, row.id, end, start);
      if (blocked || clash) return send(res, 409, { error: "Esse horário não está livre" });
      db.prepare("UPDATE bookings SET date=?, start_min=?, end_min=? WHERE id=?").run(b.date, start, end, row.id);
      bumpStat(shop.id, todayISO(), "rescheduled");
      return send(res, 200, { ok: true, booking: bookingOut(db.prepare("SELECT * FROM bookings WHERE id=?").get(row.id)) });
    }

    // ----- lista do dia do barbeiro (só com o PIN da loja, só hoje, só confirmados) -----
    const today = p.match(/^\/api\/shops\/([^/]+)\/today$/);
    if (m === "GET" && today) {
      const shop = getShop(decodeURIComponent(today[1]));
      if (!shop || !shop.active) return send(res, 404, { error: "Barbearia não encontrada" });
      if (!checkAdminPin(shop, url.searchParams.get("pin") || "").ok) return send(res, 401, { error: "PIN incorreto" });
      const barberId = url.searchParams.get("barberId") || "";
      if (!barberId) return send(res, 400, { error: "Escolha o barbeiro" });
      const barber = db.prepare("SELECT id,name,phone FROM barbers WHERE id=? AND shop_id=? AND active=1").get(barberId, shop.id);
      if (!barber) return send(res, 404, { error: "Barbeiro não encontrado" });
      const date = todayISO();
      const rows = db.prepare("SELECT id,customer_name,service_name,start_min,end_min FROM bookings WHERE shop_id=? AND barber_id=? AND date=? AND status='confirmed' ORDER BY start_min").all(shop.id, barberId, date);
      const fmt = (m) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
      return send(res, 200, { date, barber: barber.name, barber_phone: barber.phone || "", bookings: rows.map(r => ({ id: r.id, name: r.customer_name, service: r.service_name, start: fmt(r.start_min), end: fmt(r.end_min) })) });
    }

    const upcoming = p.match(/^\/api\/shops\/([^/]+)\/upcoming$/);
    if (m === "GET" && upcoming) {
      const shop = getShop(decodeURIComponent(upcoming[1]));
      if (!shop || !shop.active) return send(res, 404, { error: "Barbearia não encontrada" });
      if (!checkAdminPin(shop, url.searchParams.get("pin") || "").ok) return send(res, 401, { error: "PIN incorreto" });
      const barberId = url.searchParams.get("barberId") || "";
      if (!barberId) return send(res, 400, { error: "Escolha o barbeiro" });
      const rows = db.prepare("SELECT id,customer_name,service_name,start_min,end_min,date FROM bookings WHERE shop_id=? AND barber_id=? AND date>? AND status='confirmed' ORDER BY date, start_min LIMIT 60").all(shop.id, barberId, todayISO());
      const fmt = (m) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
      return send(res, 200, { bookings: rows.map(r => ({ id: r.id, date: r.date, name: r.customer_name, service: r.service_name, start: fmt(r.start_min), end: fmt(r.end_min) })) });
    }

    // ----- lista do barbeiro: login com o PIN da loja (ou PIN master do dono) -----
    const barberLogin = p.match(/^\/api\/shops\/([^/]+)\/barber\/login$/);
    if (m === "POST" && barberLogin) {
      const shop = getShop(decodeURIComponent(barberLogin[1]));
      if (!shop) return send(res, 404, { error: "Barbearia não encontrada" });
      const b = await readBody(req);
      const r = checkAdminPin(shop, b.pin);
      return send(res, r.ok ? 200 : 401, r.ok ? { ok: true, master: r.master } : { error: "PIN incorreto" });
    }

    // ----- admin da loja -----
    const adminLogin = p.match(/^\/api\/shops\/([^/]+)\/admin\/login$/);
    if (m === "POST" && adminLogin) {
      const shop = getShop(decodeURIComponent(adminLogin[1]));
      if (!shop) return send(res, 404, { error: "Barbearia não encontrada" });
      const b = await readBody(req);
      const r = checkAdminPin(shop, b.pin);
      return send(res, r.ok ? 200 : 401, r.ok ? { ok: true, master: r.master } : { error: "PIN incorreto" });
    }
    const adminState = p.match(/^\/api\/shops\/([^/]+)\/admin\/state$/);
    if (m === "GET" && adminState) {
      const shop = getShop(decodeURIComponent(adminState[1]));
      if (!shop) return send(res, 404, { error: "Barbearia não encontrada" });
      const r = checkAdminPin(shop, url.searchParams.get("pin") || "");
      if (!r.ok) return send(res, 401, { error: "PIN incorreto" });
      const yesterday = addDays(todayISO(), -1);
      const stats = db.prepare("SELECT * FROM daily_stats WHERE shop_id=? AND date=?").get(shop.id, yesterday) || { booked: 0, cancelled: 0, rescheduled: 0 };
      return send(res, 200, {
        master: r.master, shop: shopPublic(shop),
        services: db.prepare("SELECT * FROM services WHERE shop_id=? ORDER BY ord").all(shop.id),
        barbers: db.prepare("SELECT * FROM barbers WHERE shop_id=? ORDER BY ord").all(shop.id),
        hours: db.prepare("SELECT * FROM working_hours WHERE shop_id=? ORDER BY weekday").all(shop.id),
        blocks: db.prepare("SELECT * FROM blocks WHERE shop_id=? AND date >= ? ORDER BY date").all(shop.id, todayISO()),
        bookings: db.prepare("SELECT * FROM bookings WHERE shop_id=? AND date >= ? ORDER BY date, start_min").all(shop.id, addDays(todayISO(), -1)).map(bookingOut),
        yesterday: { date: yesterday, booked: stats.booked, cancelled: stats.cancelled, rescheduled: stats.rescheduled },
        last_cleanup: platformGet("last_cleanup"),
      });
    }
    const adminSave = p.match(/^\/api\/shops\/([^/]+)\/admin\/(services|barbers|blocks|hours|settings|bookings)$/);
    if ((m === "POST" || m === "DELETE") && adminSave) {
      const shop = getShop(decodeURIComponent(adminSave[1]));
      if (!shop) return send(res, 404, { error: "Barbearia não encontrada" });
      const b = await readBody(req);
      const r = checkAdminPin(shop, b.pin || url.searchParams.get("pin") || "");
      if (!r.ok) return send(res, 401, { error: "PIN incorreto" });
      const kind = adminSave[2];
      if (kind === "services") {
        if (m === "DELETE") { db.prepare("DELETE FROM services WHERE id=? AND shop_id=?").run(b.id, shop.id); return send(res, 200, { ok: true }); }
        if (b.id) db.prepare("UPDATE services SET name=?, price=?, duration=?, description=?, active=? WHERE id=? AND shop_id=?").run(b.name, money(b.price), b.duration, b.description || "", b.active === false ? 0 : 1, b.id, shop.id);
        else db.prepare("INSERT INTO services(id,shop_id,name,price,duration,description,ord) VALUES(?,?,?,?,?,?,?)").run(randomUUID(), shop.id, b.name, money(b.price), b.duration || 30, b.description || "", 99);
        return send(res, 200, { ok: true });
      }
      if (kind === "barbers") {
        if (m === "DELETE") { db.prepare("DELETE FROM barbers WHERE id=? AND shop_id=?").run(b.id, shop.id); return send(res, 200, { ok: true }); }
        if (b.id) db.prepare("UPDATE barbers SET name=?, specialty=?, color=?, phone=?, max_days_ahead=?, active=? WHERE id=? AND shop_id=?").run(b.name, b.specialty || "", b.color || "#f59e0b", b.phone || "", b.max_days_ahead ?? 30, b.active === false ? 0 : 1, b.id, shop.id);
        else db.prepare("INSERT INTO barbers(id,shop_id,name,specialty,color,phone,max_days_ahead,ord) VALUES(?,?,?,?,?,?,?,?)").run(randomUUID(), shop.id, b.name, b.specialty || "", b.color || "#f59e0b", b.phone || "", b.max_days_ahead ?? 30, 99);
        return send(res, 200, { ok: true });
      }
      if (kind === "blocks") {
        if (m === "DELETE") { db.prepare("DELETE FROM blocks WHERE id=? AND shop_id=?").run(b.id, shop.id); return send(res, 200, { ok: true }); }
        db.prepare("INSERT INTO blocks(id,shop_id,date,end_date,barber_id,reason,created_at) VALUES(?,?,?,?,?,?,?)").run(randomUUID(), shop.id, b.date, b.endDate || b.date, b.barberId || null, b.reason || "", new Date().toISOString());
        return send(res, 200, { ok: true });
      }
      if (kind === "hours") {
        const bid = b.barberId || "";
        const ex = db.prepare("SELECT id FROM working_hours WHERE shop_id=? AND weekday=? AND (barber_id IS NULL OR barber_id=?)").get(shop.id, b.weekday, bid);
        if (ex) db.prepare("UPDATE working_hours SET open=?, close=?, lunch_start=?, lunch_end=?, closed=? WHERE id=?")
          .run(b.open || null, b.close || null, b.lunch_start || null, b.lunch_end || null, b.closed ? 1 : 0, ex.id);
        else db.prepare("INSERT INTO working_hours(id,shop_id,weekday,open,close,lunch_start,lunch_end,closed,barber_id) VALUES(?,?,?,?,?,?,?,?,?)")
          .run(randomUUID(), shop.id, b.weekday, b.open || null, b.close || null, b.lunch_start || null, b.lunch_end || null, b.closed ? 1 : 0, bid);
        return send(res, 200, { ok: true });
      }
      if (kind === "settings") {
        db.prepare("UPDATE shops SET name=?, tagline=?, address=?, whatsapp=?, instagram=?, max_days_ahead=? WHERE id=?")
          .run(b.name || shop.name, b.tagline ?? shop.tagline, b.address ?? shop.address, b.whatsapp ?? shop.whatsapp, b.instagram ?? shop.instagram, b.max_days_ahead || shop.max_days_ahead, shop.id);
        return send(res, 200, { ok: true });
      }
      if (kind === "bookings") { // marcação manual do admin — segue as mesmas regras do agendamento
        const service = db.prepare("SELECT * FROM services WHERE id=? AND shop_id=?").get(b.serviceId, shop.id);
        const barber = db.prepare("SELECT * FROM barbers WHERE id=? AND shop_id=?").get(b.barberId, shop.id);
        if (!service || !barber) return send(res, 400, { error: "Serviço ou barbeiro inválido" });
        const start = toMin(b.start), end = start + service.duration;
        if (!b.date || b.date < todayISO()) return send(res, 400, { error: "Data no passado" });
        if (b.date === todayISO() && start <= nowMin() + 15) return send(res, 400, { error: "Esse horário de hoje já passou" });
        const maxDays = barber.max_days_ahead ?? shop.max_days_ahead ?? 30;
        if (b.date > addDays(todayISO(), maxDays)) return send(res, 400, { error: "Fora do prazo de agendamento desse barbeiro" });
        const wd = new Date(b.date + "T12:00:00Z").getUTCDay();
        const wh = whFor(shop.id, barber.id, wd);
        if (!wh || wh.closed || !wh.open || !wh.close) return send(res, 400, { error: "Loja fechada nesse dia" });
        if (start < toMin(wh.open) || end > toMin(wh.close)) return send(res, 400, { error: "Fora do horário de funcionamento" });
        if (wh.lunch_start && wh.lunch_end && start < toMin(wh.lunch_end) && end > toMin(wh.lunch_start)) return send(res, 400, { error: "Horário de almoço" });
        const blocked = db.prepare("SELECT 1 FROM blocks WHERE shop_id=? AND date <= ? AND COALESCE(end_date, date) >= ? AND (barber_id IS NULL OR barber_id=?)").get(shop.id, b.date, b.date, barber.id);
        if (blocked) return send(res, 400, { error: "Barbeiro bloqueado nesse dia" });
        const clash = db.prepare(`SELECT 1 FROM bookings WHERE shop_id=? AND barber_id=? AND date=? AND status='confirmed' AND start_min < ? AND end_min > ?`).get(shop.id, barber.id, b.date, end, start);
        if (clash && !b.force) return send(res, 409, { error: "Esse horário já está ocupado" });
        const id = randomUUID();
        db.prepare("INSERT INTO bookings(id,shop_id,code,customer_name,phone,service_id,service_name,service_price,barber_id,barber_name,date,start_min,end_min,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .run(id, shop.id, genCode(), b.customerName, String(b.phone || "").replace(/\D/g, ""), service.id, service.name, service.price, barber.id, barber.name, b.date, start, end, "confirmed", new Date().toISOString());
        bumpStat(shop.id, todayISO(), "booked");
        notifyBarberWhatsApp(barber, b.customerName, service.name, b.date, b.start);
        return send(res, 200, { ok: true, booking: bookingOut(db.prepare("SELECT * FROM bookings WHERE id=?").get(id)) });
      }
    }
    const adminStatus = p.match(/^\/api\/shops\/([^/]+)\/admin\/bookings\/([^/]+)\/status$/);
    if (m === "POST" && adminStatus) {
      const shop = getShop(decodeURIComponent(adminStatus[1]));
      if (!shop) return send(res, 404, { error: "Barbearia não encontrada" });
      const b = await readBody(req);
      if (!checkAdminPin(shop, b.pin).ok) return send(res, 401, { error: "PIN incorreto" });
      if (!["confirmed", "completed", "no_show", "cancelled"].includes(b.status)) return send(res, 400, { error: "Status inválido" });
      const row = db.prepare("SELECT * FROM bookings WHERE id=? AND shop_id=?").get(adminStatus[2], shop.id);
      if (!row) return send(res, 404, { error: "Agendamento não encontrado" });
      db.prepare("UPDATE bookings SET status=? WHERE id=?").run(b.status, row.id);
      if (b.status === "cancelled") bumpStat(shop.id, todayISO(), "cancelled");
      return send(res, 200, { ok: true });
    }
    const adminPin = p.match(/^\/api\/shops\/([^/]+)\/admin\/pin$/);
    if (m === "POST" && adminPin) {
      const shop = getShop(decodeURIComponent(adminPin[1]));
      if (!shop) return send(res, 404, { error: "Barbearia não encontrada" });
      const b = await readBody(req);
      // Troca de PIN exige o PIN atual (PIN da loja ou PIN master).
      if (!checkAdminPin(shop, b.currentPin).ok) return send(res, 401, { error: "PIN atual incorreto" });
      if (!b.newPin || String(b.newPin).length < 4) return send(res, 400, { error: "O novo PIN precisa ter ao menos 4 dígitos" });
      db.prepare("UPDATE shops SET admin_pin_hash=? WHERE id=?").run(hashPin(b.newPin), shop.id);
      return send(res, 200, { ok: true });
    }

    if (m === "GET") return serveStatic(req, res);
    res.writeHead(404, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "Não encontrado" }));
  } catch (e) {
    console.error(e);
    send(res, 500, { error: "Erro interno" });
  }
});

function bookingOut(r) {
  return { id: r.id, code: r.code, customer_name: r.customer_name, phone: r.phone, service_id: r.service_id, service_name: r.service_name, service_price: r.service_price, barber_id: r.barber_id, barber_name: r.barber_name, date: r.date, start: toHHMM(r.start_min), end: toHHMM(r.end_min), status: r.status };
}

cleanupBookings();
scheduleCleanup();
server.listen(PORT, () => console.log(`Agendamento Barbearia em http://localhost:${PORT}`));
