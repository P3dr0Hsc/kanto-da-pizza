const fs = require("fs");
const path = require("path");

const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, "data");
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
const DB_PATH = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : path.join(dataDir, "store.json");
const LEGACY_DB_PATH = path.join(__dirname, "..", "data", "store.json");

function defaultStore() {
  return {
    users: [], categories: [], products: [], orders: [], order_items: [],
    table_sessions: [], join_requests: [],
    settings: { table_count: 12, rodizio_enabled: true, alacarte_enabled: true },
    sequences: { users: 0, categories: 0, products: 0, orders: 0, order_items: 0, table_sessions: 0, join_requests: 0 },
  };
}

function normalize(source) {
  const s = source && typeof source === "object" && !Array.isArray(source) ? source : {};
  const d = defaultStore();
  const legacyServiceType = s.settings?.service_mode === "rodizio" ? "rodizio" : "alacarte";
  for (const key of ["users", "categories", "products", "orders", "order_items", "table_sessions", "join_requests"]) {
    if (!Array.isArray(s[key])) s[key] = [];
  }
  s.settings = { ...d.settings, ...(s.settings || {}) };
  s.settings.table_count = Math.max(1, Math.min(100, Number(s.settings.table_count) || 12));
  s.settings.rodizio_enabled = s.settings.rodizio_enabled !== false;
  s.settings.alacarte_enabled = s.settings.alacarte_enabled !== false;
  s.sequences = { ...d.sequences, ...(s.sequences || {}) };

  const legacyStatuses = { Aguardando: "Pedido recebido", Preparando: "Em preparação", Entregue: "Pedido entregue" };
  for (const order of s.orders) {
    if (legacyStatuses[order.status]) order.status = legacyStatuses[order.status];
    order.order_type ||= order.service_mode === "rodizio" ? "rodizio" : "alacarte";
    order.paid = order.order_type === "rodizio" ? false : !!order.paid;
    if (order.order_type === "rodizio") order.total = 0;
  }
  for (const user of s.users) {
    if (user.role === "dono") user.role = "admin";
    if (!user.name) user.name = "Cliente";
    if (typeof user.last_seen !== "number") user.last_seen = 0;
  }

  // Converte a ocupação antiga (inferida pelos pedidos em aberto) em sessões
  // explícitas de mesa. Assim, a atualização não deixa mesas ativas invisíveis.
  if (!s.table_sessions.length) {
    const activeOrders = s.orders.filter((order) => {
      const table = Number(order.table_number);
      return Number.isInteger(table) && table > 0 && order.status !== "Cancelado" &&
        (order.status !== "Pedido entregue" || (order.order_type === "alacarte" && !order.paid));
    });
    const tableNumbers = [...new Set(activeOrders.map((order) => Number(order.table_number)))].sort((a, b) => a - b);
    for (const tableNumber of tableNumbers) {
      const orders = activeOrders.filter((order) => Number(order.table_number) === tableNumber);
      const members = [];
      const seenUsers = new Set();
      for (const order of orders) {
        const userId = Number(order.user_id);
        if (!Number.isInteger(userId) || userId < 1 || seenUsers.has(userId)) continue;
        seenUsers.add(userId);
        const user = s.users.find((item) => Number(item.id) === userId);
        const name = String(user?.name || order.client_name || "Cliente");
        members.push({ user_id: userId, name, joined_at: order.created_at || new Date().toISOString() });
      }
      const sessionId = nextId(s, "table_sessions");
      const host = members[0] || null;
      const session = {
        id: sessionId, table_number: tableNumber, host_user_id: host?.user_id || null,
        host_name: host?.name || null, members, active: true,
        created_at: orders.map((order) => order.created_at).filter(Boolean).sort()[0] || new Date().toISOString(),
      };
      s.table_sessions.push(session);
      for (const order of orders) order.session_id = sessionId;
      for (const member of members) {
        const user = s.users.find((item) => Number(item.id) === member.user_id);
        if (user) user.active_table_session_id = sessionId;
      }
      if (tableNumber <= 100) s.settings.table_count = Math.max(s.settings.table_count, tableNumber);
    }
  }

  for (const category of s.categories) category.service_type ||= legacyServiceType;
  for (const product of s.products) {
    if (!Array.isArray(product.category_ids)) product.category_ids = product.category_id ? [product.category_id] : [];
    if (product.category_id && !product.category_ids.includes(product.category_id)) product.category_ids.push(product.category_id);
    product.service_type ||= product.order_type || legacyServiceType;
    if (!["rodizio", "alacarte", "both"].includes(product.service_type)) product.service_type = "alacarte";
    if (!Number.isFinite(Number(product.price))) product.price = 0;
  }
  for (const session of s.table_sessions) {
    if (!Array.isArray(session.members)) session.members = [];
    if (typeof session.active !== "boolean") session.active = true;
  }
  for (const item of s.order_items) {
    if (!Number.isFinite(Number(item.qty))) item.qty = 1;
    if (item.slices === undefined) item.slices = null;
    if (!Number.isFinite(Number(item.price))) item.price = 0;
  }
  for (const key of Object.keys(d.sequences)) {
    const rows = s[key];
    const highestId = Array.isArray(rows) ? rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0) : 0;
    s.sequences[key] = Math.max(Number(s.sequences[key]) || 0, highestId);
  }
  return s;
}

function load() {
  if (!fs.existsSync(DB_PATH)) {
    // Versões anteriores gravavam a base em ../data/store.json. Migra sem
    // apagar a origem para evitar perda de dados ao atualizar o projeto.
    if (!process.env.DB_PATH && !process.env.DATA_DIR && fs.existsSync(LEGACY_DB_PATH)) {
      try {
        const migrated = normalize(JSON.parse(fs.readFileSync(LEGACY_DB_PATH, "utf8")));
        save(migrated);
        return migrated;
      } catch (error) {
        throw new Error(`A base antiga existe em ${LEGACY_DB_PATH}, mas não pôde ser migrada. Preserve uma cópia antes de continuar. Detalhe: ${error.message}`);
      }
    }
    const initial = defaultStore();
    save(initial);
    return initial;
  }
  try {
    return normalize(JSON.parse(fs.readFileSync(DB_PATH, "utf8")));
  } catch (error) {
    throw new Error(`Não foi possível ler ${DB_PATH}. Faça uma cópia do arquivo antes de tentar recuperar os dados. Detalhe: ${error.message}`);
  }
}

function save(store) {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const temporary = `${DB_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(store, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temporary, DB_PATH);
}

function nextId(store, key) {
  store.sequences[key] = (Number(store.sequences[key]) || 0) + 1;
  return store.sequences[key];
}

const db = { load, save, nextId, path: DB_PATH, legacyPath: LEGACY_DB_PATH, normalize, defaultStore };
module.exports = { db };
