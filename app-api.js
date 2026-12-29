/* Kanto da Pizza — aplicação conectada à API */
const API = (window.API_BASE || "") + "/api";
const state = {
  user: null,
  role: null,
  token: localStorage.getItem("kanto_token") || null,
  cart: [],
  category: "Todos",
  orderType: "alacarte",
  staffOrderType: "rodizio",
  menu: { categories: [], products: [], settings: {} },
  tables: [],
  orders: [],
  stats: null,
  currentSession: null,
  pollOrders: null,
  pollPresence: null,
  knownOrderIds: new Set(),
  activePage: "tables",
  lastRequestIds: new Set(),
  selectedStaffTable: null,
};

const $ = (selector) => document.querySelector(selector);
const money = (value) => Number(value || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const roleName = (role) => ({ admin: "ADMINISTRADOR", chefe: "CHEFE", garcom: "GARÇOM", cliente: "CLIENTE" }[role] || "CLIENTE");
const typeName = (type) => type === "rodizio" ? "Rodízio" : "À la carte";
const statusClass = (status) => ({ "Pedido recebido": "wait", "Em preparação": "prep", "A caminho da mesa": "onway", "Pedido entregue": "done", "Cancelado": "cancelled" }[status] || "");

async function api(path, options = {}) {
  const headers = { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const response = await fetch(API + path, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && state.token) logout(false);
    throw new Error(data.error || "Não foi possível concluir a solicitação.");
  }
  return data;
}

function toast(message, alert = false) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.toggle("alert", alert);
  element.classList.add("show");
  clearTimeout(element._timer);
  element._timer = setTimeout(() => element.classList.remove("show"), 3300);
}

function setPage(title, eyebrow) {
  $("#page-title").textContent = title;
  $("#top-eyebrow").textContent = eyebrow;
}

function setTableIndicator() {
  const indicator = $("#table-indicator");
  if (state.role === "cliente" && state.currentSession) {
    indicator.textContent = `Mesa ${String(state.currentSession.table_number).padStart(2, "0")}`;
    indicator.classList.remove("hidden");
  } else {
    indicator.classList.add("hidden");
  }
}

function notify(title, message, tone = "normal") {
  const stack = $("#notify-stack");
  const card = document.createElement("div");
  card.className = `notify-card ${tone === "warning" ? "warning" : ""}`;
  const body = document.createElement("div");
  body.className = "notify-body";
  const strong = document.createElement("strong");
  strong.textContent = title;
  const text = document.createElement("span");
  text.textContent = message;
  body.append(strong, text);
  const close = document.createElement("button");
  close.className = "notify-close";
  close.type = "button";
  close.textContent = "×";
  close.setAttribute("aria-label", "Fechar aviso");
  const remove = () => { card.classList.add("leaving"); setTimeout(() => card.remove(), 220); };
  close.onclick = remove;
  card.append(body, close);
  stack.append(card);
  setTimeout(remove, 8000);
}

function buildNav(items) {
  $("#side-nav").innerHTML = items.map((item) => `<button class="nav-item" type="button" data-page="${esc(item.page)}">${esc(item.label)}</button>`).join("");
  $("#side-nav").querySelectorAll("[data-page]").forEach((button) => {
    button.onclick = () => {
      $("#side-nav").querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item === button));
      renderPage(button.dataset.page);
    };
  });
}

function enterWorkspace(user) {
  state.user = user;
  state.role = user.role;
  $("#login-screen").classList.add("hidden");
  $("#workspace").classList.remove("hidden");
  $("#current-user").textContent = user.name;
  $("#current-role").textContent = roleName(user.role);

  if (user.role === "cliente") {
    buildNav([
      { label: "Mesas", page: "tables" },
      { label: "Cardápio", page: "menu" },
      { label: "Meus pedidos", page: "myorders" },
    ]);
    $("#sidebar-caption").textContent = "SEU ATENDIMENTO";
    $("#cart-open").classList.remove("hidden");
    renderPage("tables");
  } else if (user.role === "garcom") {
    buildNav([{ label: "Pedidos", page: "orders" }, { label: "Mesas", page: "tables" }]);
    $("#sidebar-caption").textContent = "ATENDIMENTO";
    $("#cart-open").classList.add("hidden");
    renderPage("orders");
  } else {
    buildNav([
      { label: "Visão geral", page: "overview" },
      { label: "Pedidos", page: "orders" },
      { label: "Mesas", page: "tables" },
      { label: "Cardápio e ajustes", page: "manage" },
      { label: "Equipe", page: "team" },
    ]);
    $("#sidebar-caption").textContent = user.role === "admin" ? "ADMINISTRADOR" : "CHEFE";
    $("#cart-open").classList.add("hidden");
    renderPage("overview");
  }
  startLiveUpdates();
}

async function login(event) {
  event?.preventDefault();
  const name = $("#login-name").value.trim();
  if (name.length < 2) return toast("Digite seu nome para entrar.", true);
  const button = $("#login-btn");
  button.disabled = true;
  button.textContent = "Entrando...";
  try {
    const data = await api("/auth/enter", { method: "POST", body: JSON.stringify({ name }) });
    state.token = data.token;
    localStorage.setItem("kanto_token", data.token);
    enterWorkspace(data.user);
  } catch (error) {
    toast(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = "Entrar";
  }
}

function stopLiveUpdates() {
  clearInterval(state.pollOrders);
  clearInterval(state.pollPresence);
  state.pollOrders = null;
  state.pollPresence = null;
}

function startLiveUpdates() {
  stopLiveUpdates();
  if (!state.token) return;
  const heartbeat = () => api("/presence/ping", { method: "POST", body: "{}" }).catch(() => {});
  heartbeat();
  state.pollPresence = setInterval(heartbeat, 30000);
  const loadLiveOrders = () => api(state.role === "cliente" ? "/orders" : "/orders/open");
  loadLiveOrders().then((data) => {
    state.knownOrderIds = new Set((data.orders || []).map((order) => order.id));
  }).catch(() => {});

  state.pollOrders = setInterval(async () => {
    if (!state.token) return;
    try {
      const [orderData, requestData, tableData] = await Promise.all([
        loadLiveOrders(),
        state.role === "cliente" ? api("/tables/requests") : Promise.resolve({ requests: [] }),
        state.role === "cliente" ? api("/tables/mine") : Promise.resolve({ session: null }),
      ]);
      const previousSessionId = state.currentSession?.id || null;
      if (state.role === "cliente") {
        state.currentSession = tableData.session || null;
        setTableIndicator();
        if (previousSessionId && !state.currentSession && state.activePage !== "tables") {
          notify("Atendimento encerrado", "A equipe liberou sua mesa. Escolha outra mesa para continuar.", "warning");
          await renderPage("tables");
          return;
        }
      }
      const orders = orderData.orders || [];
      if (state.role !== "cliente") {
        for (const order of orders) {
          if (!state.knownOrderIds.has(order.id)) notify(`Novo pedido #${order.id}`, `${order.client_name} • Mesa ${order.table_number}`);
        }
      }
      state.knownOrderIds = new Set(orders.map((order) => order.id));
      if (state.role === "cliente") {
        for (const request of requestData.requests || []) {
          if (request.status === "pending" && request.requester_user_id !== state.user.id && !state.lastRequestIds.has(request.id)) {
            notify("Pedido para entrar na mesa", `${request.requester_name} quer entrar na mesa ${request.table_number}.`, "warning");
          }
        }
        state.lastRequestIds = new Set((requestData.requests || []).filter((item) => item.status === "pending").map((item) => item.id));
      }
      if (["orders", "tables", "myorders", "overview"].includes(state.activePage)) renderPage(state.activePage, true);
    } catch (_) {
      // A próxima atualização automática tentará novamente.
    }
  }, 3000);
}

function logout(showToast = true) {
  stopLiveUpdates();
  state.token = null;
  state.user = null;
  state.role = null;
  state.currentSession = null;
  state.cart = [];
  state.knownOrderIds.clear();
  state.lastRequestIds.clear();
  localStorage.removeItem("kanto_token");
  $("#workspace").classList.add("hidden");
  $("#login-screen").classList.remove("hidden");
  $("#login-name").value = "";
  $("#cart-drawer").classList.add("hidden");
  $("#cart-open").classList.add("hidden");
  setTableIndicator();
  if (showToast) toast("Você saiu do sistema.");
}

async function renderPage(page, quiet = false) {
  state.activePage = page;
  const renderers = {
    menu: renderMenu,
    myorders: renderMyOrders,
    orders: renderOrders,
    tables: state.role === "cliente" ? renderCustomerTables : renderStaffTables,
    overview: renderOverview,
    manage: renderManage,
    team: renderTeam,
  };
  if (renderers[page]) await renderers[page](quiet);
  setTableIndicator();
}

async function loadMenu() {
  const data = await api("/menu");
  state.menu = data;
  return data;
}

async function loadCurrentSession() {
  const data = await api("/tables/mine");
  state.currentSession = data.session;
  setTableIndicator();
  return data;
}

async function renderCustomerTables(quiet = false) {
  if (!quiet) setPage("Escolha sua mesa", "BEM-VINDO AO KANTO DA PIZZA");
  try {
    const [tableData, mine] = await Promise.all([api("/tables/available"), loadCurrentSession()]);
    if (mine.session) return renderMyTable(quiet);
    const tables = tableData.tables || [];
    $("#content").innerHTML = `
      <section class="section-heading"><div><h2>Onde você vai sentar?</h2><p>Escolha uma mesa livre ou peça para participar de uma mesa ocupada.</p></div></section>
      <div class="table-legend"><span><i class="legend-free"></i> Livre</span><span><i class="legend-busy"></i> Ocupada</span></div>
      <div class="customer-table-grid">${tables.map((table) => `
        <article class="customer-table-card ${table.status === "Ocupada" ? "busy" : "free"}">
          <div class="table-card-top"><span class="table-number">${String(table.number).padStart(2, "0")}</span><span class="status ${table.status === "Ocupada" ? "busy" : "free"}">${table.status}</span></div>
          <p>${table.status === "Ocupada" ? `${table.member_count} pessoa(s) na mesa` : "Pronta para receber você"}</p>
          ${table.status === "Livre"
            ? `<button class="btn btn-primary full" data-select-table="${table.number}">Selecionar mesa</button>`
            : `<button class="btn btn-outline full" data-request-table="${table.number}" ${table.request_pending ? "disabled" : ""}>${table.request_pending ? "Solicitação enviada" : "Pedir para entrar"}</button>`}
        </article>`).join("")}</div>
      <p class="helper-note">Quando uma mesa estiver ocupada, alguém que já está nela precisará aprovar sua entrada.</p>`;
    $("#content").querySelectorAll("[data-select-table]").forEach((button) => button.onclick = () => selectTable(Number(button.dataset.selectTable)));
    $("#content").querySelectorAll("[data-request-table]").forEach((button) => button.onclick = () => requestJoin(Number(button.dataset.requestTable), button));
  } catch (error) { if (!quiet) toast(error.message, true); }
}

async function selectTable(number) {
  try {
    const data = await api(`/tables/${number}/select`, { method: "POST", body: "{}" });
    state.currentSession = data.session;
    toast(`Mesa ${number} selecionada!`);
    await renderMyTable();
  } catch (error) { toast(error.message, true); await renderCustomerTables(true); }
}

async function requestJoin(number, button) {
  button.disabled = true;
  try {
    await api(`/tables/${number}/join-request`, { method: "POST", body: "{}" });
    toast("Pedido enviado. Aguarde alguém da mesa aprovar.");
    await renderCustomerTables(true);
  } catch (error) { toast(error.message, true); button.disabled = false; }
}

async function renderMyTable(quiet = false) {
  if (!quiet) setPage("Minha mesa", "SEU ATENDIMENTO");
  try {
    const mine = await api("/tables/mine");
    state.currentSession = mine.session;
    if (!mine.session) return renderCustomerTables(true);
    const members = mine.session.members || [];
    const requests = mine.requests || [];
    const myPending = (await api("/tables/requests")).requests.filter((item) => item.requester_user_id === state.user.id && item.status === "pending");
    $("#content").innerHTML = `
      <section class="table-hero"><div><p class="eyebrow">MESA SELECIONADA</p><h2>Mesa ${String(mine.session.table_number).padStart(2, "0")}</h2><p>Você já pode abrir o cardápio e enviar seus pedidos.</p></div><span class="status busy">Em atendimento</span></section>
      <div class="panel"><div class="panel-heading"><div><h3>Pessoas nesta mesa</h3><p class="muted">O responsável atual é ${esc(mine.session.host_name || members[0]?.name || "a equipe")}.</p></div></div>
        <div class="member-list">${members.map((member) => `<span class="member-chip">${esc(member.name)}${member.user_id === mine.session.host_user_id ? " • responsável" : ""}</span>`).join("")}</div>
      </div>
      ${requests.length ? `<div class="request-panel"><div class="panel-heading"><div><h3>Solicitações para entrar</h3><p>Alguém quer participar desta mesa.</p></div><span class="status wait">${requests.length} pendente(s)</span></div>${requests.map((request) => `<div class="join-request-row"><div><strong>${esc(request.requester_name)}</strong><small>Solicitou entrada na mesa ${request.table_number}</small></div><div class="request-actions"><button class="btn btn-primary small" data-approve-request="${request.id}">Aprovar</button><button class="btn btn-outline small" data-reject-request="${request.id}">Recusar</button></div></div>`).join("")}</div>` : ""}
      ${myPending.length ? `<div class="panel pending-panel"><strong>Solicitação enviada</strong><p>Você pediu para entrar em uma mesa ocupada. Assim que alguém aprovar, a mesa aparecerá aqui.</p></div>` : ""}
      <div class="table-actions"><button class="btn btn-primary" id="go-menu">Abrir cardápio</button><button class="btn btn-outline" id="leave-table">Sair desta mesa</button></div>`;
    $("#content").querySelectorAll("[data-approve-request]").forEach((button) => button.onclick = () => respondJoin(Number(button.dataset.approveRequest), "approve"));
    $("#content").querySelectorAll("[data-reject-request]").forEach((button) => button.onclick = () => respondJoin(Number(button.dataset.rejectRequest), "reject"));
    $("#go-menu").onclick = () => renderPage("menu");
    $("#leave-table").onclick = leaveTable;
  } catch (error) { if (!quiet) toast(error.message, true); }
}

async function respondJoin(id, decision) {
  try {
    await api(`/tables/requests/${id}/respond`, { method: "POST", body: JSON.stringify({ decision }) });
    toast(decision === "approve" ? "Entrada aprovada." : "Solicitação recusada.");
    await renderMyTable();
  } catch (error) { toast(error.message, true); }
}

async function leaveTable() {
  if (!confirm("Deseja sair desta mesa? Se você for o responsável, outra pessoa assumirá.")) return;
  try {
    await api("/tables/leave", { method: "POST", body: "{}" });
    state.currentSession = null;
    state.cart = [];
    await updateCart();
    toast("Você saiu da mesa.");
    await renderCustomerTables();
  } catch (error) { toast(error.message, true); }
}

async function renderMenu(quiet = false) {
  if (!quiet) setPage("Cardápio", "ESCOLHA COMO QUER PEDIR");
  try {
    const [menu, mine] = await Promise.all([loadMenu(), loadCurrentSession()]);
    if (!mine.session) return renderCustomerTables(true);
    const enabled = menu.settings || {};
    if (state.orderType === "rodizio" && !enabled.rodizio_enabled) state.orderType = "alacarte";
    if (state.orderType === "alacarte" && !enabled.alacarte_enabled) state.orderType = "rodizio";
    const availableTypes = [
      ...(enabled.rodizio_enabled ? ["rodizio"] : []),
      ...(enabled.alacarte_enabled ? ["alacarte"] : []),
    ];
    if (!availableTypes.includes(state.orderType)) return toast("Nenhuma modalidade de pedido está disponível.", true);
    const products = menu.products.filter((product) => product.service_type === "both" || product.service_type === state.orderType);
    const allowedCategories = menu.categories.filter((category) => category.service_type === "both" || category.service_type === state.orderType);
    const categoryNames = ["Todos", ...allowedCategories.map((category) => category.name)];
    if (!categoryNames.includes(state.category)) state.category = "Todos";
    const filtered = products.filter((product) => state.category === "Todos" || (product.categories || []).includes(state.category));
    $("#content").innerHTML = `
      <div class="section-heading"><div><h2>Escolha seus sabores</h2><p>${state.orderType === "rodizio" ? "Escolha cada sabor e informe quantos pedaços deseja." : "Confira os produtos, quantidades e valores."}</p></div></div>
      <div class="order-type-tabs">${availableTypes.map((type) => `<button class="order-type-tab ${type === state.orderType ? "active" : ""}" data-order-type="${type}">${typeName(type)}</button>`).join("")}</div>
      <div class="category-tabs">${categoryNames.map((name) => `<button class="category-tab ${state.category === name ? "active" : ""}" data-category="${esc(name)}">${esc(name)}</button>`).join("")}</div>
      <div class="food-grid">${filtered.length ? filtered.map((product) => `
        <article class="food-card">
          <div class="food-photo ${esc(product.tone || "red")}">${product.image_url ? `<img src="${esc(product.image_url)}" alt="${esc(product.name)}" loading="lazy">` : `<span>${esc(product.emoji || "🍕")}</span>`}</div>
          <div class="food-info"><div><h3>${esc(product.name)}</h3><p>${esc(product.description)}</p></div>
            <div class="food-bottom">${state.orderType === "rodizio"
              ? `<label class="slice-field">Pedaços <input type="number" min="1" max="20" value="5" data-slices="${product.id}"></label><button class="add-btn" data-add-rodizio="${product.id}">Adicionar sabor</button>`
              : `<strong class="price">${money(product.price)}</strong><button class="add-btn" data-add-alacarte="${product.id}">Adicionar +</button>`}</div>
          </div>
        </article>`).join("") : `<div class="empty-card"><h3>Cardápio sendo preparado</h3><p>A equipe ainda não cadastrou produtos nesta modalidade.</p></div>`}</div>`;
    $("#content").querySelectorAll("[data-order-type]").forEach((button) => button.onclick = () => { state.orderType = button.dataset.orderType; state.category = "Todos"; state.cart = []; updateCart(); renderMenu(); });
    $("#content").querySelectorAll("[data-category]").forEach((button) => button.onclick = () => { state.category = button.dataset.category; renderMenu(); });
    $("#content").querySelectorAll("[data-add-rodizio]").forEach((button) => button.onclick = () => {
      const id = Number(button.dataset.addRodizio);
      const slices = Number($("[data-slices='" + id + "']").value);
      addRodizioToCart(id, slices);
    });
    $("#content").querySelectorAll("[data-add-alacarte]").forEach((button) => button.onclick = () => addAlaCarteToCart(Number(button.dataset.addAlacarte)));
  } catch (error) { if (!quiet) toast(error.message, true); }
}

function addAlaCarteToCart(id) {
  const line = state.cart.find((item) => item.id === id);
  if (line) {
    if (line.qty >= 99) return toast("O limite por produto é 99 unidades.", true);
    line.qty += 1;
  } else state.cart.push({ id, qty: 1 });
  updateCart();
  toast("Produto adicionado ao pedido.");
}

function addRodizioToCart(id, slices) {
  if (!Number.isInteger(slices) || slices < 1 || slices > 20) return toast("Escolha de 1 a 20 pedaços.", true);
  const line = state.cart.find((item) => item.id === id);
  if (line) line.slices = Math.min(20, line.slices + slices);
  else state.cart.push({ id, slices });
  updateCart();
  toast("Sabor adicionado ao pedido.");
}

async function updateCart() {
  $("#cart-count").textContent = state.cart.reduce((sum, item) => sum + (state.orderType === "rodizio" ? item.slices : item.qty), 0);
  const products = state.menu.products || [];
  $("#cart-title").textContent = state.orderType === "rodizio" ? "Pedido do rodízio" : "Pedido à la carte";
  $("#cart-lines").innerHTML = state.cart.length ? state.cart.map((line) => {
    const product = products.find((item) => item.id === line.id);
    if (!product) return "";
    const amount = state.orderType === "rodizio" ? `${line.slices} pedaços` : `${line.qty} × ${money(product.price)}`;
    const value = state.orderType === "rodizio" ? "Incluído no rodízio" : money(product.price * line.qty);
    return `<div class="cart-line"><div class="cart-line-info"><strong>${esc(product.name)}</strong><small>${amount}</small><div class="qty-controls"><button type="button" data-dec="${line.id}" aria-label="Diminuir">−</button><span>${state.orderType === "rodizio" ? line.slices : line.qty}</span><button type="button" data-inc="${line.id}" aria-label="Aumentar">+</button></div></div><div class="cart-line-price">${value}</div></div>`;
  }).join("") : `<div class="empty">Seu pedido está vazio.</div>`;
  $("#cart-lines").querySelectorAll("[data-inc]").forEach((button) => button.onclick = () => {
    const line = state.cart.find((item) => item.id === Number(button.dataset.inc));
    if (line) state.orderType === "rodizio" ? line.slices = Math.min(20, line.slices + 1) : line.qty = Math.min(99, line.qty + 1);
    updateCart();
  });
  $("#cart-lines").querySelectorAll("[data-dec]").forEach((button) => button.onclick = () => {
    const line = state.cart.find((item) => item.id === Number(button.dataset.dec));
    if (line) {
      if (state.orderType === "rodizio") line.slices -= 1; else line.qty -= 1;
      const count = state.orderType === "rodizio" ? line.slices : line.qty;
      if (count < 1) state.cart = state.cart.filter((item) => item !== line);
    }
    updateCart();
  });
  const total = state.orderType === "rodizio" ? 0 : state.cart.reduce((sum, line) => sum + (products.find((item) => item.id === line.id)?.price || 0) * line.qty, 0);
  $("#cart-total").textContent = money(total);
  $("#cart-total-row").classList.toggle("hidden", state.orderType === "rodizio");
  $("#cart-note").textContent = state.orderType === "rodizio" ? "Os sabores do rodízio não têm cobrança individual." : "Pagamento presencial no caixa ou com o garçom.";
}

function openCart() {
  updateCart();
  $("#cart-drawer").classList.remove("hidden");
}

async function sendOrder() {
  if (!state.cart.length) return toast("Adicione pelo menos um item.", true);
  const items = state.orderType === "rodizio"
    ? state.cart.map((line) => ({ product_id: line.id, slices: line.slices }))
    : state.cart.map((line) => ({ product_id: line.id, qty: line.qty }));
  const button = $("#send-order");
  button.disabled = true;
  try {
    const data = await api("/orders", { method: "POST", body: JSON.stringify({ order_type: state.orderType, items }) });
    state.cart = [];
    await updateCart();
    $("#cart-drawer").classList.add("hidden");
    toast(`Pedido #${data.order.id} enviado para a equipe!`);
    await renderMyOrders();
    $("#side-nav").querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.page === "myorders"));
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
}

async function renderMyOrders(quiet = false) {
  if (!quiet) setPage("Meus pedidos", "ACOMPANHE SEU ATENDIMENTO");
  try {
    const data = await api("/orders");
    state.orders = data.orders || [];
    $("#content").innerHTML = `<div class="section-heading"><div><h2>Pedidos da sua mesa</h2><p>Os status são atualizados automaticamente.</p></div></div>${state.orders.length ? `<div class="order-list">${state.orders.map((order) => `
      <article class="order-card">
        <div class="order-card-head"><div><span class="order-type-label">${typeName(order.order_type)}</span><h3>Pedido #${order.id}</h3><small>Mesa ${String(order.table_number).padStart(2, "0")} • ${new Date(order.created_at).toLocaleString("pt-BR")}</small></div><span class="status ${statusClass(order.status)}">${esc(order.status)}</span></div>
        <div class="order-card-items">${(order.items || []).map((item) => `<div class="order-item"><div><strong>${esc(item.name)}</strong><small>${order.order_type === "rodizio" ? `${item.slices} pedaços` : `${item.qty} × ${money(item.price)}`}</small></div>${order.order_type === "alacarte" ? `<span>${money(item.line_total)}</span>` : ""}</div>`).join("")}</div>
        <div class="order-card-foot">${order.order_type === "rodizio" ? `<span>Sem cobrança individual</span>` : `<strong>${money(order.total)}</strong><span class="payment-state ${order.paid ? "paid" : "pending"}">${order.paid ? "Pago" : "Aguardando pagamento"}</span>`}</div>
      </article>`).join("")}</div>` : `<div class="empty-card"><h3>Nenhum pedido enviado ainda</h3><p>Abra o cardápio e escolha o que deseja pedir.</p><button class="btn btn-primary" id="open-menu-empty">Ver cardápio</button></div>`}`;
    $("#open-menu-empty")?.addEventListener("click", () => renderPage("menu"));
  } catch (error) { if (!quiet) toast(error.message, true); }
}

async function renderOrders(quiet = false) {
  if (!quiet) setPage("Pedidos da equipe", "COZINHA • ATENDIMENTO • CAIXA");
  try {
    const data = await api("/orders/open");
    state.orders = data.orders || [];
    const filtered = state.orders.filter((order) => order.order_type === state.staffOrderType);
    $("#content").innerHTML = `
      <div class="section-heading"><div><h2>Pedidos em andamento</h2><p>Os pedidos novos aparecem automaticamente.</p></div><button class="btn btn-outline small" id="refresh-orders">Atualizar</button></div>
      <div class="order-type-tabs"><button class="order-type-tab ${state.staffOrderType === "rodizio" ? "active" : ""}" data-staff-type="rodizio">Rodízio</button><button class="order-type-tab ${state.staffOrderType === "alacarte" ? "active" : ""}" data-staff-type="alacarte">À la carte</button></div>
      ${filtered.length ? `<div class="staff-order-list">${filtered.map((order) => `
        <article class="staff-order-card">
          <div class="staff-order-top"><div><span class="order-type-label">${typeName(order.order_type)}</span><h3>Pedido #${order.id} • Mesa ${String(order.table_number).padStart(2, "0")}</h3><p>${esc(order.client_name)} • ${new Date(order.created_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</p></div><span class="status ${statusClass(order.status)}">${esc(order.status)}</span></div>
          <div class="staff-order-items">${(order.items || []).map((item) => `<div class="order-item"><div><strong>${esc(item.name)}</strong><small>${order.order_type === "rodizio" ? `${item.slices} pedaços` : `${item.qty} × ${money(item.price)}`}</small></div>${order.order_type === "alacarte" ? `<span>${money(item.line_total)}</span>` : ""}</div>`).join("")}</div>
          <div class="staff-order-bottom">${order.order_type === "rodizio" ? `<strong>Rodízio • sem preço individual</strong>` : `<strong class="order-total">${money(order.total)}</strong><span class="payment-state ${order.paid ? "paid" : "pending"}">${order.paid ? "Pago" : "Pagamento pendente"}</span>`}
            <div class="order-actions">${order.status === "Pedido recebido" ? `<button class="btn btn-primary small" data-status="Em preparação" data-order="${order.id}">Iniciar preparo</button>` : ""}${order.status === "Em preparação" ? `<button class="btn btn-primary small" data-status="A caminho da mesa" data-order="${order.id}">Enviar para mesa</button>` : ""}${order.status === "A caminho da mesa" ? `<button class="btn btn-primary small" data-status="Pedido entregue" data-order="${order.id}">Confirmar entrega</button>` : ""}${["admin", "chefe"].includes(state.role) && order.order_type === "alacarte" && !order.paid ? `<button class="btn btn-outline small" data-pay-order="${order.id}">Marcar como pago</button>` : ""}</div>
          </div>
        </article>`).join("")}</div>` : `<div class="empty-card"><h3>Nenhum pedido ${state.staffOrderType === "rodizio" ? "de rodízio" : "à la carte"} em aberto</h3><p>Quando chegar um pedido novo, ele aparecerá aqui.</p></div>`}`;
    $("#refresh-orders").onclick = () => renderOrders();
    $("#content").querySelectorAll("[data-staff-type]").forEach((button) => button.onclick = () => { state.staffOrderType = button.dataset.staffType; renderOrders(); });
    $("#content").querySelectorAll("[data-status]").forEach((button) => button.onclick = () => changeOrderStatus(Number(button.dataset.order), button.dataset.status));
    $("#content").querySelectorAll("[data-pay-order]").forEach((button) => button.onclick = () => payOrder(Number(button.dataset.payOrder)));
  } catch (error) { if (!quiet) toast(error.message, true); }
}

async function changeOrderStatus(id, status) {
  try {
    await api(`/orders/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
    toast("Status do pedido atualizado.");
    await renderOrders(true);
  } catch (error) { toast(error.message, true); }
}

async function payOrder(id) {
  try {
    await api(`/orders/${id}/pay`, { method: "POST", body: "{}" });
    toast("Pagamento marcado como pago.");
    await renderOrders(true);
  } catch (error) { toast(error.message, true); }
}

async function renderStaffTables(quiet = false) {
  if (!quiet) setPage("Controle de mesas", "OCUPAÇÃO • CONTAS • LIBERAÇÃO");
  try {
    const data = await api("/tables");
    state.tables = data.tables || [];
    $("#content").innerHTML = `<div class="section-heading"><div><h2>Mapa de mesas</h2><p>Veja quem está em cada mesa e os pedidos vinculados.</p></div></div><div class="table-legend"><span><i class="legend-free"></i> Livre</span><span><i class="legend-busy"></i> Ocupada</span></div><div class="customer-table-grid staff-table-grid">${state.tables.map((table) => `
      <button class="customer-table-card ${table.status === "Ocupada" ? "busy" : "free"}" type="button" data-staff-table="${table.number}"><div class="table-card-top"><span class="table-number">${String(table.number).padStart(2, "0")}</span><span class="status ${table.status === "Ocupada" ? "busy" : "free"}">${table.status}</span></div><p>${table.members.length ? esc(table.members.join(", ")) : "Sem clientes"}</p><small>${table.open_orders} pedido(s) • ${money(table.unpaid_total)} pendente</small></button>`).join("")}</div><div id="staff-table-detail"></div>`;
    $("#content").querySelectorAll("[data-staff-table]").forEach((button) => button.onclick = () => { state.selectedStaffTable = Number(button.dataset.staffTable); showStaffTable(state.selectedStaffTable); });
    if (state.selectedStaffTable && state.tables.some((table) => table.number === state.selectedStaffTable && table.status === "Ocupada")) await showStaffTable(state.selectedStaffTable);
    else state.selectedStaffTable = null;
  } catch (error) { if (!quiet) toast(error.message, true); }
}

async function showStaffTable(number) {
  const target = $("#staff-table-detail");
  try {
    const [tableData, orderData] = await Promise.all([api("/tables"), api("/orders/open")]);
    const table = tableData.tables.find((item) => item.number === number);
    const orders = (orderData.orders || []).filter((order) => order.table_number === number);
    if (!table) return;
    target.innerHTML = `<section class="panel table-detail-panel"><div class="panel-heading"><div><p class="eyebrow">DETALHES DA MESA</p><h3>Mesa ${String(number).padStart(2, "0")}</h3></div><span class="status ${table.status === "Ocupada" ? "busy" : "free"}">${table.status}</span></div><p class="muted">${table.members.length ? `Pessoas: ${table.members.map(esc).join(", ")}` : "Nenhuma pessoa na mesa."}</p>${orders.length ? orders.map((order) => `<div class="mini-order"><strong>Pedido #${order.id} • ${typeName(order.order_type)}</strong><span>${esc(order.status)}</span><small>${(order.items || []).map((item) => order.order_type === "rodizio" ? `${esc(item.name)} — ${item.slices} pedaços` : `${item.qty} × ${esc(item.name)}`).join(" • ")}</small>${order.order_type === "alacarte" ? `<b>${money(order.total)} ${order.paid ? "• Pago" : "• Pendente"}</b>` : ""}</div>`).join("") : `<p class="muted">Ainda não há pedidos nesta mesa.</p>`}${state.role !== "garcom" && table.unpaid_total > 0 ? `<button class="btn btn-primary small" id="pay-table-orders">Marcar à la carte como pago • ${money(table.unpaid_total)}</button>` : ""}${table.status === "Ocupada" ? `<button class="btn btn-danger small" id="close-staff-table">Liberar mesa</button><small class="block-hint">A mesa só será liberada quando todos os pedidos forem entregues e o à la carte estiver pago.</small>` : ""}</section>`;
    $("#pay-table-orders")?.addEventListener("click", async () => {
      if (!confirm(`Confirmar o pagamento de ${money(table.unpaid_total)} da mesa ${number}?`)) return;
      try { const result = await api(`/tables/${number}/pay-all`, { method: "POST", body: "{}" }); toast(`${result.paid_count} pedido(s) marcado(s) como pago(s).`); await showStaffTable(number); }
      catch (error) { toast(error.message, true); }
    });
    $("#close-staff-table")?.addEventListener("click", async () => {
      if (!confirm(`Liberar a mesa ${number}?`)) return;
      try { await api(`/tables/${number}/close`, { method: "POST", body: "{}" }); state.selectedStaffTable = null; toast("Mesa liberada."); await renderStaffTables(); }
      catch (error) { toast(error.message, true); }
    });
  } catch (error) { toast(error.message, true); }
}

async function renderOverview(quiet = false) {
  if (!quiet) setPage("Visão geral", "RESUMO DO RESTAURANTE");
  try {
    const stats = await api("/stats");
    state.stats = stats;
    $("#content").innerHTML = `<div class="stats-grid">
      <article class="stat-card"><span>PEDIDOS EM ANDAMENTO</span><strong>${stats.open_orders}</strong></article>
      <article class="stat-card"><span>MESAS OCUPADAS</span><strong>${stats.busy_tables}</strong></article>
      <article class="stat-card"><span>FATURAMENTO RECEBIDO</span><strong>${money(stats.revenue)}</strong></article>
      <article class="stat-card"><span>À LA CARTE PENDENTE</span><strong>${money(stats.pending_revenue)}</strong></article>
    </div><section class="panel"><div class="panel-heading"><div><h3>Resumo da operação</h3><p class="muted">Informações atualizadas automaticamente.</p></div></div><div class="summary-grid"><div><small>Pagamentos confirmados</small><strong>${stats.paid_count}</strong></div><div><small>Contas pendentes</small><strong>${stats.pending_payment_count}</strong></div><div><small>Produtos ativos</small><strong>${stats.product_count}</strong></div><div><small>Mesas configuradas</small><strong>${stats.table_count}</strong></div><div><small>Pessoas registradas</small><strong>${stats.users_count}</strong></div></div></section>`;
  } catch (error) { if (!quiet) toast(error.message, true); }
}

async function renderTeam() {
  setPage("Equipe", "ACESSOS DO SISTEMA");
  try {
    const data = await api("/users");
    const users = data.users || [];
    $("#content").innerHTML = `<div class="section-heading"><div><h2>Entradas recentes</h2><p>Os cargos especiais são definidos pelos nomes configurados no arquivo .env do servidor.</p></div></div><div class="team-list">${users.map((user) => `<div class="team-row"><div><strong>${esc(user.name)}</strong><small>Entrou em ${new Date(user.created_at).toLocaleString("pt-BR")}</small></div><span class="role-pill role-${esc(user.role)}">${roleName(user.role)}</span></div>`).join("") || `<div class="empty">Ainda não há entradas registradas.</div>`}</div>`;
  } catch (error) { toast(error.message, true); }
}

async function compressImage(file) {
  if (!file || !file.type.startsWith("image/")) throw new Error("Escolha uma imagem válida.");
  if (file.size > 20 * 1024 * 1024) throw new Error("A foto original deve ter até 20 MB.");
  const image = await new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const element = new Image();
    element.onload = () => { URL.revokeObjectURL(url); resolve(element); };
    element.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Não foi possível abrir a imagem.")); };
    element.src = url;
  });
  const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.82);
}

async function renderManage() {
  setPage("Cardápio e ajustes", "PRODUTOS • CATEGORIAS • MESAS");
  try {
    const [menu, settings] = await Promise.all([loadMenu(), api("/settings")]);
    const categories = menu.categories || [];
    const products = menu.products || [];
    $("#content").innerHTML = `
      <div class="admin-grid">
        <section class="panel"><h3>Novo produto ou sabor</h3>
          <div class="field"><label for="product-name">Nome</label><input id="product-name" maxlength="80" placeholder="Ex.: Frango com catupiry"></div>
          <div class="field"><label for="product-type">Cardápio</label><select id="product-type"><option value="alacarte">À la carte</option><option value="rodizio">Rodízio</option><option value="both">Ambos</option></select></div>
          <div class="field" id="product-price-field"><label for="product-price">Preço (R$)</label><input id="product-price" type="number" min="0" step="0.01" placeholder="0,00"></div>
          <div class="field"><label for="product-categories">Categoria(s)</label><select id="product-categories" multiple size="4">${categories.map((category) => `<option value="${category.id}">${esc(category.name)}</option>`).join("")}</select></div>
          <div class="field"><label for="product-description">Descrição</label><textarea id="product-description" rows="3" maxlength="500" placeholder="Ingredientes e detalhes"></textarea></div>
          <div class="field"><label for="product-image">Foto (opcional)</label><input id="product-image" type="file" accept="image/jpeg,image/png,image/webp"><img id="product-preview" class="image-preview hidden" alt="Prévia"></div>
          <button class="btn btn-primary" id="create-product">Cadastrar produto</button>
        </section>
        <section class="panel"><h3>Nova categoria</h3>
          <div class="field"><label for="category-name">Nome</label><input id="category-name" maxlength="60" placeholder="Ex.: Pizzas tradicionais"></div>
          <div class="field"><label for="category-type">Modalidade</label><select id="category-type"><option value="alacarte">À la carte</option><option value="rodizio">Rodízio</option><option value="both">Ambos</option></select></div>
          <button class="btn btn-primary" id="create-category">Criar categoria</button>
          <div class="category-admin-list">${categories.map((category) => `<div class="cat-admin-row"><div><strong>${esc(category.name)}</strong><small>${typeName(category.service_type)}</small></div><span><button class="action-btn" data-edit-category="${category.id}">Editar</button><button class="action-btn red" data-delete-category="${category.id}">Apagar</button></span></div>`).join("") || `<p class="muted">Nenhuma categoria cadastrada.</p>`}</div>
        </section>
      </div>
      <section class="panel"><div class="panel-heading"><div><h3>Configuração do atendimento</h3><p class="muted">Ative as modalidades e ajuste a quantidade de mesas.</p></div></div>
        <div class="settings-grid"><div class="field"><label for="setting-tables">Quantidade de mesas</label><input id="setting-tables" type="number" min="1" max="100" value="${settings.table_count}"></div><label class="switch-line"><input id="setting-rodizio" type="checkbox" ${settings.rodizio_enabled ? "checked" : ""}><span>Rodízio ativo</span></label><label class="switch-line"><input id="setting-alacarte" type="checkbox" ${settings.alacarte_enabled ? "checked" : ""}><span>À la carte ativo</span></label></div>
        <button class="btn btn-primary" id="save-settings">Salvar configurações</button>
      </section>
      <section class="panel"><div class="panel-heading"><div><h3>Produtos cadastrados</h3><p class="muted">Os sabores do rodízio não possuem preço individual.</p></div></div><div class="product-admin-list">${products.map((product) => `<div class="product-admin-row"><div class="product-admin-main">${product.image_url ? `<img src="${esc(product.image_url)}" alt="">` : `<span class="product-admin-emoji">${esc(product.emoji || "🍕")}</span>`}<div><strong>${esc(product.name)}</strong><small>${typeName(product.service_type)} • ${(product.categories || []).map(esc).join(", ")}</small>${product.service_type !== "rodizio" ? `<small>${money(product.price)}</small>` : ""}</div></div><div class="product-admin-actions"><button class="action-btn" data-edit-product="${product.id}">Editar</button><button class="action-btn red" data-remove-product="${product.id}">Remover</button></div></div>`).join("") || `<p class="muted">Cadastre os produtos e sabores para começar.</p>`}</div></section>`;

    $("#product-type").onchange = () => $("#product-price-field").classList.toggle("hidden", $("#product-type").value === "rodizio");
    $("#product-image").onchange = async () => {
      const file = $("#product-image").files[0];
      const preview = $("#product-preview");
      if (!file) { preview.classList.add("hidden"); return; }
      try { preview.src = await compressImage(file); preview.classList.remove("hidden"); }
      catch (error) { toast(error.message, true); }
    };
    $("#create-product").onclick = async () => {
      const name = $("#product-name").value.trim();
      const service_type = $("#product-type").value;
      const price = service_type === "rodizio" ? 0 : Number($("#product-price").value);
      const category_ids = [...$("#product-categories").selectedOptions].map((option) => Number(option.value));
      if (!name || !category_ids.length || (service_type !== "rodizio" && (!Number.isFinite(price) || price < 0))) return toast("Preencha nome, categoria e preço quando necessário.", true);
      try {
        const file = $("#product-image").files[0];
        const image_data = file ? await compressImage(file) : null;
        await api("/products", { method: "POST", body: JSON.stringify({ name, service_type, price, category_ids, description: $("#product-description").value.trim(), image_data }) });
        toast("Produto cadastrado.");
        renderManage();
      } catch (error) { toast(error.message, true); }
    };
    $("#create-category").onclick = async () => {
      const name = $("#category-name").value.trim();
      if (!name) return toast("Informe o nome da categoria.", true);
      try { await api("/categories", { method: "POST", body: JSON.stringify({ name, service_type: $("#category-type").value }) }); toast("Categoria criada."); renderManage(); }
      catch (error) { toast(error.message, true); }
    };
    $("#save-settings").onclick = async () => {
      try {
        const saved = await api("/settings", { method: "PUT", body: JSON.stringify({ table_count: Number($("#setting-tables").value), rodizio_enabled: $("#setting-rodizio").checked, alacarte_enabled: $("#setting-alacarte").checked }) });
        toast("Configurações atualizadas.");
        state.menu.settings = saved;
      } catch (error) { toast(error.message, true); }
    };
    $("#content").querySelectorAll("[data-edit-category]").forEach((button) => button.onclick = async () => {
      const category = categories.find((item) => item.id === Number(button.dataset.editCategory));
      const name = prompt("Nome da categoria:", category.name);
      if (name === null) return;
      const service_type = prompt("Modalidade: alacarte, rodizio ou both", category.service_type || "alacarte");
      if (service_type === null) return;
      try { await api(`/categories/${category.id}`, { method: "PATCH", body: JSON.stringify({ name, service_type }) }); toast("Categoria atualizada."); renderManage(); }
      catch (error) { toast(error.message, true); }
    });
    $("#content").querySelectorAll("[data-delete-category]").forEach((button) => button.onclick = async () => {
      const category = categories.find((item) => item.id === Number(button.dataset.deleteCategory));
      if (!confirm(`Apagar a categoria ${category.name}? Os produtos serão mantidos, mas perderão esse vínculo.`)) return;
      try { await api(`/categories/${category.id}`, { method: "DELETE" }); toast("Categoria removida."); renderManage(); }
      catch (error) { toast(error.message, true); }
    });
    $("#content").querySelectorAll("[data-edit-product]").forEach((button) => button.onclick = async () => {
      const product = products.find((item) => item.id === Number(button.dataset.editProduct));
      const name = prompt("Nome do produto:", product.name);
      if (name === null) return;
      const description = prompt("Descrição:", product.description || "");
      if (description === null) return;
      let price = product.price;
      if (product.service_type !== "rodizio") {
        const typed = prompt("Preço (R$):", String(product.price).replace(".", ","));
        if (typed === null) return;
        price = Number(typed.replace(",", "."));
      }
      try { await api(`/products/${product.id}`, { method: "PATCH", body: JSON.stringify({ name, description, price }) }); toast("Produto atualizado."); renderManage(); }
      catch (error) { toast(error.message, true); }
    });
    $("#content").querySelectorAll("[data-remove-product]").forEach((button) => button.onclick = async () => {
      const product = products.find((item) => item.id === Number(button.dataset.removeProduct));
      if (!confirm(`Remover ${product.name} do cardápio?`)) return;
      try { await api(`/products/${product.id}`, { method: "DELETE" }); toast("Produto removido do cardápio."); renderManage(); }
      catch (error) { toast(error.message, true); }
    });
  } catch (error) { toast(error.message, true); }
}

$("#login-form").addEventListener("submit", login);
$("#logout-btn").addEventListener("click", () => logout());
$("#cart-open").addEventListener("click", openCart);
$("#cart-close").addEventListener("click", () => $("#cart-drawer").classList.add("hidden"));
$("#send-order").addEventListener("click", sendOrder);

(async function restoreSession() {
  if (!state.token) return;
  try {
    const data = await api("/auth/me");
    enterWorkspace(data.user);
  } catch (_) {
    state.token = null;
    localStorage.removeItem("kanto_token");
  }
})();
