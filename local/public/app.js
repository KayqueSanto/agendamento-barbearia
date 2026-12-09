// Agendamento Barbearia — interface (cliente, admin da loja e dono do app).
const $ = (s) => document.querySelector(s);
// Contato para cotações — ALTERE AQUI: troque o número abaixo pelo seu WhatsApp
const CONTACT_PHONE = "(11) 97306-7369";
const CONTACT_WHATSAPP = "https://wa.me/5511973067369?text=Ol%C3%A1%2C%20Kayque!%20Quero%20uma%20cota%C3%A7%C3%A3o%20do%20app%20Agendamento%20Barbearia.";
const footerHTML = () => `<footer class="creator-footer"><div class="creator-pole"></div><p class="creator-eyebrow">✂ CRIADO POR</p><p class="creator-name">KAYQUE SANTOS</p><p class="creator-text">Quer um sistema de agendamento como este para a sua barbearia?<br>Peça uma cotação.</p><a class="creator-btn" href="${CONTACT_WHATSAPP}" target="_blank" rel="noopener">💬 Contato para cotações &nbsp;·&nbsp; ${CONTACT_PHONE}</a><p class="creator-copy">© 2026 Kayque Santos. Todos os direitos reservados.</p></footer>`;
const app = $("#app");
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
const brl = (v) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const todayISO = () => new Date().toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const fmtDate = (iso) => { const [y, m, d] = iso.split("-"); return `${d}/${m}/${y}`; };
async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "Erro");
  return j;
}
const fav = () => localStorage.getItem("barbearia_favorita") || "";
const setFav = (code) => localStorage.setItem("barbearia_favorita", code);
const toggleFav = (code) => { if (fav() === code) localStorage.removeItem("barbearia_favorita"); else setFav(code); renderShop(); };
const toggleFavList = (code) => { if (fav() === code) localStorage.removeItem("barbearia_favorita"); else setFav(code); showShops(); };

// ---------- lista de lojas ----------
async function showShops() {
  const { shops } = await api("/api/shops");
  const { owner_set } = await api("/api/owner/status");
  app.innerHTML = `<img class="hero" src="/hero.webp" alt="Barbearia"><h1>Escolha sua barbearia</h1><p class="sub">Cada barbearia tem seu link, seus serviços e sua agenda. Nada se cruza.</p>
  ${shops.map((s) => `<div class="card shopcard" onclick="openShop('${s.code}')">
    <div class="row"><b>${esc(s.name)}</b><button class="star" onclick="event.stopPropagation();toggleFavList('${s.code}')" title="Salvar como preferida">${fav() === s.code ? "★ Favoritada" : "☆ Favoritar"}</button></div>
    <p class="muted">${esc(s.tagline || "")} ${esc(s.address || "")}</p><p class="muted">Link: #/${esc(s.code)}</p></div>`).join("") || "<p class='muted'>Nenhuma barbearia ativa ainda. O dono do app cadastra a primeira na área do dono.</p>"}
  <footer><a onclick="showOwner()">${owner_set ? "Área do dono do app" : "Área do dono do app — definir PIN do dono"}</a><br><br>${footerHTML()}</footer>`;
}

// ---------- loja (cliente) ----------
async function openShop(code, push = true) {
  const pub = await api(`/api/shops/${code}`);
  state.shop = pub.shop; state.pub = pub; state.service = null; state.barber = null; state.date = null; state.time = null; state.tab = "agendar";
  if (push) location.hash = "#/" + code;
  renderShop();
}
function renderShop() {
  const { shop, services, barbers } = state.pub;
  const tabs = [["agendar", "Agendar"], ["meus", "Meus horários"], ["lista", "Lista do barbeiro"], ["admin", "Admin"]];
  app.innerHTML = `<div class="hero-banner"><img src="/hero.webp" alt="Barbearia"><div class="overlay"><h1>${esc(shop.name)}</h1><p>${esc(shop.tagline || "Tradição e estilo em cada corte")}</p></div></div><div class="row"><button class="secondary" onclick="location.hash='';showShops()">← Trocar de barbearia</button><button class="star" onclick="toggleFav('${shop.code}')" title="Salvar/remover como preferida">${fav() === shop.code ? "★ Favoritada" : "☆ Favoritar"}</button></div>
  <p class="sub">${esc(shop.tagline || "")} ${esc(shop.address || "")}</p>
  <div class="tabs">${tabs.map(([k, l]) => `<button class="${state.tab === k ? "sel" : "secondary"}" onclick="state.tab='${k}';renderShop()">${l}</button>`).join("")}</div>
  <div id="pane"></div><footer><a onclick="showOwner()">Área do dono do app</a><br><br>${footerHTML()}</footer>`;
  if (state.tab === "agendar") renderBook();
  if (state.tab === "meus") renderMine();
  if (state.tab === "admin") renderAdminLogin();
  if (state.tab === "lista") renderBarberList();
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
  const dates = Array.from({ length: 14 }, (_, i) => addDays(todayISO(), i));
  const results = await Promise.all(dates.map(async (d) => {
    try {
      const r = await api(`/api/shops/${state.shop.code}/availability?date=${d}&serviceId=${state.service.id}${state.barber ? "&barberId=" + state.barber : ""}`);
      return { date: d, ok: !r.closed && !r.out_of_range && r.slots && r.slots.length > 0 };
    } catch (e) { return { date: d, ok: true }; }
  }));
  if (!document.body.contains(days)) return;
  days.innerHTML = "";
  const firstOk = results.find((r) => r.ok);
  if (firstOk && !results.find((r) => r.date === state.date && r.ok)) { state.date = firstOk.date; state.time = null; }
  results.filter((r) => r.ok).forEach((r) => {
    const d = r.date;
    const wd = new Date(d + "T12:00:00Z").toLocaleDateString("pt-BR", { weekday: "short" });
    const b = document.createElement("button");
    b.className = state.date === d ? "" : "secondary"; b.textContent = `${wd} ${fmtDate(d)}`;
    b.onclick = () => { state.date = d; state.time = null; renderBook(); loadSlots(); scrollToStep("step-slots"); };
    b.dataset.date = d;
    days.appendChild(b);
  });
  if (state.date) loadSlots();
}
async function pickService(id) { state.service = state.pub.services.find((s) => s.id === id); state.time = null; renderBook(); scrollToStep("step-barber"); if (state.date) loadSlots(); }
async function loadSlots() {
  if (!state.service || !state.date) return;
  const box = $("#slots"); box.innerHTML = "<p class='muted'>Buscando horários livres…</p>";
  try {
    const { slots, closed, out_of_range } = await api(`/api/shops/${state.shop.code}/availability?date=${state.date}&serviceId=${state.service.id}${state.barber ? "&barberId=" + state.barber : ""}`);
    if (closed) { box.innerHTML = "<p class='muted'>Fechado nesse dia.</p>"; return; }
    if (out_of_range) { box.innerHTML = "<p class='muted'>Fora do prazo de agendamento desta loja.</p>"; return; }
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
    const { booking } = await api(`/api/shops/${state.shop.code}/bookings`, { method: "POST", body: JSON.stringify({ customerName: name, phone, serviceId: state.service.id, barberId: state._barber || state.barber || null, date: state.date, start: state.time }) });
    $("#msg").innerHTML = `<span class="ok">Marcado! Código ${booking.code} — ${fmtDate(booking.date)} às ${booking.start} com ${esc(booking.barber_name)}.</span><br><span class="muted">Você vai para Meus horários em <b id="cd">5</b> segundos…</span>`;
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


// ---------- lista do dia do barbeiro (só com o PIN da loja, atualiza sozinha) ----------
// O PIN da lista fica só na sessão da aba (sessionStorage): fechou a aba, pede de novo.
// O PIN é conferido no servidor a cada chamada; o navegador nunca decide sozinho.
function listPinKey() { return "blist_pin_" + state.shop.code; }
function listPin() { return sessionStorage.getItem(listPinKey()) || ""; }
function renderBarberList() {
  clearInterval(state._listTimer);
  const pane = $("#pane");
  if (!listPin()) {
    pane.innerHTML = `<h2>Lista do barbeiro — hoje</h2><p class="muted">Só o barbeiro vê essa lista. Digite o PIN da loja — ou o PIN master do dono do app, que abre todas as lojas.</p>
    <input id="lpin" type="password" inputmode="numeric" placeholder="PIN da loja">
    <button id="lpin-enter">Entrar</button><p id="lmsg"></p>`;
    const go = async () => {
      const pin = $("#lpin").value.trim();
      if (!pin) return;
      try {
        await api(`/api/shops/${state.shop.code}/barber/login`, { method: "POST", body: JSON.stringify({ pin }) });
        sessionStorage.setItem(listPinKey(), pin);
        renderBarberList();
      } catch (e) { const m = $("#lmsg"); if (m) m.innerHTML = `<span class="err">${esc(e.message)}</span>`; }
    };
    $("#lpin-enter").onclick = go;
    $("#lpin").addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    $("#lpin").focus();
    return;
  }
  const { barbers } = state.pub;
  pane.innerHTML = `<h2>Lista do barbeiro — hoje</h2><p class="muted">Escolha o barbeiro. Só aparece quem está marcado hoje. Quem cancelou ou reagendou para outro dia sai da lista. Atualiza sozinha a cada 10 minutos.</p>
  <div class="row"><button class="secondary" onclick="enableSound()">🔔 Ativar som</button><button class="secondary" onclick="unlockSound().then(()=>{state._soundOn=true;playNotifySound();})">Testar som</button><button class="secondary" id="blist-refresh">Atualizar agora</button><button class="secondary" id="blist-exit">Sair da lista</button></div>
  <label class="prof-label">Profissional</label><select id="blist-barber">${barbers.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join("")}</select>
  <div id="blist"></div>
  <h3>Próximos agendamentos</h3><p class="muted">Quem vem nos próximos dias. Quando chega o dia, já está na Lista do dia.</p>
  <div id="upcoming"></div>`;
  const load = async () => {
    const id = $("#blist-barber")?.value; if (!id) return;
    try {
      const d = await api(`/api/shops/${state.shop.code}/today?barberId=${id}&pin=${encodeURIComponent(listPin())}`);
      const box = $("#blist"); if (!box) return;
      const seen = state._listSeen || (state._listSeen = new Set());
      const fresh = d.bookings.filter((b) => !seen.has(b.id));
      if (seen.size && fresh.length) {
        playNotifySound();
        box.insertAdjacentHTML("beforebegin", `<div class="notify-banner">🔔 Novo agendamento: ${esc(fresh[0].name)} às ${esc(fresh[0].start)} — ${esc(fresh[0].service)}</div>`);
        setTimeout(() => document.querySelector(".notify-banner")?.remove(), 8000);
      }
      d.bookings.forEach((b) => seen.add(b.id));
      const freshIds = new Set(fresh.map((b) => b.id));
      box.innerHTML = d.bookings.length
        ? `<p class="muted">${esc(d.barber)}${d.barber_phone ? " • " + esc(d.barber_phone) : ""} — ${fmtDate(d.date)} • ${d.bookings.length} marcado(s)</p>` + d.bookings.map(b => `<div class="card${freshIds.has(b.id) ? " new-booking" : ""}"><b>${esc(b.start)} – ${esc(b.end)}</b> — ${esc(b.name)}<br><span class="muted">${esc(b.service)}</span></div>`).join("")
        : `<p class="muted">Nenhum horário marcado hoje para ${esc(d.barber)}.</p>`;
    } catch (e) {
      if (/PIN/i.test(e.message)) { sessionStorage.removeItem(listPinKey()); renderBarberList(); return; }
      const box = $("#blist"); if (box) box.innerHTML = `<p class="err">${esc(e.message)}</p>`;
    }
  };
  pane.addEventListener("pointerdown", () => unlockSound(), { once: true });
  $("#blist-barber").onchange = () => { state._listSeen = new Set(); load(); loadUpcoming(); };
  $("#blist-refresh").onclick = () => { load(); loadUpcoming(); };
  $("#blist-exit").onclick = () => { sessionStorage.removeItem(listPinKey()); clearInterval(state._listTimer); renderBarberList(); };
  load(); loadUpcoming();
  clearInterval(state._listTimer); state._listTimer = setInterval(() => { if (state.tab === "lista") { load(); loadUpcoming(); } }, 600000);
}
async function loadUpcoming() {
  const id = $("#blist-barber")?.value; if (!id) return;
  const box = $("#upcoming"); if (!box) return;
  try {
    const d = await api(`/api/shops/${state.shop.code}/upcoming?barberId=${id}&pin=${encodeURIComponent(listPin())}`);
    if (!d.bookings.length) { box.innerHTML = "<p class='muted'>Nenhum agendamento nos próximos dias.</p>"; return; }
    const byDate = {};
    d.bookings.forEach((b) => { (byDate[b.date] ||= []).push(b); });
    box.innerHTML = Object.keys(byDate).sort().map((date) => {
      const wd = new Date(date + "T12:00:00Z").toLocaleDateString("pt-BR", { weekday: "long" });
      return `<h3>${wd} — ${fmtDate(date)}</h3>` + byDate[date].map((b) => `<div class="card"><b>${esc(b.start)} – ${esc(b.end)}</b> — ${esc(b.name)}<br><span class="muted">${esc(b.service)}</span></div>`).join("");
    }).join("");
  } catch (e) {
    if (/PIN/i.test(e.message)) { sessionStorage.removeItem(listPinKey()); renderBarberList(); return; }
    box.innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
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
    const { bookings } = await api(`/api/shops/${state.shop.code}/bookings?phone=${encodeURIComponent(phone)}`); state.mine = bookings;
    if (!bookings.length) { box.innerHTML = "<p class='muted'>Nenhum horário marcado com esse WhatsApp.</p>"; return; }
    box.innerHTML = bookings.map((b) => `<div class="card"><b>${esc(b.service_name)}</b> — ${fmtDate(b.date)} às ${b.start} com ${esc(b.barber_name)}<br>
      <span class="muted">Código ${b.code} • ${brl(b.service_price)}</span><br>
      <button class="secondary" onclick="reschedule('${b.id}')">Reagendar</button>
      <button class="danger" onclick="cancelMine('${b.id}')">Cancelar</button><div id="resched-${b.id}"></div></div>`).join("");
  } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function cancelMine(id) {
  if (!(await confirmDlg("Cancelar esse horário? Ele volta a ficar livre.", "Cancelar horário"))) return;
  await api(`/api/shops/${state.shop.code}/bookings/${id}/cancel`, { method: "POST", body: JSON.stringify({ phone: state.phone }) });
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
async function loadReschedSlots() {
  const r = state.resched; if (!r) return;
  const b = state.mine?.find((x) => x.id === r.id); if (!b) return;
  const box = $("#rslots"); if (!box) return;
  box.innerHTML = "<p class='muted'>Buscando horários livres…</p>";
  try {
    const { slots, closed } = await api(`/api/shops/${state.shop.code}/availability?date=${r.date}&serviceId=${b.service_id}&barberId=${b.barber_id}`);
    if (closed || !slots.length) { box.innerHTML = "<p class='muted'>Sem horários livres nesse dia.</p>"; return; }
    box.innerHTML = "<h3>Horário</h3>" + slots.map((s) => `<span class="pill free" onclick="confirmReschedule('${s.start}')">${s.start}</span>`).join("");
  } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function confirmReschedule(start) {
  const r = state.resched; if (!r) return;
  try {
    await api(`/api/shops/${state.shop.code}/bookings/${r.id}/reschedule`, { method: "POST", body: JSON.stringify({ phone: state.phone, date: r.date, start }) });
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
    const r = await api(`/api/shops/${state.shop.code}/admin/login`, { method: "POST", body: JSON.stringify({ pin }) });
    state.adminPin = pin; state.adminMaster = r.master; loadAdmin();
  } catch (e) { $("#amsg").innerHTML = `<span class="err">${esc(e.message)}</span>`; }
}
async function loadAdmin(filterBarber = "") {
  const a = await api(`/api/shops/${state.shop.code}/admin/state?pin=${encodeURIComponent(state.adminPin)}`);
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
    p.innerHTML = a.barbers.map((b) => `<div class="card"><b>${esc(b.name)}</b> — ${esc(b.specialty || '')} ${b.phone ? '• ' + esc(b.phone) : '(sem WhatsApp)'} ${b.active ? '' : '(inativo)'}
    <br><input id="bphone-${b.id}" placeholder="WhatsApp do barbeiro" value="${esc(b.phone || '')}"> <label>Dias de antecedência</label><input id="bmax-${b.id}" type="number" value="${b.max_days_ahead ?? 30}"> <button class="secondary" onclick="saveBarberPhone('${b.id}')">Salvar número</button> <button class="danger" onclick="delItem('barbers','${b.id}')">Excluir</button></div>`).join('') +
    `<h3>Novo barbeiro</h3><input id="bname" placeholder="Nome"><input id="bspec" placeholder="Especialidade"><input id="bphone" placeholder="WhatsApp do barbeiro"><label>Dias de antecedência</label><input id="bmax" type="number" value="30">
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
    <button onclick="saveSettings()">Salvar dados da loja</button>
    <h3>Trocar PIN do admin</h3><p class="muted">Exige o PIN atual. O dono do app não vê nem redefine esse PIN — só o PIN master abre o painel.</p>
    <input id="pcurr" type="password" placeholder="PIN atual"><input id="pnew" type="password" placeholder="Novo PIN"><input id="pconf" type="password" placeholder="Confirmar novo PIN">
    <button onclick="changePin()">Trocar PIN</button><p id="pmsg"></p>`;
  }
}
async function setStatus(id, status) { await api(`/api/shops/${state.shop.code}/admin/bookings/${id}/status`, { method: "POST", body: JSON.stringify({ pin: state.adminPin, status }) }); loadAdmin(); }
async function delItem(kind, id) { if (!(await confirmDlg("Excluir?", "Excluir"))) return; await api(`/api/shops/${state.shop.code}/admin/${kind}`, { method: "DELETE", body: JSON.stringify({ pin: state.adminPin, id }) }); loadAdmin(); }
async function editService(id) {
  const s = state.admin.services.find((x) => x.id === id); if (!s) return;
  const box = $("#edit-svc-" + id); if (!box) return;
  box.innerHTML = `<h3>Editar corte</h3><input id="ename-${id}" value="${esc(s.name)}"><div class="grid"><input id="eprice-${id}" type="number" value="${s.price}"><input id="edur-${id}" type="number" value="${s.duration}"></div>
  <button onclick="saveService('${id}')">Salvar alterações</button>`;
}
async function saveService(id) {
  await api(`/api/shops/${state.shop.code}/admin/services`, { method: "POST", body: JSON.stringify({ pin: state.adminPin, id, name: $(`#ename-${id}`).value, price: $(`#eprice-${id}`).value, duration: $(`#edur-${id}`).value }) });
  loadAdmin();
}
async function addService() { await api(`/api/shops/${state.shop.code}/admin/services`, { method: "POST", body: JSON.stringify({ pin: state.adminPin, name: $("#sname").value, price: $("#sprice").value, duration: $("#sdur").value }) }); loadAdmin(); }
async function addBarber() { await api(`/api/shops/${state.shop.code}/admin/barbers`, { method: "POST", body: JSON.stringify({ pin: state.adminPin, name: $("#bname").value, specialty: $("#bspec").value, phone: $("#bphone").value, max_days_ahead: Number($("#bmax").value) || 30 }) }); loadAdmin(); }
async function saveBarberPhone(id) { const b = state.admin.barbers.find((x) => x.id === id); await api(`/api/shops/${state.shop.code}/admin/barbers`, { method: "POST", body: JSON.stringify({ pin: state.adminPin, id, name: b.name, specialty: b.specialty, phone: $(`#bphone-${id}`).value, max_days_ahead: Number($(`#bmax-${id}`).value) || 30 }) }); loadAdmin(); }
async function saveHours(wd) { await api(`/api/shops/${state.shop.code}/admin/hours`, { method: "POST", body: JSON.stringify({ pin: state.adminPin, weekday: wd, barberId: state._hoursBarber || "", open: $("#h-open-" + wd).value, close: $("#h-close-" + wd).value, lunch_start: $("#h-ls-" + wd).value, lunch_end: $("#h-le-" + wd).value, closed: $("#h-cl-" + wd).checked }) }); loadAdmin(); }
async function addBlock() { await api(`/api/shops/${state.shop.code}/admin/blocks`, { method: "POST", body: JSON.stringify({ pin: state.adminPin, date: $("#kdate").value, endDate: $("#kend").value || $("#kdate").value, barberId: $("#kbar").value || null, reason: $("#kreason").value }) }); loadAdmin(); }
async function saveSettings() { await api(`/api/shops/${state.shop.code}/admin/settings`, { method: "POST", body: JSON.stringify({ pin: state.adminPin, name: $("#lname").value, whatsapp: $("#lwa").value, max_days_ahead: Number($("#lmax").value) }) }); toast("Salvo"); }
async function changePin() {
  const cur = $("#pcurr").value, nw = $("#pnew").value, cf = $("#pconf").value;
  if (nw !== cf) { $("#pmsg").innerHTML = "<span class='err'>O novo PIN e a confirmação não batem.</span>"; return; }
  try { await api(`/api/shops/${state.shop.code}/admin/pin`, { method: "POST", body: JSON.stringify({ currentPin: cur, newPin: nw }) }); $("#pmsg").innerHTML = "<span class='ok'>PIN trocado. Use o novo PIN no próximo login.</span>"; state.adminPin = nw; }
  catch (e) { $("#pmsg").innerHTML = `<span class="err">${esc(e.message)}</span>`; }
}
async function manualBook() {
  try {
    await api(`/api/shops/${state.shop.code}/admin/bookings`, { method: "POST", body: JSON.stringify({ pin: state.adminPin, customerName: $("#mname").value, phone: $("#mphone2").value, serviceId: $("#msvc").value, barberId: $("#mbar").value, date: $("#mdate").value, start: $("#mstart").value }) });
    $("#mmsg").innerHTML = "<span class='ok'>Marcado.</span>"; loadAdmin();
  } catch (e) { $("#mmsg").innerHTML = `<span class="err">${esc(e.message)}</span>`; }
}

// ---------- dono do app ----------
async function showOwner() {
  const { owner_set, last_cleanup } = await api("/api/owner/status");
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
  const { shops } = await api(`/api/owner/shops?pin=${encodeURIComponent(state.ownerPin)}`);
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
  try { await api("/api/owner/setup", { method: "POST", body: JSON.stringify({ pin: $("#opin").value }) }); state.ownerPin = $("#opin").value; state.ownerLogged = true; showOwner(); }
  catch (e) { $("#omsg").innerHTML = `<span class="err">${esc(e.message)}</span>`; }
}
async function ownerLogin() {
  try { await api("/api/owner/login", { method: "POST", body: JSON.stringify({ pin: $("#opin").value }) }); state.ownerPin = $("#opin").value; state.ownerLogged = true; showOwner(); }
  catch (e) { $("#omsg").innerHTML = `<span class="err">${esc(e.message)}</span>`; }
}
async function createShop() {
  try {
    await api("/api/owner/shops", { method: "POST", body: JSON.stringify({ pin: state.ownerPin, name: $("#nname").value, code: $("#ncode").value, adminPin: $("#npin").value, template: $("#ntemplate").checked }) });
    $("#nmsg").innerHTML = "<span class='ok'>Loja criada.</span>"; showOwner();
  } catch (e) { $("#nmsg").innerHTML = `<span class="err">${esc(e.message)}</span>`; }
}
async function ownerShopAction(id, action) {
  if ((action === "delete" || action === "reset") && !(await confirmDlg(action === "delete" ? "Excluir essa loja de vez?" : "Resetar essa loja (apaga serviços, barbeiros e agendamentos)?", action === "delete" ? "Excluir loja" : "Resetar loja"))) return;
  const body = { pin: state.ownerPin };
  if (action === "code") { body.code = prompt("Novo código do link:"); if (!body.code) return; }
  await api(`/api/owner/shops/${id}/${action}`, { method: "POST", body: JSON.stringify(body) });
  showOwner();
}
async function runCleanup() { const r = await api("/api/owner/cleanup", { method: "POST", body: JSON.stringify({ pin: state.ownerPin }) }); toast(`Limpeza feita: ${r.deleted_old} antigos e ${r.deleted_cancelled} cancelados apagados.`); showOwner(); }

// ---------- início ----------
(async () => {
  const hash = location.hash.replace(/^#\/?/, "");
  if (hash === "dono") return showOwner();
  if (hash) { try { return await openShop(hash, false); } catch { /* cai para a lista */ } }
  if (fav()) { try { return await openShop(fav(), false); } catch { /* cai para a lista */ } }
  showShops();
})();
