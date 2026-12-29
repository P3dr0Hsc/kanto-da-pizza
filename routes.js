const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { db } = require("./db");
const { signToken, authRequired, requireRole } = require("./auth");
const { normalizeName, resolveRole, productFitsCategories, calculateOrder, nextOrderStatus, ORDER_STATUSES } = require("./domain");

const router = express.Router();
const managers = ["admin", "chefe"];
const staff = ["garcom", ...managers];
const store = () => db.load();
const persist = (data) => db.save(data);
const isManager = (req) => managers.includes(req.user?.role);
const managerOnly = (req, res, next) => isManager(req) ? next() : res.status(403).json({ error: "Sem permissão." });
const safeUser = (user) => ({ id: user.id, name: user.name, role: resolveRole(user.name), last_seen: user.last_seen || 0, created_at: user.created_at });
const categoryIds = (product) => Array.isArray(product.category_ids) ? product.category_ids : (product.category_id ? [product.category_id] : []);
const categoryNames = (data, product) => categoryIds(product).map((id) => data.categories.find((category) => category.id === id)?.name).filter(Boolean);
const activeSession = (data, number) => data.table_sessions.find((session) => session.active && session.table_number === number) || null;
const userSession = (data, userId) => data.table_sessions.find((session) => session.active && session.members.some((member) => member.user_id === userId)) || null;
const isMember = (session, userId) => !!session && session.members.some((member) => member.user_id === userId);
const validTableNumber = (data, value) => {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= Number(data.settings.table_count || 12) ? number : null;
};

function authRateLimit() {
  const attempts = new Map();
  return (req, res, next) => {
    const key = req.ip || req.socket.remoteAddress || "unknown";
    const now = Date.now();
    let row = attempts.get(key);
    if (!row || now >= row.reset_at) row = { count: 0, reset_at: now + 15 * 60 * 1000 };
    row.count += 1;
    attempts.set(key, row);
    if (attempts.size > 5000) for (const [ip, entry] of attempts) if (now >= entry.reset_at) attempts.delete(ip);
    // Várias pessoas usam o mesmo Wi-Fi do restaurante; a margem evita bloquear
    // clientes legítimos durante horários de pico sem deixar a entrada irrestrita.
    if (row.count > 120) return res.status(429).json({ error: "Muitas tentativas. Aguarde alguns minutos e tente novamente." });
    next();
  };
}
const limitEntry = authRateLimit();

function saveImage(dataUrl) {
  if (!dataUrl) return null;
  const match = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
  if (!match) throw new Error("Imagem inválida. Use JPG, PNG ou WebP.");
  const buffer = Buffer.from(match[2], "base64");
  if (!buffer.length || buffer.length > 5 * 1024 * 1024) throw new Error("A imagem otimizada deve ter até 5 MB.");
  const jpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const png = buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const webp = buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP";
  if (!(jpeg || png || webp)) throw new Error("O arquivo não contém uma imagem válida.");
  const extension = match[1] === "jpg" ? "jpeg" : match[1];
  const directory = path.join(__dirname, "uploads");
  fs.mkdirSync(directory, { recursive: true });
  const filename = `${Date.now()}-${crypto.randomBytes(8).toString("hex")}.${extension}`;
  fs.writeFileSync(path.join(directory, filename), buffer, { mode: 0o644, flag: "wx" });
  return `/uploads/${filename}`;
}

function removeUploadedImage(imageUrl) {
  if (typeof imageUrl !== "string" || !imageUrl.startsWith("/uploads/")) return;
  const filename = path.basename(imageUrl);
  if (!/^[a-zA-Z0-9._-]+\.(?:jpe?g|png|webp)$/i.test(filename)) return;
  fs.unlink(path.join(__dirname, "uploads", filename), () => {});
}

function enrichOrder(data, order) {
  const items = data.order_items.filter((item) => item.order_id === order.id).map((item) => ({
    id: item.id,
    product_id: item.product_id || null,
    name: item.product_name,
    description: item.description || "",
    qty: item.qty,
    slices: item.slices ?? null,
    price: item.price,
    line_total: item.line_total ?? item.price * item.qty,
  }));
  return { ...order, paid: !!order.paid, items };
}

function updatePresence(data, userId) {
  const user = data.users.find((item) => item.id === userId);
  if (user) user.last_seen = Date.now();
}

router.get("/health", (_req, res) => res.json({ ok: true, service: "kanto-da-pizza", time: new Date().toISOString() }));

// Entrada por nome. O cargo vem exclusivamente da configuração do servidor (.env).
router.post("/auth/enter", limitEntry, (req, res) => {
  let name;
  try { name = normalizeName(req.body.name); }
  catch (error) { return res.status(400).json({ error: error.message }); }
  const data = store();
  const user = {
    id: db.nextId(data, "users"),
    name,
    role: resolveRole(name),
    created_at: new Date().toISOString(),
    last_seen: Date.now(),
  };
  data.users.push(user);
  persist(data);
  const publicUser = safeUser(user);
  res.status(201).json({ token: signToken(publicUser), user: publicUser });
});

router.get("/auth/me", authRequired, (req, res) => {
  const data = store();
  const user = data.users.find((item) => item.id === req.user.id);
  if (!user) return res.status(401).json({ error: "Sessão não encontrada." });
  updatePresence(data, user.id);
  persist(data);
  res.json({ user: safeUser(user) });
});

router.post("/presence/ping", authRequired, (req, res) => {
  const data = store();
  updatePresence(data, req.user.id);
  persist(data);
  res.json({ ok: true });
});

router.get("/users", authRequired, requireRole("admin", "chefe"), (req, res) => {
  const data = store();
  res.json({ users: data.users.slice(-200).map(safeUser).reverse() });
});

router.get("/menu", authRequired, (req, res) => {
  const data = store();
  const categories = data.categories.map((category) => ({ id: category.id, name: category.name, service_type: category.service_type || "alacarte" }));
  const products = data.products.filter((product) => product.active !== 0).map((product) => ({
    id: product.id,
    name: product.name,
    description: product.description || "",
    price: Number(product.price || 0),
    emoji: product.emoji || "🍽️",
    tone: product.tone || "red",
    image_url: product.image_url || null,
    service_type: product.service_type || "alacarte",
    categories: categoryNames(data, product),
    category_ids: categoryIds(product),
  }));
  res.json({
    categories,
    products,
    table_count: Number(data.settings.table_count || 12),
    settings: {
      rodizio_enabled: data.settings.rodizio_enabled !== false,
      alacarte_enabled: data.settings.alacarte_enabled !== false,
    },
  });
});

router.post("/categories", authRequired, managerOnly, (req, res) => {
  const name = String(req.body.name || "").trim();
  const serviceType = String(req.body.service_type || "alacarte");
  if (!name || name.length > 60 || name.toLocaleLowerCase("pt-BR") === "todos") return res.status(400).json({ error: "Informe um nome de categoria válido (até 60 caracteres)." });
  if (!["rodizio", "alacarte", "both"].includes(serviceType)) return res.status(400).json({ error: "Tipo de cardápio inválido." });
  const data = store();
  if (data.categories.some((category) => category.name.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"))) return res.status(409).json({ error: "Essa categoria já existe." });
  const category = { id: db.nextId(data, "categories"), name, service_type: serviceType };
  data.categories.push(category);
  persist(data);
  res.status(201).json({ category });
});

router.patch("/categories/:id", authRequired, managerOnly, (req, res) => {
  const data = store();
  const category = data.categories.find((item) => item.id === Number(req.params.id));
  if (!category) return res.status(404).json({ error: "Categoria não encontrada." });
  if (req.body.name !== undefined) {
    const name = String(req.body.name).trim();
    if (!name || name.length > 60 || data.categories.some((item) => item.id !== category.id && item.name.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"))) return res.status(400).json({ error: "Nome de categoria inválido ou duplicado." });
    category.name = name;
  }
  if (req.body.service_type !== undefined) {
    if (!["rodizio", "alacarte", "both"].includes(req.body.service_type)) return res.status(400).json({ error: "Tipo de cardápio inválido." });
    category.service_type = req.body.service_type;
  }
  persist(data);
  res.json({ category });
});

router.delete("/categories/:id", authRequired, managerOnly, (req, res) => {
  const data = store();
  const id = Number(req.params.id);
  const index = data.categories.findIndex((category) => category.id === id);
  if (index < 0) return res.status(404).json({ error: "Categoria não encontrada." });
  data.categories.splice(index, 1);
  for (const product of data.products) {
    product.category_ids = categoryIds(product).filter((categoryId) => categoryId !== id);
    product.category_id = product.category_ids[0] || null;
  }
  persist(data);
  res.json({ ok: true });
});

router.post("/products", authRequired, managerOnly, (req, res) => {
  const name = String(req.body.name || "").trim();
  const description = String(req.body.description || "").trim();
  const serviceType = String(req.body.service_type || "alacarte");
  const price = serviceType === "rodizio" ? 0 : Number(req.body.price);
  const ids = Array.isArray(req.body.category_ids) ? req.body.category_ids.map(Number) : [Number(req.body.category_id || 0)];
  const data = store();
  const validIds = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  if (!name || name.length > 80) return res.status(400).json({ error: "Informe o nome do produto (até 80 caracteres)." });
  if (!["rodizio", "alacarte", "both"].includes(serviceType)) return res.status(400).json({ error: "Tipo de produto inválido." });
  if (!Number.isFinite(price) || price < 0) return res.status(400).json({ error: "Informe um preço válido." });
  if (!validIds.length || validIds.some((id) => !data.categories.some((category) => category.id === id))) return res.status(400).json({ error: "Selecione ao menos uma categoria existente." });
  if (!productFitsCategories(serviceType, validIds, data.categories)) return res.status(400).json({ error: serviceType === "both" ? "Para um produto nos dois cardápios, selecione uma categoria de cada modalidade ou uma categoria dos dois." : "A categoria selecionada não corresponde à modalidade do produto." });
  let imageUrl = null;
  try { imageUrl = saveImage(req.body.image_data); } catch (error) { return res.status(400).json({ error: error.message }); }
  const product = {
    id: db.nextId(data, "products"), name, description: description || "Preparado na casa.", price,
    category_id: validIds[0], category_ids: validIds, service_type: serviceType,
    emoji: String(req.body.emoji || "🍕").slice(0, 8), tone: "red", image_url: imageUrl, active: 1,
  };
  data.products.push(product);
  persist(data);
  res.status(201).json({ product });
});

router.patch("/products/:id", authRequired, managerOnly, (req, res) => {
  const data = store();
  const product = data.products.find((item) => item.id === Number(req.params.id));
  if (!product) return res.status(404).json({ error: "Produto não encontrado." });
  if (req.body.name !== undefined) {
    const name = String(req.body.name).trim();
    if (!name || name.length > 80) return res.status(400).json({ error: "Nome inválido." });
    product.name = name;
  }
  if (req.body.description !== undefined) product.description = String(req.body.description).trim().slice(0, 500);
  if (req.body.service_type !== undefined) {
    if (!["rodizio", "alacarte", "both"].includes(req.body.service_type)) return res.status(400).json({ error: "Tipo inválido." });
    product.service_type = req.body.service_type;
  }
  if (product.service_type === "rodizio") product.price = 0;
  else if (req.body.price !== undefined) {
    const price = Number(req.body.price);
    if (!Number.isFinite(price) || price < 0) return res.status(400).json({ error: "Preço inválido." });
    product.price = price;
  }
  if (req.body.category_ids !== undefined) {
    if (!Array.isArray(req.body.category_ids)) return res.status(400).json({ error: "Categorias inválidas." });
    const ids = [...new Set(req.body.category_ids.map(Number))];
    if (!ids.length || ids.some((id) => !data.categories.some((category) => category.id === id))) return res.status(400).json({ error: "Selecione ao menos uma categoria existente." });
    product.category_ids = ids;
    product.category_id = ids[0];
  }
  if (!productFitsCategories(product.service_type || "alacarte", categoryIds(product), data.categories)) return res.status(400).json({ error: product.service_type === "both" ? "Selecione categorias que representem as duas modalidades." : "As categorias selecionadas não correspondem à modalidade do produto." });
  if (req.body.image_data) {
    const oldImage = product.image_url;
    try { product.image_url = saveImage(req.body.image_data); } catch (error) { return res.status(400).json({ error: error.message }); }
    removeUploadedImage(oldImage);
  }
  if (req.body.remove_image) {
    removeUploadedImage(product.image_url);
    product.image_url = null;
  }
  persist(data);
  res.json({ product });
});

router.delete("/products/:id", authRequired, managerOnly, (req, res) => {
  const data = store();
  const product = data.products.find((item) => item.id === Number(req.params.id));
  if (!product) return res.status(404).json({ error: "Produto não encontrado." });
  product.active = 0;
  persist(data);
  res.json({ ok: true });
});

router.get("/settings", authRequired, managerOnly, (req, res) => {
  const data = store();
  res.json({ table_count: data.settings.table_count, rodizio_enabled: data.settings.rodizio_enabled !== false, alacarte_enabled: data.settings.alacarte_enabled !== false });
});

router.put("/settings", authRequired, managerOnly, (req, res) => {
  const data = store();
  const tableCount = Number(req.body.table_count);
  if (!Number.isInteger(tableCount) || tableCount < 1 || tableCount > 100) return res.status(400).json({ error: "A quantidade de mesas deve ficar entre 1 e 100." });
  const occupied = data.table_sessions.filter((session) => session.active);
  if (occupied.some((session) => session.table_number > tableCount)) return res.status(400).json({ error: "Não reduza a quantidade abaixo de uma mesa que está em atendimento." });
  const rodizioEnabled = req.body.rodizio_enabled !== false;
  const alacarteEnabled = req.body.alacarte_enabled !== false;
  if (!rodizioEnabled && !alacarteEnabled) return res.status(400).json({ error: "Ative ao menos uma modalidade." });
  data.settings.table_count = tableCount;
  data.settings.rodizio_enabled = rodizioEnabled;
  data.settings.alacarte_enabled = alacarteEnabled;
  persist(data);
  res.json({ table_count: tableCount, rodizio_enabled: rodizioEnabled, alacarte_enabled: alacarteEnabled });
});

// Mesas de clientes: a ocupação existe independentemente de já haver pedidos.
router.get("/tables/available", authRequired, requireRole("cliente"), (req, res) => {
  const data = store();
  const current = userSession(data, req.user.id);
  const tables = Array.from({ length: Number(data.settings.table_count || 12) }, (_, index) => {
    const number = index + 1;
    const session = activeSession(data, number);
    const pending = session ? data.join_requests.find((item) => item.session_id === session.id && item.requester_user_id === req.user.id && item.status === "pending") : null;
    return { number, status: session ? "Ocupada" : "Livre", own: isMember(session, req.user.id), member_count: session?.members.length || 0, request_pending: !!pending, current: current?.id === session?.id };
  });
  res.json({ tables, current_table: current?.table_number || null, current_session_id: current?.id || null });
});

router.post("/tables/:number/select", authRequired, requireRole("cliente"), (req, res) => {
  const data = store();
  const number = validTableNumber(data, req.params.number);
  if (!number) return res.status(400).json({ error: "Mesa inválida." });
  const existingForUser = userSession(data, req.user.id);
  if (existingForUser) {
    if (existingForUser.table_number === number) return res.json({ session: existingForUser, already_member: true });
    return res.status(409).json({ error: `Você já está na mesa ${existingForUser.table_number}. Saia dela antes de selecionar outra.` });
  }
  const occupied = activeSession(data, number);
  if (occupied) return res.status(409).json({ error: "Esta mesa está ocupada. Use Pedir para entrar." });
  const session = {
    id: db.nextId(data, "table_sessions"),
    table_number: number,
    host_user_id: req.user.id,
    host_name: req.user.name,
    members: [{ user_id: req.user.id, name: req.user.name, joined_at: new Date().toISOString() }],
    active: true,
    created_at: new Date().toISOString(),
  };
  data.table_sessions.push(session);
  const user = data.users.find((item) => item.id === req.user.id);
  if (user) user.active_table_session_id = session.id;
  persist(data);
  res.status(201).json({ session });
});

router.post("/tables/:number/join-request", authRequired, requireRole("cliente"), (req, res) => {
  const data = store();
  const number = validTableNumber(data, req.params.number);
  if (!number) return res.status(400).json({ error: "Mesa inválida." });
  if (userSession(data, req.user.id)) return res.status(409).json({ error: "Você já está em uma mesa." });
  const session = activeSession(data, number);
  if (!session) return res.status(409).json({ error: "A mesa acabou de ficar livre. Atualize e selecione-a." });
  if (isMember(session, req.user.id)) return res.status(409).json({ error: "Você já faz parte desta mesa." });
  let request = data.join_requests.find((item) => item.session_id === session.id && item.requester_user_id === req.user.id && item.status === "pending");
  if (!request) {
    request = {
      id: db.nextId(data, "join_requests"), session_id: session.id, table_number: number,
      requester_user_id: req.user.id, requester_name: req.user.name,
      status: "pending", created_at: new Date().toISOString(), decided_at: null, decided_by: null,
    };
    data.join_requests.push(request);
    persist(data);
  }
  res.status(201).json({ request });
});

router.get("/tables/requests", authRequired, requireRole("cliente"), (req, res) => {
  const data = store();
  const memberSessions = data.table_sessions.filter((session) => session.active && isMember(session, req.user.id)).map((session) => session.id);
  const requests = data.join_requests.filter((item) => memberSessions.includes(item.session_id) || item.requester_user_id === req.user.id).filter((item) => item.status === "pending" || item.requester_user_id === req.user.id).sort((a, b) => b.id - a.id);
  res.json({ requests });
});

router.post("/tables/requests/:id/respond", authRequired, requireRole("cliente"), (req, res) => {
  const decision = String(req.body.decision || "");
  if (!["approve", "reject"].includes(decision)) return res.status(400).json({ error: "Escolha aprovar ou recusar." });
  const data = store();
  const request = data.join_requests.find((item) => item.id === Number(req.params.id));
  if (!request || request.status !== "pending") return res.status(404).json({ error: "Solicitação não encontrada ou já respondida." });
  const session = data.table_sessions.find((item) => item.id === request.session_id && item.active);
  if (!isMember(session, req.user.id)) return res.status(403).json({ error: "Somente alguém que está na mesa pode responder." });
  const requester = data.users.find((item) => item.id === request.requester_user_id);
  if (!requester) return res.status(404).json({ error: "Cliente não encontrado." });
  request.status = decision === "approve" ? "approved" : "rejected";
  request.decided_at = new Date().toISOString();
  request.decided_by = req.user.name;
  if (decision === "approve") {
    const otherSession = userSession(data, requester.id);
    if (otherSession && otherSession.id !== session.id) return res.status(409).json({ error: "Este cliente já está em outra mesa." });
    if (!isMember(session, requester.id)) session.members.push({ user_id: requester.id, name: requester.name, joined_at: new Date().toISOString() });
    requester.active_table_session_id = session.id;
  }
  persist(data);
  res.json({ request, session: decision === "approve" ? session : undefined });
});

router.get("/tables/mine", authRequired, requireRole("cliente"), (req, res) => {
  const data = store();
  const session = userSession(data, req.user.id);
  if (!session) return res.json({ session: null, requests: [] });
  const requests = data.join_requests.filter((item) => item.session_id === session.id && item.status === "pending");
  res.json({ session, requests });
});

router.post("/tables/leave", authRequired, requireRole("cliente"), (req, res) => {
  const data = store();
  const session = userSession(data, req.user.id);
  if (!session) return res.status(404).json({ error: "Você não está em uma mesa." });
  const remainingMembers = session.members.filter((member) => member.user_id !== req.user.id);
  if (!remainingMembers.length) {
    const sessionOrders = data.orders.filter((order) => order.session_id === session.id && order.status !== "Cancelado");
    const pendingDelivery = sessionOrders.some((order) => order.status !== "Pedido entregue");
    const pendingPayment = sessionOrders.some((order) => order.order_type === "alacarte" && !order.paid);
    if (pendingDelivery || pendingPayment) return res.status(409).json({ error: "Esta é a última pessoa da mesa. Peça à equipe para finalizar os pedidos e liberar a mesa antes de sair." });
    session.active = false;
    session.closed_at = new Date().toISOString();
  } else {
    session.members = remainingMembers;
    if (session.host_user_id === req.user.id) {
      const nextHost = remainingMembers[0];
      session.host_user_id = nextHost.user_id;
      session.host_name = nextHost.name;
    }
  }
  const user = data.users.find((item) => item.id === req.user.id);
  if (user) user.active_table_session_id = null;
  for (const request of data.join_requests) {
    if (request.session_id === session.id && request.status === "pending" && (!session.active || request.requester_user_id === req.user.id)) request.status = "cancelled";
  }
  persist(data);
  res.json({ ok: true, session });
});

router.get("/tables", authRequired, requireRole(...staff), (req, res) => {
  const data = store();
  const tableCount = Number(data.settings.table_count || 12);
  const tables = Array.from({ length: tableCount }, (_, index) => {
    const number = index + 1;
    const session = activeSession(data, number);
    const orders = session ? data.orders.filter((order) => order.session_id === session.id && order.status !== "Cancelado") : [];
    const unpaid = orders.filter((order) => order.order_type === "alacarte" && !order.paid);
    return {
      number,
      status: session ? "Ocupada" : "Livre",
      session_id: session?.id || null,
      members: session?.members.map((member) => member.name) || [],
      open_orders: orders.filter((order) => order.status !== "Pedido entregue" || (order.order_type === "alacarte" && !order.paid)).length,
      unpaid_total: Math.round(unpaid.reduce((sum, order) => sum + Number(order.total || 0), 0) * 100) / 100,
    };
  });
  res.json({ table_count: tableCount, tables });
});

router.post("/tables/:number/close", authRequired, requireRole(...staff), (req, res) => {
  const data = store();
  const number = validTableNumber(data, req.params.number);
  if (!number) return res.status(400).json({ error: "Mesa inválida." });
  const session = activeSession(data, number);
  if (!session) return res.status(404).json({ error: "A mesa já está livre." });
  const orders = data.orders.filter((order) => order.session_id === session.id && order.status !== "Cancelado");
  const pendingPayment = orders.some((order) => order.order_type === "alacarte" && !order.paid);
  const pendingDelivery = orders.some((order) => order.status !== "Pedido entregue");
  if (pendingPayment || pendingDelivery) return res.status(409).json({ error: "Finalize a entrega de todos os pedidos e os pagamentos do à la carte antes de liberar a mesa." });
  session.active = false;
  session.closed_at = new Date().toISOString();
  for (const user of data.users) if (user.active_table_session_id === session.id) user.active_table_session_id = null;
  for (const request of data.join_requests) if (request.session_id === session.id && request.status === "pending") request.status = "cancelled";
  persist(data);
  res.json({ ok: true, table: number });
});

router.post("/orders", authRequired, requireRole("cliente"), (req, res) => {
  const data = store();
  const session = userSession(data, req.user.id);
  if (!session) return res.status(409).json({ error: "Selecione ou entre em uma mesa antes de pedir." });
  const orderType = String(req.body.order_type || req.body.type || "");
  if (orderType === "rodizio" && data.settings.rodizio_enabled === false) return res.status(403).json({ error: "O rodízio está desativado no momento." });
  if (orderType === "alacarte" && data.settings.alacarte_enabled === false) return res.status(403).json({ error: "O à la carte está desativado no momento." });
  let calculated;
  try { calculated = calculateOrder(orderType, req.body.items, data.products); }
  catch (error) { return res.status(400).json({ error: error.message }); }
  const order = {
    id: db.nextId(data, "orders"), session_id: session.id, table_number: session.table_number,
    order_type: orderType, user_id: req.user.id, client_name: req.user.name,
    status: "Pedido recebido", paid: false, total: calculated.total,
    created_at: new Date().toISOString(),
  };
  data.orders.push(order);
  for (const line of calculated.lines) data.order_items.push({
    id: db.nextId(data, "order_items"), order_id: order.id, product_id: line.product_id,
    product_name: line.name, description: line.description, qty: line.qty,
    slices: line.slices, price: line.price, line_total: line.line_total,
  });
  persist(data);
  res.status(201).json({ order: enrichOrder(data, order) });
});

router.get("/orders", authRequired, (req, res) => {
  const data = store();
  let rows;
  if (req.user.role === "cliente") {
    const session = userSession(data, req.user.id);
    rows = session ? data.orders.filter((order) => order.session_id === session.id) : data.orders.filter((order) => order.user_id === req.user.id);
  } else {
    rows = data.orders;
  }
  rows = rows.sort((a, b) => b.id - a.id).slice(0, 150);
  res.json({ orders: rows.map((order) => enrichOrder(data, order)) });
});

router.get("/orders/open", authRequired, requireRole(...staff), (req, res) => {
  const data = store();
  const rows = data.orders.filter((order) => order.status !== "Cancelado" && (
    order.order_type === "rodizio"
      ? order.status !== "Pedido entregue"
      : (!order.paid || order.status !== "Pedido entregue")
  )).sort((a, b) => a.id - b.id).slice(0, 200);
  res.json({ orders: rows.map((order) => enrichOrder(data, order)) });
});

router.patch("/orders/:id/status", authRequired, requireRole(...staff), (req, res) => {
  const status = String(req.body.status || "");
  if (!ORDER_STATUSES.includes(status)) return res.status(400).json({ error: "Status inválido." });
  const data = store();
  const order = data.orders.find((item) => item.id === Number(req.params.id));
  if (!order) return res.status(404).json({ error: "Pedido não encontrado." });
  if (!nextOrderStatus(order.status, status, req.user.role)) return res.status(409).json({ error: "Essa mudança não segue a sequência do pedido." });
  order.status = status;
  order.updated_at = new Date().toISOString();
  persist(data);
  res.json({ order: enrichOrder(data, order) });
});

router.post("/orders/:id/pay", authRequired, requireRole("admin", "chefe"), (req, res) => {
  const data = store();
  const order = data.orders.find((item) => item.id === Number(req.params.id));
  if (!order) return res.status(404).json({ error: "Pedido não encontrado." });
  if (order.order_type !== "alacarte") return res.status(400).json({ error: "Pedidos de rodízio não têm cobrança individual." });
  if (order.paid) return res.json({ order: enrichOrder(data, order), already_paid: true });
  order.paid = true;
  order.paid_at = new Date().toISOString();
  // Pagamento não altera o andamento da cozinha/garçom.
  persist(data);
  res.json({ order: enrichOrder(data, order) });
});

router.post("/tables/:number/pay-all", authRequired, requireRole("admin", "chefe"), (req, res) => {
  const data = store();
  const number = validTableNumber(data, req.params.number);
  if (!number) return res.status(400).json({ error: "Mesa inválida." });
  const session = activeSession(data, number);
  if (!session) return res.status(404).json({ error: "Mesa não encontrada ou já liberada." });
  const orders = data.orders.filter((order) => order.session_id === session.id && order.order_type === "alacarte" && !order.paid && order.status !== "Cancelado");
  const now = new Date().toISOString();
  for (const order of orders) { order.paid = true; order.paid_at = now; }
  persist(data);
  res.json({ ok: true, paid_count: orders.length, paid_total: Math.round(orders.reduce((sum, order) => sum + Number(order.total || 0), 0) * 100) / 100 });
});

router.get("/stats", authRequired, requireRole("admin", "chefe"), (req, res) => {
  const data = store();
  const open = data.orders.filter((order) => order.status !== "Pedido entregue" && order.status !== "Cancelado");
  const alacarte = data.orders.filter((order) => order.order_type === "alacarte");
  const paid = alacarte.filter((order) => order.paid);
  const unpaid = alacarte.filter((order) => !order.paid && order.status !== "Cancelado");
  res.json({
    open_orders: open.length,
    busy_tables: data.table_sessions.filter((session) => session.active).length,
    paid_count: paid.length,
    pending_payment_count: unpaid.length,
    revenue: Math.round(paid.reduce((sum, order) => sum + Number(order.total || 0), 0) * 100) / 100,
    pending_revenue: Math.round(unpaid.reduce((sum, order) => sum + Number(order.total || 0), 0) * 100) / 100,
    product_count: data.products.filter((product) => product.active !== 0).length,
    table_count: Number(data.settings.table_count || 12),
    users_count: data.users.length,
  });
});

module.exports = router;
