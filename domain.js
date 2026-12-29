const ORDER_TYPES = Object.freeze(["rodizio", "alacarte"]);
const ORDER_STATUSES = Object.freeze([
  "Pedido recebido",
  "Em preparação",
  "A caminho da mesa",
  "Pedido entregue",
  "Cancelado",
]);

function normalizeName(value) {
  const name = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 40) {
    throw new Error("Informe um nome entre 2 e 40 caracteres.");
  }
  return name;
}

function normalizeUsername(value) {
  return String(value ?? "").trim().toLocaleLowerCase("pt-BR");
}

function csvNames(value) {
  return String(value ?? "")
    .split(",")
    .map(normalizeUsername)
    .filter(Boolean);
}

function resolveRole(name, env = process.env) {
  const key = normalizeUsername(name);
  if (key && key === normalizeUsername(env.ADMIN_USERNAME || "admin")) return "admin";
  if (key && key === normalizeUsername(env.CHEF_USERNAME || "icaro8989")) return "chefe";
  if (csvNames(env.WAITER_USERNAMES || "garcom").includes(key)) return "garcom";
  return "cliente";
}

function productFitsCategories(productType, categoryIds, categories) {
  if (!['rodizio', 'alacarte', 'both'].includes(productType) || !Array.isArray(categoryIds) || !categoryIds.length) return false;
  const types = categoryIds.map((id) => categories.find((category) => category.id === id)?.service_type).filter(Boolean);
  if (productType === 'both') {
    return types.includes('both') || (types.includes('rodizio') && types.includes('alacarte'));
  }
  return types.includes('both') || types.includes(productType);
}

function calculateOrder(orderType, rawItems, products) {
  if (!ORDER_TYPES.includes(orderType)) throw new Error("Tipo de pedido inválido.");
  if (!Array.isArray(rawItems) || rawItems.length < 1 || rawItems.length > 30) {
    throw new Error("Adicione entre 1 e 30 itens ao pedido.");
  }

  const lines = [];
  let total = 0;
  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Um dos itens do pedido é inválido.");
    const product = products.find((p) => p.id === Number(raw.product_id ?? raw.id) && p.active !== 0);
    if (!product) throw new Error("Um dos itens não está mais disponível no cardápio.");
    const productType = product.service_type || product.order_type || "alacarte";
    if (productType !== "both" && productType !== orderType) {
      throw new Error(`O item ${product.name} não pertence a este cardápio.`);
    }

    if (orderType === "rodizio") {
      const slices = Number(raw.slices);
      if (!Number.isInteger(slices) || slices < 1 || slices > 20) {
        throw new Error("Cada sabor do rodízio deve ter de 1 a 20 pedaços.");
      }
      lines.push({ product_id: product.id, name: product.name, description: product.description || "", qty: 1, slices, price: 0, line_total: 0 });
      continue;
    }

    const qty = Number(raw.qty ?? raw.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 99) {
      throw new Error("A quantidade de cada produto deve ser de 1 a 99.");
    }
    const price = Number(product.price);
    if (!Number.isFinite(price) || price < 0) throw new Error(`O preço de ${product.name} está inválido.`);
    const lineTotal = Math.round(price * qty * 100) / 100;
    total = Math.round((total + lineTotal) * 100) / 100;
    lines.push({ product_id: product.id, name: product.name, description: product.description || "", qty, slices: null, price, line_total: lineTotal });
  }
  return { lines, total: orderType === "rodizio" ? 0 : total };
}

function nextOrderStatus(current, next, role) {
  if (next === "Cancelado") return role === "admin" || role === "chefe";
  const index = ORDER_STATUSES.indexOf(current);
  return index >= 0 && index < 3 && ORDER_STATUSES[index + 1] === next;
}

module.exports = { ORDER_TYPES, ORDER_STATUSES, normalizeName, normalizeUsername, csvNames, resolveRole, productFitsCategories, calculateOrder, nextOrderStatus };
