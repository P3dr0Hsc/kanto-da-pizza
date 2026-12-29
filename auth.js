const jwt = require("jsonwebtoken");
const { db } = require("./db");
const { resolveRole } = require("./domain");

const JWT_SECRET = process.env.JWT_SECRET || "local-kanto-only-change-before-hosting-2026";
const JWT_EXPIRES = "7d";

function signToken(user) {
  return jwt.sign({ id: user.id }, JWT_SECRET, { expiresIn: JWT_EXPIRES, issuer: "kanto-da-pizza" });
}

function authRequired(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return res.status(401).json({ error: "Entre com seu nome para continuar." });
  try {
    const claims = jwt.verify(token, JWT_SECRET, { issuer: "kanto-da-pizza" });
    const store = db.load();
    const current = store.users.find((user) => user.id === claims.id);
    if (!current) return res.status(401).json({ error: "Esta sessão não está mais disponível. Entre novamente." });
    req.user = { id: current.id, name: current.name, role: resolveRole(current.name), active_table_session_id: current.active_table_session_id || null };
    next();
  } catch {
    return res.status(401).json({ error: "Sessão inválida ou expirada. Entre novamente." });
  }
}

function requireRole(...roles) {
  return (req, res, next) => req.user && roles.includes(req.user.role)
    ? next()
    : res.status(403).json({ error: "Você não tem permissão para esta ação." });
}

module.exports = { signToken, authRequired, requireRole };
