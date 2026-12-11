const { Router } = require("express");
const controller = require("./copilot.controller");
const { requireAuth } = require("../../middleware/auth");

const router = Router();
router.use(requireAuth);

router.get("/status", controller.status);
router.post("/chat", controller.chat);
router.post("/confirm", controller.confirm);
router.post("/cancel", controller.cancel);
router.post("/speak", controller.speak);

router.get("/conversations", controller.listConversations);
router.get("/conversations/:id", controller.getConversation);
router.delete("/conversations/:id", controller.removeConversation);

module.exports = router;
