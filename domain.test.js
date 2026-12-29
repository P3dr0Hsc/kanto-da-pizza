const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeName, resolveRole, productFitsCategories, calculateOrder, nextOrderStatus,
} = require("../domain");

const products = [
  { id: 1, name: "Calabresa", service_type: "rodizio", price: 0, active: 1 },
  { id: 2, name: "Refrigerante", service_type: "alacarte", price: 7.5, active: 1 },
  { id: 3, name: "Pizza especial", service_type: "both", price: 42.9, active: 1 },
  { id: 4, name: "Inativo", service_type: "alacarte", price: 10, active: 0 },
];

test("normaliza nomes e rejeita entradas fora do limite", () => {
  assert.equal(normalizeName("  Ana   Maria  "), "Ana Maria");
  assert.equal(normalizeName("João"), "João");
  assert.throws(() => normalizeName("A"), /entre 2 e 40/);
  assert.throws(() => normalizeName("x".repeat(41)), /entre 2 e 40/);
});

test("resolve cargos exclusivamente pelos nomes configurados", () => {
  const env = { ADMIN_USERNAME: "Dono_Interno", CHEF_USERNAME: "Cozinha", WAITER_USERNAMES: "garcom1, garcom2" };
  assert.equal(resolveRole(" dono_interno ", env), "admin");
  assert.equal(resolveRole("COZINHA", env), "chefe");
  assert.equal(resolveRole("Garcom2", env), "garcom");
  assert.equal(resolveRole("Cliente normal", env), "cliente");
  assert.equal(resolveRole("Dono_Interno", { ...env, CHEF_USERNAME: "Dono_Interno" }), "admin");
});

test("calcula à la carte no servidor com total em centavos", () => {
  const result = calculateOrder("alacarte", [
    { product_id: 2, qty: 2 },
    { product_id: 3, qty: 1 },
  ], products);
  assert.equal(result.total, 57.9);
  assert.deepEqual(result.lines.map((line) => line.line_total), [15, 42.9]);
});

test("rodízio guarda pedaços e nunca cobra por sabor", () => {
  const result = calculateOrder("rodizio", [
    { product_id: 1, slices: 5 },
    { product_id: 3, slices: 3 },
  ], products);
  assert.equal(result.total, 0);
  assert.deepEqual(result.lines.map((line) => line.slices), [5, 3]);
  assert.deepEqual(result.lines.map((line) => line.price), [0, 0]);
});

test("impede modalidade errada, item inativo e quantidades inválidas", () => {
  assert.throws(() => calculateOrder("rodizio", [null], products), /itens.*inválido/i);
  assert.throws(() => calculateOrder("rodizio", [{ product_id: 2, slices: 3 }], products), /não pertence/i);
  assert.throws(() => calculateOrder("alacarte", [{ product_id: 4, qty: 1 }], products), /não está mais disponível/i);
  assert.throws(() => calculateOrder("rodizio", [{ product_id: 1, slices: 21 }], products), /1 a 20/);
  assert.throws(() => calculateOrder("alacarte", [{ product_id: 2, qty: 100 }], products), /1 a 99/);
  assert.throws(() => calculateOrder("entrega", [{ product_id: 2, qty: 1 }], products), /Tipo de pedido inválido/);
});

test("status só avança uma etapa; cancelamento é administrativo", () => {
  assert.equal(nextOrderStatus("Pedido recebido", "Em preparação", "garcom"), true);
  assert.equal(nextOrderStatus("Pedido recebido", "Pedido entregue", "garcom"), false);
  assert.equal(nextOrderStatus("Em preparação", "A caminho da mesa", "garcom"), true);
  assert.equal(nextOrderStatus("A caminho da mesa", "Pedido entregue", "garcom"), true);
  assert.equal(nextOrderStatus("Pedido recebido", "Cancelado", "garcom"), false);
  assert.equal(nextOrderStatus("Pedido recebido", "Cancelado", "chefe"), true);
});


test("valida a compatibilidade de produtos com categorias dos cardápios", () => {
  const categories = [
    { id: 1, service_type: "rodizio" },
    { id: 2, service_type: "alacarte" },
    { id: 3, service_type: "both" },
  ];
  assert.equal(productFitsCategories("rodizio", [1], categories), true);
  assert.equal(productFitsCategories("rodizio", [2], categories), false);
  assert.equal(productFitsCategories("alacarte", [3], categories), true);
  assert.equal(productFitsCategories("both", [3], categories), true);
  assert.equal(productFitsCategories("both", [1, 2], categories), true);
  assert.equal(productFitsCategories("both", [1], categories), false);
});
