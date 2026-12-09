// Agendamento Barbearia — versão Supabase (estática, sem servidor Node)
// Banco: Supabase Postgres. Config em config.js (SUPABASE_URL / SUPABASE_ANON_KEY).
// PINs: guardados só como hash SHA-256 (crypto.subtle), nunca em texto.
const $ = (s) => document.querySelector(s);
// Contato para cotações — ALTERE AQUI: troque o número abaixo pelo seu WhatsApp
const CONTACT_PHONE = "(11) 97306-7369";
const CONTACT_WHATSAPP = "https://wa.me/5511973067369?text=Ol%C3%A1%2C%20Kayque!%20Quero%20uma%20cota%C3%A7%C3%A3o%20do%20app%20Agendamento%20Barbearia.";
const footerHTML = () => `<footer class="creator-footer"><div class="creator-pole"></div><p class="creator-eyebrow">✂ CRIADO POR</p><p class="creator-name">KAYQUE SANTOS</p><p class="creator-text">Quer um sistema de agendamento como este para a sua barbearia?<br>Peça uma cotação.</p><a class="creator-btn" href="${CONTACT_WHATSAPP}" target="_blank" rel="noopener">💬 Contato para cotações &nbsp;·&nbsp; ${CONTACT_PHONE}</a><p class="creator-copy">© 2026 Kayque Santos. Todos os direitos reservados.</p></footer>`;
const app = $("#app");
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const state = { shop: null, pub: null, service: null, barber: null, date: null, time: null, phone: "", adminPin: "", ownerPin: "", ownerLogged: false, admin: null, tab: "agendar", adminTab: "agenda" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Modal bonito (substitui confirm) e aviso (substitui alert)
function confirmDlg(msg, okLabel = "Confirmar") {
  return new Promise((resolve) => {
    const ov = document.createElement("div");
    ov.className = "modal-overlay";
    ov.innerHTML = `<div class="modal-card"><p>${esc(msg)}</p><div class="row"><button class="secondary" id="mCancel">Cancelar</button><button id="mOk">${esc(okLabel)}</button></div></div>`;
    ov.querySelector("#mCancel").onclick = () => { ov.remove(); resolve(false); };
    ov.querySelector("#mOk").onclick = () => { ov.remove(); resolve(true); };
    ov.onclick = (e) => { if (e.target === ov) { ov.remove(); resolve(false); } };
    document.body.appendChild(ov);
  });
}
function toast(msg) {
  document.querySelectorAll(".toast").forEach((el) => el.remove());
  const el = document.createElement("div");
  el.className = "toast"; el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3000);
}
function scrollToStep(id) { const el = document.getElementById(id); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); }

// Status exibido: antes do horário mostra "Aguardando"; quando dá o horário do corte, vira "Confirmado" sozinho
function statusLabel(b) {
  if (b.status === "cancelled") return "Cancelado";
  if (b.status === "completed") return "Concluído";
  if (b.status === "no_show") return "Falta";
  const start = new Date(b.date + "T" + b.start + ":00");
  return new Date() >= start ? "Confirmado" : "Aguardando";
}


// Som de notificação: precisa ser destravado por um toque do usuário
// (o navegador bloqueia áudio sem gesto). O botão "Ativar som" liga o som
// e o botão "Testar som" toca na hora para conferir.
function unlockSound() {
  window._soundUnlocked = true;
  try {
    const ctx = window._audioCtx || (window._audioCtx = new (window.AudioContext || window.webkitAudioContext)());
    if (ctx.state === "suspended") return ctx.resume();
  } catch (e) {}
  return Promise.resolve();
}
function enableSound() {
  state._soundOn = true;
  unlockSound().then(() => { playNotifySound(); toast("Som ligado"); });
}
function playNotifySound() {
  if (!state._soundOn && !window._soundUnlocked) return;
  try {
    const ctx = window._audioCtx || (window._audioCtx = new (window.AudioContext || window.webkitAudioContext)());
    if (ctx.state === "suspended") ctx.resume();
    [880, 1174, 880].forEach((freq, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination);
      o.frequency.value = freq;
      const t0 = ctx.currentTime + i * 0.2;
      g.gain.setValueAtTime(0.2, t0);
      g.gain.exponentialRampToValueAtTime(0.01, t0 + 0.18);
      o.start(t0); o.stop(t0 + 0.2);
    });
  } catch (e) { /* sem som nesse navegador */ }
  try { if (navigator.vibrate) navigator.vibrate([200, 100, 200]); } catch (e) {}
}

// Aviso de WhatsApp para o barbeiro (API do WhatsApp Business, via modelo "agendamento_novo").
// O token e o ID do número são configurados na aba Loja do admin.
async function notifyBarberWhatsApp(barber, customerName, serviceName, date, start) {
  try {
    const token = (state.shop.whatsapp_token || "").trim();
    const phoneId = (state.shop.whatsapp_phone_id || "").trim();
    const to = (barber?.phone || "").replace(/\D/g, "");
    if (!token || !phoneId || !to) return;
    const phone = to.startsWith("55") ? to : "55" + to;
    await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
      method: "POST",
      headers: { "Authorization": "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp", to: phone, type: "template",
        template: { name: "agendamento_novo", language: { code: "pt_BR" },
          components: [{ type: "body", parameters: [
            { type: "text", text: customerName },
            { type: "text", text: serviceName },
            { type: "text", text: fmtDate(date) },
            { type: "text", text: start },
          ] }] },
      }),
    });
  } catch (e) { console.warn("WhatsApp do barbeiro não enviado:", e); }
}
const brl = (v) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
// Data local (não UTC): o fuso da loja é America/Sao_Paulo.
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const nowMin = () => { const n = new Date(); return n.getHours() * 60 + n.getMinutes(); };
const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const fmtDate = (iso) => { const [y, m, d] = iso.split("-"); return `${d}/${m}/${y}`; };
const toMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const toHHMM = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const slugify = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "barbearia";
const genCode = () => Math.random().toString(36).slice(2, 8).toUpperCase();
const uid = () => crypto.randomUUID();
const fav = () => localStorage.getItem("barbearia_favorita") || "";
const setFav = (code) => localStorage.setItem("barbearia_favorita", code);
const toggleFav = (code) => { if (fav() === code) localStorage.removeItem("barbearia_favorita"); else setFav(code); renderShop(); };
const toggleFavList = (code) => { if (fav() === code) localStorage.removeItem("barbearia_favorita"); else setFav(code); showShops(); };

// ---------- Supabase helpers ----------
async function q(table, fn) {
  const { data, error } = await fn(sb.from(table));
  if (error) throw new Error(error.message);
  return data;
}
async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return "sha256:" + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function platformGet(k) {
  const rows = await q("platform", (t) => t.select("value").eq("key", k));
  return rows[0]?.value ?? null;
}
async function platformSet(k, v) {
  const { error } = await sb.from("platform").upsert({ key: k, value: v }, { onConflict: "key" });
  if (error) throw new Error(error.message);
}
async function bumpStat(shopId, date, field) {
  const rows = await q("daily_stats", (t) => t.select("*").eq("shop_id", shopId).eq("date", date));
  if (rows[0]) {
    const { error } = await sb.from("daily_stats").update({ [field]: (rows[0][field] || 0) + 1 }).eq("shop_id", shopId).eq("date", date);
    if (error) throw new Error(error.message);
  } else {
    const row = { shop_id: shopId, date, booked: 0, cancelled: 0, rescheduled: 0, [field]: 1 };
    const { error } = await sb.from("daily_stats").insert(row);
    if (error) throw new Error(error.message);
  }
}
// Limpeza: apaga cancelados e agendamentos com mais de 90 dias.
async function cleanupBookings() {
  const cutoff = addDays(todayISO(), -90);
  await q("bookings", (t) => t.delete().lt("date", cutoff));
  await q("bookings", (t) => t.delete().eq("status", "cancelled"));
  await platformSet("last_cleanup", new Date().toISOString());
}
async function getShop(code) {
  const rows = await q("shops", (t) => t.select("*").eq("code", code));
  return rows[0] || null;
}
async function getShopById(id) {
  const rows = await q("shops", (t) => t.select("*").eq("id", id));
  return rows[0] || null;
}
async function ownerHash() { return platformGet("owner_pin_hash"); }
async function checkOwnerPin(pin) {
  const h = await ownerHash();
  return !!h && !!pin && (await sha256(pin)) === h;
}
// Admin da loja: aceita o PIN da loja OU o PIN master do dono.
async function checkAdminPin(shop, pin) {
  if (!pin) return { ok: false };
  if ((await sha256(pin)) === shop.admin_pin_hash) return { ok: true, master: false };
  const oh = await ownerHash();
  if (oh && (await sha256(pin)) === oh) return { ok: true, master: true };
  return { ok: false };
}
function bookingOut(r) {
  return { id: r.id, code: r.code, customer_name: r.customer_name, phone: r.phone, service_id: r.service_id, service_name: r.service_name, service_price: r.service_price, barber_id: r.barber_id, barber_name: r.barber_name, date: r.date, start: toHHMM(r.start_min), end: toHHMM(r.end_min), status: r.status };
}

// ---------- lista de lojas ----------
async function showShops() {
  const [shops, owner_set] = await Promise.all([
    q("shops", (t) => t.select("id,code,name,tagline,address,active").eq("active", true).order("name")),
    ownerHash().then((h) => !!h),
  ]);
  app.innerHTML = `<img class="hero" src="./hero.webp" alt="Barbearia"><h1>Escolha sua barbearia</h1><p class="sub">Cada barbearia tem seu link, seus serviços e sua agenda. Nada se cruza.</p>
  ${shops.map((s) => `<div class="card shopcard" onclick="openShop('${s.code}')">
    <div class="row"><b>${esc(s.name)}</b><button class="star" onclick="event.stopPropagation();toggleFavList('${s.code}')" title="Salvar como preferida">${fav() === s.code ? "★ Favoritada" : "☆ Favoritar"}</button></div>
    <p class="muted">${esc(s.tagline || "")} ${esc(s.address || "")}</p><p class="muted">Link: #/${esc(s.code)}</p></div>`).join("") || "<p class='muted'>Nenhuma barbearia ativa ainda. O dono do app cadastra a primeira na área do dono.</p>"}
  <footer><a onclick="showOwner()">${owner_set ? "Área do dono do app" : "Área do dono do app — definir PIN do dono"}</a><br><br>${footerHTML()}</footer>`;
}

// ---------- loja (cliente) ----------
async function openShop(code, push = true) {
  const shop = await getShop(code);
  if (!shop || !shop.active) throw new Error("Barbearia não encontrada");
  const [services, barbers, hours] = await Promise.all([
    q("services", (t) => t.select("id,name,price,duration,description").eq("shop_id", shop.id).eq("active", true).order("ord")),
    q("barbers", (t) => t.select("id,name,specialty,phone,color,max_days_ahead").eq("shop_id", shop.id).eq("active", true).order("ord")),
    q("working_hours", (t) => t.select("*").eq("shop_id", shop.id).order("weekday")),
  ]);
  state.shop = shop; state.pub = { shop, services, barbers, hours }; state.service = null; state.barber = null; state.date = null; state.time = null; state.tab = "agendar";
  if (push) location.hash = "#/" + code;
  renderShop();
}
function renderShop() {
  const { shop, services, barbers } = state.pub;
  const tabs = [["agendar", "Agendar"], ["meus", "Meus horários"], ["lista", "Lista do barbeiro"], ["admin", "Admin"]];
  app.innerHTML = `<div class="hero-banner"><img src="./hero.webp" alt="Barbearia"><div class="overlay"><h1>${esc(shop.name)}</h1><p>${esc(shop.tagline || "Tradição e estilo em cada corte")}</p></div></div><div class="row"><button class="secondary" onclick="location.hash='';showShops()">← Trocar de barbearia</button><button class="star" onclick="toggleFav('${shop.code}')" title="Salvar como preferida">${fav() === shop.code ? "★ Favoritada" : "☆ Favoritar"}</button></div>
  <p class="sub">${esc(shop.tagline || "")} ${esc(shop.address || "")}</p>
  <div class="tabs">${tabs.map(([k, l]) => `<button class="${state.tab === k ? "sel" : "secondary"}" onclick="state.tab='${k}';renderShop()">${l}</button>`).join("")}</div>
  <div id="pane"></div><footer><a onclick="showOwner()">Área do dono do app</a><br><br>${footerHTML()}</footer>`;
  if (state.tab === "agendar") renderBook();
  if (state.tab === "meus") renderMine();
  if (state.tab === "admin") renderAdminLogin();
  if (state.tab === "lista") renderBarberList();
}
// Limite de antecedencia: o do barbeiro escolhido, se houver; senao o da loja.
function barberLimit(barberId) {
  const b = barberId && state.pub.barbers.find((x) => x.id === barberId);
  return (b && b.max_days_ahead != null ? b.max_days_ahead : state.shop.max_days_ahead) || 30;
}

function renderBook() {
  const { services, barbers } = state.pub;
  if (!state.service && services.length) state.service = services[0];
  if (!state.date) state.date = todayISO();
  const pane = $("#pane");
  pane.innerHTML = `<h2>Serviço</h2><div id="step-service">${services.map((s) => `<span class="pill free ${state.service?.id === s.id ? "sel" : ""}" onclick="pickService('${s.id}')">${esc(s.name)} — ${brl(s.price)} • ${s.duration} min</span>`).join("") || "<p class='muted'>Nenhum serviço cadastrado ainda.</p>"}</div>
  <h2>Barbeiro</h2><div id="step-barber"><span class="pill free ${!state.barber ? "sel" : ""}" onclick="state.barber=null;state.time=null;renderBook();scrollToStep('step-day')">Sem preferência</span>
  ${barbers.map((b) => `<span class="pill free ${state.barber === b.id ? "sel" : ""}" onclick="state.barber='${b.id}';state.time=null;renderBook();scrollToStep('step-day')">${esc(b.name)}</span>`).join("")}</div>
  <h2>Dia</h2><div id="step-day"><div id="days"></div></div><div id="step-slots"><div id="slots"></div></div><div id="step-form"><div id="form"></div></div>`;
  const days = $("#days");
  days.innerHTML = "<p class='muted'>Buscando dias com horário…</p>";
  buildDays();
}
// Dias sem horário livre nem aparecem: os botões só são criados depois de checar
// a disponibilidade, então o dia de hoje nunca pisca na tela para depois sumir
async function buildDays() {
  if (!state.service) return;
  const days = $("#days"); if (!days) return;
  try {
    const [blocks, bookings] = await Promise.all([
      q("blocks", (x) => x.select("barber_id,date,end_date").eq("shop_id", state.shop.id)),
      q("bookings", (x) => x.select("barber_id,start_min,end_min,date").eq("shop_id", state.shop.id).eq("status", "confirmed").gte("date", todayISO()).lte("date", addDays(todayISO(), 13))),
    ]);
    if (!document.body.contains(days)) return;
    days.innerHTML = "";
    const maxDays = barberLimit(state.barber);
    const dates = Array.from({ length: Math.min(14, maxDays + 1) }, (_, i) => addDays(todayISO(), i));
    const okDates = dates.filter((d) => dayHasSlots(d, blocks, bookings));
    if (okDates.length && !okDates.includes(state.date)) { state.date = okDates[0]; state.time = null; }
    okDates.forEach((d) => {
      const wd = new Date(d + "T12:00:00Z").toLocaleDateString("pt-BR", { weekday: "short" });
      const b = document.createElement("button");
      b.className = state.date === d ? "" : "secondary"; b.textContent = `${wd} ${fmtDate(d)}`;
      b.onclick = () => { state.date = d; state.time = null; renderBook(); loadSlots(); scrollToStep("step-slots"); };
      b.dataset.date = d;
      days.appendChild(b);
    });
    if (state.date) loadSlots();
  } catch (e) { /* sem filtro: mostra todos os dias */ }
}
// Horário por barbeiro: se o barbeiro tem horário próprio, vale o dele;
// se não tem, vale o horário da loja (barber_id vazio).
function hoursFor(barberId, weekday) {
  const hs = state.pub.hours || [];
  return hs.find((h) => h.weekday === weekday && (h.barber_id || "") === (barberId || "")) || hs.find((h) => h.weekday === weekday && !(h.barber_id));
}
// Dias sem horário livre nem aparecem: esconde os dias que já estão lotados/fechados
function dayHasSlots(date, blocks, bookings) {
  const service = state.service;
  const d = new Date(date + "T12:00:00Z");
  if (date > addDays(todayISO(), barberLimit(state.barber))) return false;
  const dur = service.duration;
  const isToday = date === todayISO();
  const barbers = state.barber ? state.pub.barbers.filter((b) => b.id === state.barber) : state.pub.barbers;
  for (const b of barbers) {
    const wh = hoursFor(b.id, d.getUTCDay());
    if (!wh || wh.closed || !wh.open || !wh.close) continue;
    const open = toMin(wh.open), close = toMin(wh.close);
    const lunchS = wh.lunch_start ? toMin(wh.lunch_start) : null;
    const lunchE = wh.lunch_end ? toMin(wh.lunch_end) : null;
    for (let start = open; start + dur <= close; start += 30) {
      if (isToday && start <= nowMin() + 15) continue;
      const end = start + dur;
      if (lunchS !== null && start < lunchE && end > lunchS) continue;
      if (blockCovers(blocks, date, b.id)) continue;
      if (bookings.some((x) => x.date === date && x.barber_id === b.id && x.start_min < end && x.end_min > start)) continue;
      return true;
    }
  }
  return false;
}
async function pickService(id) { state.service = state.pub.services.find((s) => s.id === id); state.time = null; renderBook(); scrollToStep("step-barber"); if (state.date) loadSlots(); }
// Um bloqueio cobre todo o período de date (início) até end_date (fim),
// igual à versão local (date <= dia <= COALESCE(end_date, date)).
// Bloqueios antigos sem end_date valem só o dia de início.
function blockCovers(blocks, date, barberId) {
  return blocks.some((x) => x.date <= date && (x.end_date || x.date) >= date && (!x.barber_id || x.barber_id === barberId));
}
// Disponibilidade: só horários futuros hoje (nunca mostra o que já passou, +15 min de folga).
async function loadSlots() {
  if (!state.service || !state.date) return;
  const box = $("#slots"); box.innerHTML = "<p class='muted'>Buscando horários livres…</p>";
  try {
    const date = state.date, service = state.service;
    const d = new Date(date + "T12:00:00Z");
    if (date > addDays(todayISO(), barberLimit(state.barber))) { box.innerHTML = "<p class='muted'>Fora do prazo de agendamento.</p>"; return; }
    const dur = service.duration;
    const barbers = state.barber ? state.pub.barbers.filter((b) => b.id === state.barber) : state.pub.barbers;
    const [blocks, bookings] = await Promise.all([
      q("blocks", (t) => t.select("barber_id,date,end_date").eq("shop_id", state.shop.id)),
      q("bookings", (t) => t.select("barber_id,start_min,end_min").eq("shop_id", state.shop.id).eq("date", date).eq("status", "confirmed")),
    ]);
    const slots = [];
    const isToday = date === todayISO();
    for (const b of barbers) {
      const wh = hoursFor(b.id, d.getUTCDay());
      if (!wh || wh.closed || !wh.open || !wh.close) continue;
      const open = toMin(wh.open), close = toMin(wh.close);
      const lunchS = wh.lunch_start ? toMin(wh.lunch_start) : null;
      const lunchE = wh.lunch_end ? toMin(wh.lunch_end) : null;
      for (let start = open; start + dur <= close; start += 30) {
        if (isToday && start <= nowMin() + 15) continue; // horário de hoje já passou: nem aparece
        const end = start + dur;
        if (lunchS !== null && start < lunchE && end > lunchS) continue;
        if (blockCovers(blocks, date, b.id)) continue;
        if (bookings.some((x) => x.barber_id === b.id && x.start_min < end && x.end_min > start)) continue;
        slots.push({ start: toHHMM(start), end: toHHMM(end), barber_id: b.id, barber_name: b.name });
      }
    }
    if (!slots.length) { box.innerHTML = "<p class='muted'>Sem horários livres nesse dia.</p>"; return; }
    if (!state.barber) {
      const byBarber = {};
      slots.forEach((s) => { (byBarber[s.barber_id] ||= { name: s.barber_name, slots: [] }).slots.push(s); });
      box.innerHTML = "<h2>Horário</h2><div class=\"slot-cols\">" + Object.values(byBarber).map((g) => `<div class="slot-col"><h3>${esc(g.name)}</h3>` + g.slots.map((s) => `<span class="pill free ${state.time === s.start && state._barber === s.barber_id ? "sel" : ""}" onclick="pickSlot('${s.start}','${s.barber_id}','${esc(s.barber_name)}')">${s.start}</span>`).join("") + "</div>").join("") + "</div>";
    } else {
      box.innerHTML = "<h2>Horário</h2>" + slots.map((s) => `<span class="pill free ${state.time === s.start && state._barber === s.barber_id ? "sel" : ""}" onclick="pickSlot('${s.start}','${s.barber_id}','${esc(s.barber_name)}')">${s.start} — ${esc(s.barber_name)}</span>`).join("");
    }
    renderForm();
  } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
function pickSlot(start, barberId, barberName) { state.time = start; state._barber = barberId; state._barberName = barberName; loadSlots(); renderForm(); scrollToStep("step-form"); }
function renderForm() {
  const f = $("#form"); if (!f || !state.time) return;
  f.innerHTML = `<h2>Seus dados</h2><label>Nome</label><input id="cname" placeholder="Seu nome">
  <label>WhatsApp</label><input id="cphone" placeholder="(11) 99999-9999" value="${esc(state.phone)}">
  <button onclick="doBook()">Confirmar agendamento — ${state.time} • ${esc(state._barberName || "")}</button><p id="msg"></p>`;
}
async function doBook() {
  const name = $("#cname").value.trim(), phone = $("#cphone").value.trim();
  if (!name || !phone) { $("#msg").innerHTML = "<span class='err'>Preencha nome e WhatsApp.</span>"; return; }
  state.phone = phone;
  try {
    const service = state.service, date = state.date, start = toMin(state.time), end = start + service.duration;
    if (date === todayISO() && start <= nowMin() + 15) throw new Error("Esse horário de hoje já passou. Escolha um horário futuro.");
    const limitBarber = (state._barber || state.barber) ? state.pub.barbers.find((b) => b.id === (state._barber || state.barber)) : null;
    if (date > addDays(todayISO(), (limitBarber && limitBarber.max_days_ahead != null ? limitBarber.max_days_ahead : state.shop.max_days_ahead) || 30)) throw new Error("Fora do prazo de agendamento desse barbeiro.");
    const candidates = (state._barber || state.barber) ? [state._barber || state.barber] : state.pub.barbers.map((b) => b.id);
    const blocks = await q("blocks", (t) => t.select("barber_id,date,end_date").eq("shop_id", state.shop.id));
    const bookings = await q("bookings", (t) => t.select("barber_id,start_min,end_min").eq("shop_id", state.shop.id).eq("date", date).eq("status", "confirmed"));
    let chosen = null;
    for (const bid of candidates) {
      const barber = state.pub.barbers.find((b) => b.id === bid); if (!barber) continue;
      if (blockCovers(blocks, date, bid)) continue;
      if (bookings.some((x) => x.barber_id === bid && x.start_min < end && x.end_min > start)) continue;
      chosen = barber; break;
    }
    if (!chosen) throw new Error("Esse horário acabou de ser ocupado. Escolha outro horário.");
    const row = { id: uid(), shop_id: state.shop.id, code: genCode(), customer_name: name, phone: phone.replace(/\D/g, ""), service_id: service.id, service_name: service.name, service_price: service.price, barber_id: chosen.id, barber_name: chosen.name, date, start_min: start, end_min: end, status: "confirmed", created_at: new Date().toISOString() };
    const { error } = await sb.from("bookings").insert(row);
    if (error) throw new Error(error.message);
    await bumpStat(state.shop.id, todayISO(), "booked");
    notifyBarberWhatsApp(chosen, name, service.name, date, toHHMM(start));
    $("#msg").innerHTML = `<span class="ok">Marcado! Código ${row.code} — ${fmtDate(date)} às ${toHHMM(start)} com ${esc(chosen.name)}.</span><br><span class="muted">Você vai para Meus horários em <b id="cd">5</b> segundos…</span>`;
    state.time = null;
    let n = 5;
    const iv = setInterval(() => {
      n--;
      const el = document.getElementById("cd");
      if (n <= 0) { clearInterval(iv); state.tab = "meus"; renderShop(); loadMine(); return; }
      if (el) el.textContent = n;
    }, 1000);
  } catch (e) { $("#msg").innerHTML = `<span class="err">${esc(e.message)}</span>`; }
}

// ---------- lista do dia do barbeiro (sem PIN, atualiza sozinha) ----------
function renderBarberList() {
  const { barbers } = state.pub;
  const pane = $("#pane");
  pane.innerHTML = `<h2>Lista do barbeiro — hoje</h2><p class="muted">Escolha o barbeiro. Só aparece quem está marcado hoje. Quem cancelou ou reagendou para outro dia sai da lista. Atualiza sozinha a cada 10 minutos.</p>
  <div class="row"><button class="secondary" onclick="enableSound()">🔔 Ativar som</button><button class="secondary" onclick="unlockSound().then(()=>{state._soundOn=true;playNotifySound();})">Testar som</button><button class="secondary" onclick="load();loadUpcoming()">Atualizar agora</button></div>
  <label class="prof-label">Profissional</label><select id="blist-barber">${barbers.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join("")}</select>
  <div id="blist"></div>
  <h3>Próximos agendamentos</h3><p class="muted">Quem vem nos próximos dias. Quando chega o dia, já está na Lista do dia.</p>
  <div id="upcoming"></div>`;
  const load = async () => {
    const id = $("#blist-barber")?.value; if (!id) return;
    try {
      const rows = await q("bookings", (t) => t.select("id,customer_name,service_name,start_min,end_min").eq("shop_id", state.shop.id).eq("barber_id", id).eq("date", todayISO()).eq("status", "confirmed").order("start_min"));
      const box = $("#blist"); if (!box) return;
      const barber = barbers.find((b) => b.id === id);
      const bphone = (barber?.phone || "").trim();
      const phoneLine = bphone ? `<br><span class="muted">WhatsApp do barbeiro: ${esc(bphone)}</span>` : "";
      const seen = state._listSeen || (state._listSeen = new Set());
      const fresh = rows.filter((b) => !seen.has(b.id));
      if (seen.size && fresh.length) {
        playNotifySound();
        box.insertAdjacentHTML("beforebegin", `<div class="notify-banner">🔔 Novo agendamento: ${esc(fresh[0].customer_name)} às ${esc(toHHMM(fresh[0].start_min))} — ${esc(fresh[0].service_name)}</div>`);
        setTimeout(() => document.querySelector(".notify-banner")?.remove(), 8000);
      }
      rows.forEach((b) => seen.add(b.id));
      const freshIds = new Set(fresh.map((b) => b.id));
      box.innerHTML = rows.length
        ? `<p class="muted">${esc(barber?.name || "")} — ${fmtDate(todayISO())} • ${rows.length} marcado(s)${phoneLine}</p>` + rows.map(b => `<div class="card${freshIds.has(b.id) ? " new-booking" : ""}"><b>${esc(toHHMM(b.start_min))} – ${esc(toHHMM(b.end_min))}</b> — ${esc(b.customer_name)}<br><span class="muted">${esc(b.service_name)}</span></div>`).join("")
        : `<p class="muted">Nenhum horário marcado hoje para ${esc(barber?.name || "")}.${phoneLine}</p>`;
    } catch (e) { const box = $("#blist"); if (box) box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  };
  pane.addEventListener("pointerdown", () => unlockSound(), { once: true });
  $("#blist-barber").onchange = () => { state._listSeen = new Set(); load(); loadUpcoming(); };
  load(); loadUpcoming();
  clearInterval(state._listTimer); state._listTimer = setInterval(() => { if (state.tab === "lista") { load(); loadUpcoming(); } }, 600000);
}
async function loadUpcoming() {
  const id = $("#blist-barber")?.value; if (!id) return;
  const box = $("#upcoming"); if (!box) return;
  try {
    const rows = await q("bookings", (x) => x.select("id,customer_name,service_name,start_min,end_min,date").eq("shop_id", state.shop.id).eq("barber_id", id).eq("status", "confirmed").gt("date", todayISO()).order("date").order("start_min").limit(60));
    if (!rows.length) { box.innerHTML = "<p class='muted'>Nenhum agendamento nos próximos dias.</p>"; return; }
    const byDate = {};
    rows.forEach((b) => { (byDate[b.date] ||= []).push(b); });
    box.innerHTML = Object.keys(byDate).sort().map((date) => {
      const wd = new Date(date + "T12:00:00Z").toLocaleDateString("pt-BR", { weekday: "long" });
      return `<h3>${wd} — ${fmtDate(date)}</h3>` + byDate[date].map((b) => `<div class="card"><b>${esc(toHHMM(b.start_min))} – ${esc(toHHMM(b.end_min))}</b> — ${esc(b.customer_name)}<br><span class="muted">${esc(b.service_name)}</span></div>`).join("");
    }).join("");
  } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}

// ---------- meus horários ----------
function renderMine() {
  $("#pane").innerHTML = `<h2>Meus horários</h2><p class="muted">Digite o WhatsApp usado para marcar.</p>
  <input id="mphone" placeholder="(11) 99999-9999" value="${esc(state.phone)}">
  <button onclick="loadMine()">Buscar</button><div id="mine"></div>`;
}
async function loadMine() {
  const phone = $("#mphone").value.trim(); state.phone = phone;
  const box = $("#mine");
  try {
    const rows = await q("bookings", (t) => t.select("*").eq("shop_id", state.shop.id).eq("phone", phone.replace(/\D/g, "")).eq("status", "confirmed").gte("date", todayISO()).order("date").order("start_min"));
    const bookings = rows.map(bookingOut); state.mine = bookings;
    if (!bookings.length) { box.innerHTML = "<p class='muted'>Nenhum horário marcado com esse WhatsApp.</p>"; return; }
    box.innerHTML = bookings.map((b) => `<div class="card"><b>${esc(b.service_name)}</b> — ${fmtDate(b.date)} às ${b.start} com ${esc(b.barber_name)}<br>
      <span class="muted">Código ${b.code} • ${brl(b.service_price)}</span><br>
      <button class="secondary" onclick="reschedule('${b.id}')">Reagendar</button>
      <button class="danger" onclick="cancelMine('${b.id}')">Cancelar</button><div id="resched-${b.id}"></div></div>`).join("");
  } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function cancelMine(id) {
  if (!(await confirmDlg("Cancelar esse horário? Ele volta a ficar livre.", "Cancelar horário"))) return;
  const { error } = await sb.from("bookings").update({ status: "cancelled" }).eq("id", id).eq("shop_id", state.shop.id).eq("phone", state.phone.replace(/\D/g, ""));
  if (error) { toast(error.message); return; }
  await bumpStat(state.shop.id, todayISO(), "cancelled");
  loadMine();
}
// Reagendar com painel bonito dentro do app: escolhe o dia e só os horários livres
async function reschedule(id) {
  const b = state.mine?.find((x) => x.id === id); if (!b) return;
  state.resched = { id, date: addDays(todayISO(), 1), time: null };
  const box = $("#resched-" + id); if (!box) return;
  box.innerHTML = `<h3>Reagendar — ${esc(b.service_name)}</h3><p class="muted">Escolha o novo dia e um horário livre com ${esc(b.barber_name)}.</p><div id="rdays"></div><div id="rslots"></div><p id="rmsg"></p><button class="secondary" onclick="loadMine()">Fechar</button>`;
  const days = $("#rdays");
  for (let i = 0; i < 14; i++) {
    const d = addDays(todayISO(), i);
    const wd = new Date(d + "T12:00:00Z").toLocaleDateString("pt-BR", { weekday: "short" });
    const btn = document.createElement("button");
    btn.className = state.resched.date === d ? "" : "secondary"; btn.textContent = `${wd} ${fmtDate(d)}`;
    btn.onclick = () => { state.resched.date = d; state.resched.time = null; reschedule(id); loadReschedSlots(); };
    days.appendChild(btn);
  }
  loadReschedSlots();
}
// Horários livres no Supabase: working_hours da loja, bloqueios e agendamentos
// confirmados desse barbeiro/serviço/dia (sem contar o próprio agendamento).
// Horários passados de hoje nunca aparecem (+15 min de folga).
async function computeFreeSlots(date, service, barberId, excludeId) {
  const d = new Date(date + "T12:00:00Z");
  const wh = hoursFor(barberId, d.getUTCDay());
  if (!wh || wh.closed || !wh.open || !wh.close) return { slots: [], closed: true };
  if (date > addDays(todayISO(), barberLimit(barberId))) return { slots: [], closed: false };
  const open = toMin(wh.open), close = toMin(wh.close);
  const lunchS = wh.lunch_start ? toMin(wh.lunch_start) : null;
  const lunchE = wh.lunch_end ? toMin(wh.lunch_end) : null;
  const dur = service.duration;
  const barber = state.pub.barbers.find((b) => b.id === barberId); if (!barber) return { slots: [], closed: false };
  const blocks = await q("blocks", (t) => t.select("barber_id,date,end_date").eq("shop_id", state.shop.id));
  if (blockCovers(blocks, date, barberId)) return { slots: [], closed: false };
  const bookings = await q("bookings", (t) => t.select("id,barber_id,start_min,end_min").eq("shop_id", state.shop.id).eq("date", date).eq("status", "confirmed"));
  const slots = [];
  const isToday = date === todayISO();
  for (let start = open; start + dur <= close; start += 30) {
    if (isToday && start <= nowMin() + 15) continue; // horário de hoje já passou: nem aparece
    const end = start + dur;
    if (lunchS !== null && start < lunchE && end > lunchS) continue;
    if (bookings.some((x) => x.id !== excludeId && x.barber_id === barberId && x.start_min < end && x.end_min > start)) continue;
    slots.push({ start: toHHMM(start), end: toHHMM(end) });
  }
  return { slots, closed: false };
}
async function loadReschedSlots() {
  const r = state.resched; if (!r) return;
  const b = state.mine?.find((x) => x.id === r.id); if (!b) return;
  const box = $("#rslots"); if (!box) return;
  box.innerHTML = "<p class='muted'>Buscando horários livres…</p>";
  try {
    const service = state.pub.services.find((s) => s.id === b.service_id);
    const { slots, closed } = await computeFreeSlots(r.date, service, b.barber_id, r.id);
    if (closed || !slots.length) { box.innerHTML = "<p class='muted'>Sem horários livres nesse dia.</p>"; return; }
    box.innerHTML = "<h3>Horário</h3>" + slots.map((s) => `<span class="pill free" onclick="confirmReschedule('${s.start}')">${s.start}</span>`).join("");
  } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function confirmReschedule(start) {
  const r = state.resched; if (!r) return;
  try {
    const b = state.mine?.find((x) => x.id === r.id); if (!b) return;
    const service = state.pub.services.find((s) => s.id === b.service_id);
    const sMin = toMin(start), eMin = sMin + (service?.duration || 0);
    if (r.date === todayISO() && sMin <= nowMin() + 15) throw new Error("Esse horário de hoje já passou.");
    const { slots } = await computeFreeSlots(r.date, service, b.barber_id, r.id);
    if (!slots.some((s) => s.start === start)) throw new Error("Esse horário não está mais livre. Escolha outro.");
    const { error } = await sb.from("bookings").update({ date: r.date, start_min: sMin, end_min: eMin }).eq("id", r.id).eq("shop_id", state.shop.id).eq("phone", state.phone.replace(/\D/g, ""));
    if (error) throw new Error(error.message);
    await bumpStat(state.shop.id, todayISO(), "rescheduled");
    loadMine();
  } catch (e) { const m = $("#rmsg"); if (m) m.innerHTML = `<span class="err">${esc(e.message)}</span>`; }
}

// ---------- admin da loja ----------
function renderAdminLogin() {
  $("#pane").innerHTML = `<h2>Admin da loja</h2><p class="muted">PIN da loja — ou PIN master do dono do app, que abre todas as lojas.</p>
  <input id="apin" type="password" inputmode="numeric" placeholder="PIN do admin">
  <button onclick="adminLogin()">Entrar</button><p id="amsg"></p>`;
}
async function adminLogin() {
  const pin = $("#apin").value.trim();
  try {
    const r = await checkAdminPin(state.shop, pin);
    if (!r.ok) throw new Error("PIN incorreto");
    state.adminPin = pin; state.adminMaster = r.master; loadAdmin();
  } catch (e) { $("#amsg").innerHTML = `<span class="err">${esc(e.message)}</span>`; }
}
async function loadAdmin(filterBarber = "") {
  const shop = state.shop;
  const r = await checkAdminPin(shop, state.adminPin);
  if (!r.ok) { renderAdminLogin(); return; }
  const services = await q("services", (t) => t.select("*").eq("shop_id", shop.id).order("ord"));
  const barbers = await q("barbers", (t) => t.select("*").eq("shop_id", shop.id).order("ord"));
  const hours = await q("working_hours", (t) => t.select("*").eq("shop_id", shop.id).order("weekday"));
  const allBlocks = await q("blocks", (t) => t.select("*").eq("shop_id", shop.id).order("date"));
  const blocks = allBlocks.filter((b) => (b.end_date || b.date) >= todayISO());
  const bookings = await q("bookings", (t) => t.select("*").eq("shop_id", shop.id).gte("date", addDays(todayISO(), -1)).order("date").order("start_min"));
  const yesterday = addDays(todayISO(), -1);
  const ystats = await q("daily_stats", (t) => t.select("*").eq("shop_id", shop.id).eq("date", yesterday));
  const a = { master: r.master, shop, services, barbers, hours, blocks, bookings: bookings.map(bookingOut), yesterday: { date: yesterday, booked: ystats[0]?.booked || 0, cancelled: ystats[0]?.cancelled || 0, rescheduled: ystats[0]?.rescheduled || 0 }, last_cleanup: await platformGet("last_cleanup") };
  state.admin = a;
  const tabs = [["agenda", "Agenda"], ["servicos", "Serviços"], ["barbeiros", "Barbeiros"], ["horarios", "Horários"], ["bloqueios", "Bloqueios"], ["loja", "Loja"]];
  $("#pane").innerHTML = `<h2>Painel do admin ${a.master ? "(master)" : ""}</h2>
  <p class="muted">Resumo de ontem (${fmtDate(a.yesterday.date)}): ${a.yesterday.booked} marcaram, ${a.yesterday.cancelled} desmarcaram, ${a.yesterday.rescheduled} reagendaram.</p>
  <div class="tabs">${tabs.map(([k, l]) => `<button class="${state.adminTab === k ? "sel" : "secondary"}" onclick="state.adminTab='${k}';loadAdmin()">${l}</button>`).join("")}</div>
  <div id="apane"></div>`;
  const p = $("#apane");
  if (state.adminTab === "agenda") {
    const list = a.bookings.filter((b) => !filterBarber || b.barber_id === filterBarber);
    p.innerHTML = `<label>Filtrar por barbeiro (só o que tem marcado para ele)</label>
    <select onchange="loadAdmin(this.value)"><option value="">Todos</option>${a.barbers.map((b) => `<option value="${b.id}" ${filterBarber === b.id ? "selected" : ""}>${esc(b.name)}</option>`).join("")}</select>
    <table class="agenda-table"><tr><th>Data</th><th>Hora</th><th>Cliente</th><th>Serviço</th><th>Barbeiro</th><th>Status</th></tr>
    ${list.map((b) => `<tr><td data-label="Data">${fmtDate(b.date)}</td><td data-label="Hora">${b.start}</td><td data-label="Cliente">${esc(b.customer_name)}</td><td data-label="Serviço">${esc(b.service_name)}</td><td data-label="Barbeiro">${esc(b.barber_name)}</td><td data-label="Status">${statusLabel(b)}</td></tr>`).join("")}</table>
    <h3>Marcar manualmente</h3><div class="grid">
    <input id="mdate" type="date" min="${todayISO()}" value="${todayISO()}"><input id="mstart" placeholder="HH:MM" value="10:00">
    <input id="mname" placeholder="Nome do cliente"><input id="mphone2" placeholder="WhatsApp"></div>
    <select id="msvc">${a.services.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join("")}</select>
    <select id="mbar">${a.barbers.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join("")}</select>
    <button onclick="manualBook()">Marcar</button><p id="mmsg"></p>`;
  }
  if (state.adminTab === "servicos") {
    p.innerHTML = a.services.map((s) => `<div class="card"><b>${esc(s.name)}</b> — ${brl(s.price)} • ${s.duration} min ${s.active ? "" : "(inativo)"}
    <br><button class="secondary" onclick="editService('${s.id}')">Editar</button> <button class="danger" onclick="delItem('services','${s.id}')">Excluir</button><div id="edit-svc-${s.id}"></div></div>`).join("") +
    `<h3>Novo serviço</h3><input id="sname" placeholder="Nome"><div class="grid"><input id="sprice" type="number" placeholder="Preço"><input id="sdur" type="number" placeholder="Duração (min)"></div>
    <button onclick="addService()">Salvar serviço</button>`;
  }
  if (state.adminTab === "barbeiros") {
    p.innerHTML = a.barbers.map((b) => `<div class="card"><b>${esc(b.name)}</b> — ${esc(b.specialty || "")} ${b.active ? "" : "(inativo)"}
    <br><span class="muted">WhatsApp: ${esc(b.phone || "não cadastrado")}</span>
    <div class="grid"><input id="bphone-${b.id}" placeholder="WhatsApp do barbeiro" value="${esc(b.phone || "")}"><button class="secondary" onclick="saveBarberPhone('${b.id}')">Salvar número</button></div>
    <label>Dias de antecedência</label><input id="bmax-${b.id}" type="number" value="${b.max_days_ahead ?? 30}">
    <br><button class="danger" onclick="delItem('barbers','${b.id}')">Excluir</button></div>`).join("") +
    `<h3>Novo barbeiro</h3><input id="bname" placeholder="Nome"><input id="bspec" placeholder="Especialidade">
    <input id="bphone" placeholder="WhatsApp do barbeiro (ex.: (11) 99999-9999)">
    <label>Dias de antecedência</label><input id="bmax" type="number" value="30">
    <button onclick="addBarber()">Salvar barbeiro</button>`;
  }
  if (state.adminTab === "horarios") {
    const days = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
    const hb = state._hoursBarber || "";
    const rowFor = (wd) => a.hours.find((h) => h.weekday === wd && (h.barber_id || "") === hb) || a.hours.find((h) => h.weekday === wd && !(h.barber_id));
    p.innerHTML = `<label class="prof-label">Profissional</label><select id="hbar"><option value="">Horário da loja (vale para todos)</option>${a.barbers.map((b) => `<option value="${b.id}" ${hb === b.id ? "selected" : ""}>${esc(b.name)}</option>`).join("")}</select>
    <p class="muted">Se o barbeiro tiver horário próprio, vale o dele. Se não tiver, vale o horário da loja.</p>` +
    [0,1,2,3,4,5,6].map((wd) => { const h = rowFor(wd) || {}; return `<div class="card"><b>${days[wd]}</b><div class="grid">
      <input id="h-open-${wd}" value="${h.open || ""}" placeholder="Abre HH:MM"><input id="h-close-${wd}" value="${h.close || ""}" placeholder="Fecha HH:MM">
      <input id="h-ls-${wd}" value="${h.lunch_start || ""}" placeholder="Almoço início"><input id="h-le-${wd}" value="${h.lunch_end || ""}" placeholder="Almoço fim"></div>
      <label><input type="checkbox" id="h-cl-${wd}" ${h.closed ? "checked" : ""} style="width:auto"> Fechado</label>
      <button onclick="saveHours(${wd})">Salvar</button></div>`; }).join("");
    $("#hbar").onchange = (e) => { state._hoursBarber = e.target.value; loadAdmin(); };
  }
  if (state.adminTab === "bloqueios") {
    p.innerHTML = a.blocks.map((b) => `<div class="card">${fmtDate(b.date)}${b.end_date && b.end_date !== b.date ? " até " + fmtDate(b.end_date) : ""} — ${esc(b.reason || "Bloqueado")} <button class="danger" onclick="delItem('blocks','${b.id}')">Remover</button></div>`).join("") +
    `<h3>Bloquear dia / semana</h3><label>Data início</label><input id="kdate" type="date" value="${todayISO()}"><label>Data fim</label><input id="kend" type="date" value="${todayISO()}"><input id="kreason" placeholder="Motivo (ex.: férias)">
    <select id="kbar"><option value="">Loja toda</option>${a.barbers.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join("")}</select>
    <button onclick="addBlock()">Bloquear</button>`;
  }
  if (state.adminTab === "loja") {
    const s = a.shop;
    p.innerHTML = `<label>Nome da loja</label><input id="lname" value="${esc(s.name)}">
    <label>WhatsApp</label><input id="lwa" value="${esc(s.whatsapp || "")}">
    <label>Dias de antecedência para agendar</label><input id="lmax" type="number" value="${s.max_days_ahead}">
    <h3>Aviso de WhatsApp para o barbeiro</h3><p class="muted">Quando alguém marca, o barbeiro recebe a mensagem no WhatsApp dele. Preencha com os dados da API do WhatsApp Business.</p>
    <label>Token da API do WhatsApp</label><input id="lwat" type="password" placeholder="Token de acesso" value="${esc(s.whatsapp_token || "")}">
    <label>ID do número do WhatsApp</label><input id="lwap" placeholder="ID do número (phone number ID)" value="${esc(s.whatsapp_phone_id || "")}">
    <button onclick="saveSettings()">Salvar dados da loja</button>
    <h3>Trocar PIN do admin</h3><p class="muted">Exige o PIN atual. O dono do app não vê nem redefine esse PIN — só o PIN master abre o painel.</p>
    <input id="pcurr" type="password" placeholder="PIN atual"><input id="pnew" type="password" placeholder="Novo PIN"><input id="pconf" type="password" placeholder="Confirmar novo PIN">
    <button onclick="changePin()">Trocar PIN</button><p id="pmsg"></p>`;
  }
}
async function setStatus(id, status) {
  const { error } = await sb.from("bookings").update({ status }).eq("id", id).eq("shop_id", state.shop.id);
  if (error) { toast(error.message); return; }
  if (status === "cancelled") await bumpStat(state.shop.id, todayISO(), "cancelled");
  loadAdmin();
}
async function delItem(kind, id) {
  if (!(await confirmDlg("Excluir?", "Excluir"))) return;
  const { error } = await sb.from(kind).delete().eq("id", id).eq("shop_id", state.shop.id);
  if (error) { toast(error.message); return; }
  loadAdmin();
}
async function editService(id) {
  const s = state.admin.services.find((x) => x.id === id); if (!s) return;
  const box = $("#edit-svc-" + id); if (!box) return;
  box.innerHTML = `<h3>Editar corte</h3><input id="ename-${id}" value="${esc(s.name)}"><div class="grid"><input id="eprice-${id}" type="number" value="${s.price}"><input id="edur-${id}" type="number" value="${s.duration}"></div>
  <button onclick="saveService('${id}')">Salvar alterações</button>`;
}
async function saveService(id) {
  const { error } = await sb.from("services").update({ name: $("#ename-" + id).value, price: Number($("#eprice-" + id).value) || 0, duration: Number($("#edur-" + id).value) || 30 }).eq("id", id).eq("shop_id", state.shop.id);
  if (error) { toast(error.message); return; }
  loadAdmin();
}
async function addService() {
  const { error } = await sb.from("services").insert({ id: uid(), shop_id: state.shop.id, name: $("#sname").value, price: Number($("#sprice").value) || 0, duration: Number($("#sdur").value) || 30, description: "", ord: 99 });
  if (error) { toast(error.message); return; }
  loadAdmin();
}
async function addBarber() {
  const { error } = await sb.from("barbers").insert({ id: uid(), shop_id: state.shop.id, name: $("#bname").value, specialty: $("#bspec").value, phone: $("#bphone")?.value || "", color: "#f59e0b", max_days_ahead: Number($("#bmax")?.value) || 30, ord: 99 });
  if (error) { toast(error.message); return; }
  loadAdmin();
}
async function saveBarberPhone(id) {
  const phone = $("#bphone-" + id)?.value || "";
  const max_days_ahead = Number($("#bmax-" + id)?.value) || 30;
  const { error } = await sb.from("barbers").update({ phone, max_days_ahead }).eq("id", id).eq("shop_id", state.shop.id);
  if (error) { toast(error.message); return; }
  toast("Dados do barbeiro salvos.");
  loadAdmin();
}
async function saveHours(wd) {
  const bid = state._hoursBarber || "";
  const vals = { open: $("#h-open-" + wd).value || null, close: $("#h-close-" + wd).value || null, lunch_start: $("#h-ls-" + wd).value || null, lunch_end: $("#h-le-" + wd).value || null, closed: $("#h-cl-" + wd).checked };
  const ex = await q("working_hours", (x) => x.select("id").eq("shop_id", state.shop.id).eq("weekday", wd).eq("barber_id", bid));
  const { error } = ex.length
    ? await sb.from("working_hours").update(vals).eq("id", ex[0].id)
    : await sb.from("working_hours").insert({ id: uid(), shop_id: state.shop.id, weekday: wd, barber_id: bid, ...vals });
  if (error) { toast(error.message); return; }
  loadAdmin();
}
async function addBlock() {
  const { error } = await sb.from("blocks").insert({ id: uid(), shop_id: state.shop.id, date: $("#kdate").value, end_date: $("#kend")?.value || $("#kdate").value, barber_id: $("#kbar").value || null, reason: $("#kreason").value, created_at: new Date().toISOString() });
  if (error) { toast(error.message); return; }
  loadAdmin();
}
async function saveSettings() {
  const { error } = await sb.from("shops").update({ name: $("#lname").value, whatsapp: $("#lwa").value, max_days_ahead: Number($("#lmax").value), whatsapp_token: $("#lwat").value, whatsapp_phone_id: $("#lwap").value }).eq("id", state.shop.id);
  if (!error) { state.shop.whatsapp_token = $("#lwat").value; state.shop.whatsapp_phone_id = $("#lwap").value; }
  if (error) { toast(error.message); return; }
  toast("Salvo");
}
async function changePin() {
  const cur = $("#pcurr").value, nw = $("#pnew").value, cf = $("#pconf").value;
  if (nw !== cf) { $("#pmsg").innerHTML = "<span class='err'>O novo PIN e a confirmação não batem.</span>"; return; }
  if (!nw || nw.length < 4) { $("#pmsg").innerHTML = "<span class='err'>O novo PIN precisa ter ao menos 4 dígitos.</span>"; return; }
  const r = await checkAdminPin(state.shop, cur);
  if (!r.ok) { $("#pmsg").innerHTML = "<span class='err'>PIN atual incorreto.</span>"; return; }
  const { error } = await sb.from("shops").update({ admin_pin_hash: await sha256(nw) }).eq("id", state.shop.id);
  if (error) { $("#pmsg").innerHTML = `<span class="err">${esc(error.message)}</span>`; return; }
  $("#pmsg").innerHTML = "<span class='ok'>PIN trocado. Use o novo PIN no próximo login.</span>"; state.adminPin = nw; state.shop.admin_pin_hash = await sha256(nw);
}
async function manualBook() {
  try {
    const service = state.admin.services.find((s) => s.id === $("#msvc").value);
    const barber = state.admin.barbers.find((b) => b.id === $("#mbar").value);
    if (!service || !barber) throw new Error("Serviço ou barbeiro inválido");
    const date = $("#mdate").value, start = toMin($("#mstart").value), end = start + service.duration;
    if (!date || date < todayISO()) throw new Error("Data no passado.");
    if (date === todayISO() && start <= nowMin() + 15) throw new Error("Esse horário de hoje já passou.");
    if (date > addDays(todayISO(), barberLimit(barber.id))) throw new Error("Fora do prazo de agendamento desse barbeiro.");
    const wh = hoursFor(barber.id, new Date(date + "T12:00:00Z").getUTCDay());
    if (!wh || wh.closed || !wh.open || !wh.close) throw new Error("Loja fechada nesse dia.");
    if (start < toMin(wh.open) || end > toMin(wh.close)) throw new Error("Fora do horário de funcionamento.");
    if (wh.lunch_start && wh.lunch_end && start < toMin(wh.lunch_end) && end > toMin(wh.lunch_start)) throw new Error("Horário de almoço.");
    const blocks = await q("blocks", (x) => x.select("barber_id,date,end_date").eq("shop_id", state.shop.id));
    if (blockCovers(blocks, date, barber.id)) throw new Error("Barbeiro bloqueado nesse dia.");
    const clash = await q("bookings", (t) => t.select("id").eq("shop_id", state.shop.id).eq("barber_id", barber.id).eq("date", date).eq("status", "confirmed").lt("start_min", end).gt("end_min", start));
    if (clash.length) throw new Error("Esse horário já está ocupado");
    const row = { id: uid(), shop_id: state.shop.id, code: genCode(), customer_name: $("#mname").value, phone: String($("#mphone2").value || "").replace(/\D/g, ""), service_id: service.id, service_name: service.name, service_price: service.price, barber_id: barber.id, barber_name: barber.name, date, start_min: start, end_min: end, status: "confirmed", created_at: new Date().toISOString() };
    const { error } = await sb.from("bookings").insert(row);
    if (error) throw new Error(error.message);
    await bumpStat(state.shop.id, todayISO(), "booked");
    notifyBarberWhatsApp(barber, $("#mname").value, service.name, date, $("#mstart").value);
    $("#mmsg").innerHTML = "<span class='ok'>Marcado.</span>"; loadAdmin();
  } catch (e) { $("#mmsg").innerHTML = `<span class="err">${esc(e.message)}</span>`; }
}

// ---------- dono do app ----------
async function showOwner() {
  const owner_set = !!(await ownerHash());
  const last_cleanup = await platformGet("last_cleanup");
  if (!owner_set) {
    app.innerHTML = `<h1>Área do dono do app</h1><p class="sub">Primeiro acesso: defina o seu PIN de dono. Ele é o PIN master — abre o painel de admin de todas as lojas.</p>
    <input id="opin" type="password" placeholder="Crie o PIN do dono (mín. 4 dígitos)">
    <button onclick="setupOwner()">Definir PIN do dono</button><p id="omsg"></p>${footerHTML()}`;
    return;
  }
  if (!state.ownerLogged) {
    app.innerHTML = `<h1>Área do dono do app</h1><p class="sub">Só o dono do app entra aqui, com o PIN de dono.</p>
    <input id="opin" type="password" placeholder="PIN do dono">
    <button onclick="ownerLogin()">Entrar</button><p id="omsg"></p>${footerHTML()}`;
    return;
  }
  const shops = await q("shops", (t) => t.select("*").order("name"));
  app.innerHTML = `<h1>Área do dono do app</h1><p class="muted">Última limpeza automática: ${last_cleanup ? new Date(last_cleanup).toLocaleString("pt-BR") : "ainda não rodou"}</p>
  <h2>Criar barbearia nova</h2><input id="nname" placeholder="Nome da barbearia"><input id="ncode" placeholder="Código do link (ex.: barbearia-do-ze)">
  <input id="npin" type="password" placeholder="PIN inicial do admin">
  <label><input type="checkbox" id="ntemplate" checked style="width:auto"> Carregar serviços e barbeiros de exemplo</label>
  <button onclick="createShop()">Criar loja</button><p id="nmsg"></p>
  <h2>Lojas</h2>${shops.map((s) => `<div class="card"><b>${esc(s.name)}</b> — #/${esc(s.code)} — ${s.active ? "ativa" : "desativada"}<br>
  <button class="secondary" onclick="openShop('${s.code}')">Abrir painel (master)</button>
  <button class="secondary" onclick="ownerShopAction('${s.id}','${s.active ? "deactivate" : "reactivate"}')">${s.active ? "Desativar" : "Reativar"}</button>
  <button class="secondary" onclick="ownerShopAction('${s.id}','reset')">Resetar</button>
  <button class="danger" onclick="ownerShopAction('${s.id}','delete')">Excluir loja</button></div>`).join("")}
  <button class="secondary" onclick="runCleanup()">Rodar limpeza agora</button>
  <button class="secondary" onclick="showShops()">Voltar às barbearias</button>${footerHTML()}`;
}
async function setupOwner() {
  try {
    if (await ownerHash()) throw new Error("PIN do dono já definido");
    const pin = $("#opin").value;
    if (!pin || pin.length < 4) throw new Error("PIN do dono precisa ter ao menos 4 dígitos");
    await platformSet("owner_pin_hash", await sha256(pin));
    state.ownerPin = pin; state.ownerLogged = true; showOwner();
  } catch (e) { $("#omsg").innerHTML = `<span class="err">${esc(e.message)}</span>`; }
}
async function ownerLogin() {
  try {
    const pin = $("#opin").value;
    if (!(await checkOwnerPin(pin))) throw new Error("PIN incorreto");
    state.ownerPin = pin; state.ownerLogged = true; showOwner();
  } catch (e) { $("#omsg").innerHTML = `<span class="err">${esc(e.message)}</span>`; }
}
async function createShop() {
  try {
    if (!(await checkOwnerPin(state.ownerPin))) throw new Error("PIN do dono incorreto");
    const name = $("#nname").value.trim();
    const adminPin = $("#npin").value;
    if (!name) throw new Error("Nome da barbearia obrigatório");
    if (!adminPin || adminPin.length < 4) throw new Error("PIN inicial do admin precisa ter ao menos 4 dígitos");
    let code = slugify($("#ncode").value || name);
    let n = 2;
    while (await getShop(code)) code = `${slugify(name)}-${n++}`;
    const id = uid();
    const { error } = await sb.from("shops").insert({ id, code, name, tagline: "", address: "", whatsapp: "", instagram: "", admin_pin_hash: await sha256(adminPin), max_days_ahead: 30, created_at: new Date().toISOString() });
    if (error) throw new Error(error.message);
    const defaults = [[1, "09:00", "19:00"], [2, "09:00", "19:00"], [3, "09:00", "19:00"], [4, "09:00", "19:00"], [5, "09:00", "19:00"], [6, "09:00", "17:00"], [0, null, null]];
    for (const [wd, o, c] of defaults) {
      await sb.from("working_hours").insert({ id: uid(), shop_id: id, weekday: wd, open: o, close: c, lunch_start: wd === 0 ? null : "12:00", lunch_end: wd === 0 ? null : "13:00", closed: wd === 0 });
    }
    if ($("#ntemplate").checked) {
      const svcs = [["Corte social", 45, 40], ["Degradê", 50, 40], ["Barba", 35, 30], ["Corte + Barba", 75, 70], ["Sobrancelha", 20, 15], ["Pigmentação", 60, 45]];
      for (let i = 0; i < svcs.length; i++) await sb.from("services").insert({ id: uid(), shop_id: id, name: svcs[i][0], price: svcs[i][1], duration: svcs[i][2], ord: i });
      for (let i = 0; i < 2; i++) await sb.from("barbers").insert({ id: uid(), shop_id: id, name: `Barbeiro ${i + 1}`, specialty: i === 0 ? "Cortes clássicos" : "Degradê e barba", ord: i });
    }
    $("#nmsg").innerHTML = "<span class='ok'>Loja criada.</span>"; showOwner();
  } catch (e) { $("#nmsg").innerHTML = `<span class="err">${esc(e.message)}</span>`; }
}
async function ownerShopAction(id, action) {
  if (!(await checkOwnerPin(state.ownerPin))) { toast("PIN do dono incorreto"); return; }
  if ((action === "delete" || action === "reset") && !(await confirmDlg(action === "delete" ? "Excluir essa loja de vez?" : "Resetar essa loja (apaga serviços, barbeiros e agendamentos)?", action === "delete" ? "Excluir loja" : "Resetar loja"))) return;
  if (action === "deactivate") await sb.from("shops").update({ active: false }).eq("id", id);
  if (action === "reactivate") await sb.from("shops").update({ active: true }).eq("id", id);
  if (action === "reset") {
    for (const t of ["bookings", "blocks", "services", "barbers", "daily_stats"]) await sb.from(t).delete().eq("shop_id", id);
  }
  if (action === "delete") await sb.from("shops").delete().eq("id", id);
  showOwner();
}
async function runCleanup() {
  await cleanupBookings();
  toast("Limpeza feita.");
  showOwner();
}

// ---------- início ----------
(async () => {
  cleanupBookings().catch(() => { /* banco ainda sem tabelas? rode o supabase.sql */ }); // em segundo plano, sem travar a abertura
  const hash = location.hash.replace(/^#\/?/, "");
  if (hash === "dono") return showOwner();
  if (hash) { try { return await openShop(hash, false); } catch { /* cai para a lista */ } }
  if (fav()) { try { return await openShop(fav(), false); } catch { /* cai para a lista */ } }
  showShops();
})();
