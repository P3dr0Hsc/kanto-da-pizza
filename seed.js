require("dotenv").config({ path: require("path").join(__dirname, ".env") });
const { db } = require("./db");
const store = db.load();

function ensureCategory(name, service_type) {
  let row = store.categories.find((item) => item.name.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"));
  if (!row) {
    row = { id: db.nextId(store, "categories"), name, service_type };
    store.categories.push(row);
  } else {
    row.service_type ||= service_type;
  }
}

// Categorias iniciais vazias: o restaurante cadastra os próprios sabores e produtos.
ensureCategory("À la carte", "alacarte");
ensureCategory("Sabores do rodízio", "rodizio");
store.settings = {
  table_count: Number(store.settings?.table_count) || 12,
  rodizio_enabled: store.settings?.rodizio_enabled !== false,
  alacarte_enabled: store.settings?.alacarte_enabled !== false,
};
for (const product of store.products) product.service_type ||= "alacarte";
for (const category of store.categories) category.service_type ||= "alacarte";
db.save(store);
console.log("Kanto da Pizza: estrutura inicial conferida.");
