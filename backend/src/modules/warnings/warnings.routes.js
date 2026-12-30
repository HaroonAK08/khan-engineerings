const { Router } = require("express");
const { requireAuth } = require("../../middleware/auth");
const warningsService = require("./warnings.service");

const router = Router();

router.use(requireAuth);

const handle = (fn) => async (req, res, next) => {
  try {
    res.json((await fn(req)) || { ok: true });
  } catch (err) {
    next(err);
  }
};

router.get("/", handle(async () => ({ report: await warningsService.getWarnings() })));
router.post("/hide", handle((req) => warningsService.hide(req.body.ref)));
router.post("/unhide", handle((req) => warningsService.unhide(req.body.ref)));
router.post("/payments/:id/move", handle((req) => warningsService.movePayment(req.params.id, req.body.customer)));
router.delete("/payments/:id", handle((req) => warningsService.removePayment(req.params.id)));
router.delete("/duplicate-orders/:id", handle((req) => warningsService.removeDuplicateOrder(req.params.id)));

module.exports = router;
