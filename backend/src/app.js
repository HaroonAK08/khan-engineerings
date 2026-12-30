const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const authRoutes = require("./modules/auth/auth.routes");
const supplierRoutes = require("./modules/suppliers/supplier.routes");
const purchaseRoutes = require("./modules/purchases/purchase.routes");
const ledgerRoutes = require("./modules/ledger/ledger.routes");
const inventoryRoutes = require("./modules/inventory/inventory.routes");
const productRoutes = require("./modules/products/product.routes");
const productionRoutes = require("./modules/production/production.routes");
const expenseRoutes = require("./modules/expenses/expense.routes");
const customerRoutes = require("./modules/customers/customer.routes");
const partyGroupRoutes = require("./modules/party-groups/party-group.routes");
const salesmanRoutes = require("./modules/salesmen/salesman.routes");
const builtyRoutes = require("./modules/builty/builty.routes");
const financeRoutes = require("./modules/finance/finance.routes");
const dashboardRoutes = require("./modules/dashboard/dashboard.routes");
const reportsRoutes = require("./modules/reports/reports.routes");
const claimRoutes = require("./modules/claims/claim.routes");
const workerRoutes = require("./modules/workers/worker.routes");
const settingsRoutes = require("./modules/settings/settings.routes");
const assetRoutes = require("./modules/assets/asset.routes");
const personalBanksRoutes = require("./modules/personal-banks/personal-banks.routes");
const notesRoutes = require("./modules/notes/note.routes");
const syncRoutes = require("./modules/sync/sync.routes");
const copilotRoutes = require("./modules/copilot/copilot.routes");
const wastageSaleRoutes = require("./modules/wastage-sales/wastage-sale.routes");
const { notFound, errorHandler } = require("./middleware/errorHandler");
const { requestCache } = require("./utils/request-cache");

const app = express();

const allowedOrigins = (process.env.CORS_ORIGIN || "http://localhost:3000,http://localhost:3001")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);

// Vercel pre-parses JSON into req.body. Calling express.json() again can hang forever
// waiting for a request stream that already ended (looks like CORS / provisional headers).
app.use((req, _res, next) => {
  if (process.env.VERCEL) {
    try {
      if (Buffer.isBuffer(req.body)) {
        const raw = req.body.toString("utf8");
        req.body = raw ? JSON.parse(raw) : {};
      } else if (typeof req.body === "string") {
        req.body = req.body ? JSON.parse(req.body) : {};
      } else if (req.body == null) {
        req.body = {};
      }
    } catch {
      req.body = {};
    }
    return next();
  }
  return express.json()(req, _res, next);
});

app.use(cookieParser());

// Collapses repeated identical reads within a single GET (settings, stock
// aggregates, purchase rates). Not installed for writes — see request-cache.js.
app.use(requestCache);

app.get("/api/health", (req, res) => res.json({ status: "ok" }));
app.use("/api/auth", authRoutes);
app.use("/api/suppliers", supplierRoutes);
app.use("/api/purchases", purchaseRoutes);
app.use("/api/suppliers/:supplierId/ledger", ledgerRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/products", productRoutes);
app.use("/api/production", productionRoutes);
app.use("/api/expenses", expenseRoutes);
app.use("/api/workers", workerRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/assets", assetRoutes);
app.use("/api/personal-banks", personalBanksRoutes);
app.use("/api/notes", notesRoutes);
app.use("/api/sync", syncRoutes);
app.use("/api/copilot", copilotRoutes);
app.use("/api/wastage-sales", wastageSaleRoutes);
app.use("/api/customers", customerRoutes);
app.use("/api/party-groups", partyGroupRoutes);
app.use("/api/salesmen", salesmanRoutes);
app.use("/api/builty", builtyRoutes);
app.use("/api/claims", claimRoutes);
app.use("/api/finance", financeRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/reports", reportsRoutes);
app.use("/api/warnings", require("./modules/warnings/warnings.routes"));

app.use(notFound);
app.use(errorHandler);

module.exports = app;
