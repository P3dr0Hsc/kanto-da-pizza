const test = require("node:test");
const assert = require("node:assert/strict");
const { db } = require("../db");

test("migre pedidos legados sem descartar catálogo, contas ou valores", () => {
  const legacy = {
    users: [{ id: 8, name: "Cliente antigo", role: "cliente", password_hash: "hash-falso" }],
    categories: [{ id: 2, name: "Pizzas" }],
    products: [{ id: 9, name: "Pizza", price: 40, category_id: 2, active: 1 }],
    orders: [
      { id: 12, table_number: 3, user_id: 8, client_name: "Cliente antigo", service_mode: "table", status: "Preparando", total: 80, paid: 0 },
      { id: 13, table_number: 3, user_id: 8, client_name: "Cliente antigo", service_mode: "rodizio", status: "Aguardando", total: 25, paid: 1 },
    ],
    order_items: [{ id: 1, order_id: 13, product_name: "Calabresa", qty: 1, price: 25 }],
    settings: { table_count: 15, service_mode: "table" },
    sequences: { users: 8, categories: 2, products: 9, orders: 13, order_items: 1 },
  };
  const migrated = db.normalize(structuredClone(legacy));
  assert.equal(migrated.users[0].name, "Cliente antigo");
  assert.equal(migrated.products[0].service_type, "alacarte");
  assert.equal(migrated.orders[0].status, "Em preparação");
  assert.equal(migrated.orders[0].order_type, "alacarte");
  assert.equal(migrated.orders[1].status, "Pedido recebido");
  assert.equal(migrated.orders[1].order_type, "rodizio");
  assert.equal(migrated.orders[1].total, 0);
  assert.equal(migrated.orders[1].paid, false);
  assert.equal(migrated.settings.table_count, 15);
  assert.equal(migrated.settings.rodizio_enabled, true);
  assert.equal(migrated.settings.alacarte_enabled, true);
  assert.equal(migrated.order_items[0].slices, null);
  assert.equal(migrated.table_sessions.length, 1);
  assert.equal(migrated.table_sessions[0].table_number, 3);
  assert.equal(migrated.table_sessions[0].host_user_id, 8);
  assert.equal(migrated.orders[0].session_id, migrated.table_sessions[0].id);
  assert.equal(migrated.orders[1].session_id, migrated.table_sessions[0].id);
});


test("preserva o tipo de cardápio da instalação antiga em modo rodízio", () => {
  const migrated = db.normalize({
    products: [{ id: 1, name: "Calabresa", price: 0 }],
    categories: [{ id: 1, name: "Sabores" }],
    settings: { service_mode: "rodizio", table_count: 12 },
  });
  assert.equal(migrated.products[0].service_type, "rodizio");
  assert.equal(migrated.categories[0].service_type, "rodizio");
});
