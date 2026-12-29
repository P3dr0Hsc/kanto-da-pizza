require("dotenv").config({ path: require("path").join(__dirname, ".env") });
const express = require("express");
const cors = require("cors");
const path = require("path");
const fs = require("fs");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const uploadsDir = path.join(ROOT, "uploads");
fs.mkdirSync(uploadsDir, { recursive: true });

if (process.env.NODE_ENV === "production" && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 48 || process.env.JWT_SECRET.includes("GERAR_CHAVE"))) {
  throw new Error("Configure um JWT_SECRET aleatório com pelo menos 48 caracteres no ambiente de produção.");
}
if (process.env.NODE_ENV === "production") {
  const usernames = [
    process.env.ADMIN_USERNAME || "admin",
    process.env.CHEF_USERNAME || "icaro8989",
    ...(process.env.WAITER_USERNAMES || "garcom").split(","),
  ].map((name) => String(name).trim().toLocaleLowerCase("pt-BR")).filter(Boolean);
  const defaults = new Set(["admin", "icaro8989", "garcom"]);
  if (usernames.some((name) => defaults.has(name))) {
    throw new Error("Altere ADMIN_USERNAME, CHEF_USERNAME e WAITER_USERNAMES para nomes não óbvios antes de publicar o sistema.");
  }
  if (new Set(usernames).size !== usernames.length) {
    throw new Error("Cada painel precisa ter um nome de acesso exclusivo no arquivo .env.");
  }
}

// Inicializa/migra a base antes de registrar as rotas, preservando dados legados.
require("./seed");
const routes = require("./routes");

app.disable("x-powered-by");
app.set("trust proxy", process.env.TRUST_PROXY === "1" ? 1 : false);
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  next();
});
const origins = String(process.env.CORS_ORIGIN || "").split(",").map((item) => item.trim()).filter(Boolean);
app.use(cors({ origin: origins.length ? (origin, callback) => callback(null, !origin || origins.includes(origin)) : false }));
app.use(express.json({ limit: "8mb" }));
app.use("/uploads", express.static(uploadsDir, { maxAge: "7d", immutable: true, dotfiles: "deny" }));
app.use("/api", routes);

const blocked = new Set([
  "/server.js", "/routes.js", "/db.js", "/auth.js", "/seed.js", "/domain.js",
  "/package.json", "/package-lock.json", "/store.json", "/readme.md", "/readme.txt", "/app.js",
  "/.env", "/.env.example",
]);
app.use((req, res, next) => {
  if (blocked.has(req.path.toLowerCase()) || /^\/(data|backend|node_modules|\.git)(\/|$)/i.test(req.path)) return res.status(404).end();
  next();
});
app.use(express.static(ROOT, {
  index: "index.html",
  dotfiles: "deny",
  etag: true,
  setHeaders(res, filePath) {
    if (/\.(html|js|css)$/i.test(filePath)) res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  },
}));
app.use((req, res) => req.path.startsWith("/api")
  ? res.status(404).json({ error: "Rota não encontrada." })
  : res.sendFile(path.join(ROOT, "index.html")));
app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: "Erro interno. Consulte o log do servidor." });
});

app.listen(PORT, "0.0.0.0", () => console.log(`Kanto da Pizza disponível em http://localhost:${PORT}`));
