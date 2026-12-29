const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");

let runtimeDependenciesAvailable = true;
for (const dependency of ["express", "cors", "dotenv", "jsonwebtoken"]) {
  try { require.resolve(dependency); } catch (_) { runtimeDependenciesAvailable = false; }
}

async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function request(base, route, { token, method = "GET", body } = {}) {
  const response = await fetch(`${base}/api${route}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

async function enter(base, name) {
  const result = await request(base, "/auth/enter", { method: "POST", body: { name } });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data;
}

test("API completa: mesa compartilhada, rodízio, à la carte, pagamento e entrega", {
  timeout: 30000,
  skip: !runtimeDependenciesAvailable && "Dependências de runtime ausentes; a CI instala com npm ci.",
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "kanto-api-test-"));
  const port = await unusedPort();
  const base = `http://127.0.0.1:${port}`;
  const dbPath = path.join(directory, "store.json");
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env,
      NODE_ENV: "test",
      PORT: String(port),
      DATA_DIR: directory,
      DB_PATH: dbPath,
      JWT_SECRET: "integration-test-secret-with-at-least-forty-eight-characters-long",
      ADMIN_USERNAME: "admin-teste",
      CHEF_USERNAME: "chefe-teste",
      WAITER_USERNAMES: "garcom-teste",
    },
    stdio: "ignore",
  });

  t.after(() => {
    if (child.exitCode === null) child.kill("SIGTERM");
    fs.rmSync(directory, { recursive: true, force: true });
  });

  let ready = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    if (child.exitCode !== null) throw new Error(`Servidor encerrou antes de iniciar (código ${child.exitCode}).`);
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) { ready = true; break; }
    } catch (_) {
      // O processo ainda está inicializando.
    }
    await wait(100);
  }
  assert.equal(ready, true, "Servidor não ficou pronto dentro do limite de inicialização.");

  const admin = await enter(base, "admin-teste");
  const waiter = await enter(base, "garcom-teste");
  const customerA = await enter(base, "Marina");
  const customerB = await enter(base, "Rafael");
  assert.equal(admin.user.role, "admin");
  assert.equal(waiter.user.role, "garcom");
  assert.equal(customerA.user.role, "cliente");

  const initialMenu = await request(base, "/menu", { token: admin.token });
  assert.equal(initialMenu.status, 200);
  const rodizioCategory = initialMenu.data.categories.find((category) => category.service_type === "rodizio");
  const alacarteCategory = initialMenu.data.categories.find((category) => category.service_type === "alacarte");
  assert.ok(rodizioCategory && alacarteCategory, "Categorias iniciais das duas modalidades precisam existir.");

  const invalidProduct = await request(base, "/products", {
    token: admin.token, method: "POST",
    body: { name: "Produto incompatível", service_type: "rodizio", price: 0, category_ids: [alacarteCategory.id] },
  });
  assert.equal(invalidProduct.status, 400);

  const rodizioProduct = await request(base, "/products", {
    token: admin.token, method: "POST",
    body: { name: "Calabresa", service_type: "rodizio", price: 0, category_ids: [rodizioCategory.id] },
  });
  const alacarteProduct = await request(base, "/products", {
    token: admin.token, method: "POST",
    body: { name: "Refrigerante", service_type: "alacarte", price: 8.5, category_ids: [alacarteCategory.id] },
  });
  assert.equal(rodizioProduct.status, 201);
  assert.equal(alacarteProduct.status, 201);

  const selected = await request(base, "/tables/1/select", { token: customerA.token, method: "POST", body: {} });
  assert.equal(selected.status, 201);
  const occupiedAttempt = await request(base, "/tables/1/select", { token: customerB.token, method: "POST", body: {} });
  assert.equal(occupiedAttempt.status, 409);

  const joinRequest = await request(base, "/tables/1/join-request", { token: customerB.token, method: "POST", body: {} });
  assert.equal(joinRequest.status, 201);
  const pending = await request(base, "/tables/requests", { token: customerA.token });
  assert.equal(pending.data.requests.length, 1);
  const approved = await request(base, `/tables/requests/${joinRequest.data.request.id}/respond`, {
    token: customerA.token, method: "POST", body: { decision: "approve" },
  });
  assert.equal(approved.status, 200);
  assert.equal(approved.data.session.members.length, 2);

  const rodizioOrder = await request(base, "/orders", {
    token: customerA.token, method: "POST",
    body: { order_type: "rodizio", items: [{ product_id: rodizioProduct.data.product.id, slices: 5 }] },
  });
  const alacarteOrder = await request(base, "/orders", {
    token: customerB.token, method: "POST",
    body: { order_type: "alacarte", items: [{ product_id: alacarteProduct.data.product.id, qty: 2 }] },
  });
  assert.equal(rodizioOrder.status, 201);
  assert.equal(rodizioOrder.data.order.total, 0);
  assert.equal(rodizioOrder.data.order.items[0].slices, 5);
  assert.equal(alacarteOrder.status, 201);
  assert.equal(alacarteOrder.data.order.total, 17);

  const waiterPayment = await request(base, `/orders/${alacarteOrder.data.order.id}/pay`, {
    token: waiter.token, method: "POST", body: {},
  });
  assert.equal(waiterPayment.status, 403, "Garçom não deve marcar pagamento no caixa.");
  const paid = await request(base, `/orders/${alacarteOrder.data.order.id}/pay`, {
    token: admin.token, method: "POST", body: {},
  });
  assert.equal(paid.status, 200);
  assert.equal(paid.data.order.paid, true);
  assert.equal(paid.data.order.status, "Pedido recebido", "Pagamento não altera o status de entrega.");

  for (const status of ["Em preparação", "A caminho da mesa", "Pedido entregue"]) {
    const update = await request(base, `/orders/${rodizioOrder.data.order.id}/status`, {
      token: waiter.token, method: "PATCH", body: { status },
    });
    assert.equal(update.status, 200, JSON.stringify(update.data));
  }
  for (const status of ["Em preparação", "A caminho da mesa", "Pedido entregue"]) {
    const update = await request(base, `/orders/${alacarteOrder.data.order.id}/status`, {
      token: waiter.token, method: "PATCH", body: { status },
    });
    assert.equal(update.status, 200, JSON.stringify(update.data));
  }

  const customerOrders = await request(base, "/orders", { token: customerA.token });
  assert.equal(customerOrders.status, 200);
  assert.equal(customerOrders.data.orders.length, 2, "Pessoas da mesma mesa devem ver os pedidos da sessão.");
  const stats = await request(base, "/stats", { token: admin.token });
  assert.equal(stats.status, 200);
  assert.equal(stats.data.revenue, 17);

  const closed = await request(base, "/tables/1/close", { token: waiter.token, method: "POST", body: {} });
  assert.equal(closed.status, 200, JSON.stringify(closed.data));
  const myTable = await request(base, "/tables/mine", { token: customerA.token });
  assert.equal(myTable.data.session, null);
});
