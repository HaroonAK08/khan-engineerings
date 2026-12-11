const copilotService = require("./copilot.service");
const tts = require("./copilot.tts");

async function status(req, res, next) {
  try {
    res.json(await copilotService.status());
  } catch (err) {
    next(err);
  }
}

/** Returns spoken audio for a reply. The client falls back to browser speech on 503. */
async function speak(req, res, next) {
  try {
    const { audio, voice, engine, contentType } = await tts.synthesize(req.body.text);
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Length", audio.length);
    res.setHeader("X-Voice", voice);
    res.setHeader("X-Voice-Engine", engine);
    res.setHeader("Cache-Control", "no-store");
    res.send(audio);
  } catch (err) {
    next(err);
  }
}

async function chat(req, res, next) {
  try {
    res.json(
      await copilotService.chat({
        userId: req.user.sub,
        conversationId: req.body.conversationId,
        message: req.body.message,
        pageContext: req.body.pageContext,
      })
    );
  } catch (err) {
    next(err);
  }
}

async function confirm(req, res, next) {
  try {
    res.json(
      await copilotService.confirmProposal({
        userId: req.user.sub,
        conversationId: req.body.conversationId,
        proposalId: req.body.proposalId,
        force: req.body.force === true,
      })
    );
  } catch (err) {
    next(err);
  }
}

async function cancel(req, res, next) {
  try {
    res.json(
      await copilotService.cancelProposal({
        userId: req.user.sub,
        conversationId: req.body.conversationId,
        proposalId: req.body.proposalId,
      })
    );
  } catch (err) {
    next(err);
  }
}

async function listConversations(req, res, next) {
  try {
    res.json({ conversations: await copilotService.listConversations(req.user.sub) });
  } catch (err) {
    next(err);
  }
}

async function getConversation(req, res, next) {
  try {
    res.json(await copilotService.getConversation(req.user.sub, req.params.id));
  } catch (err) {
    next(err);
  }
}

async function removeConversation(req, res, next) {
  try {
    res.json(await copilotService.removeConversation(req.user.sub, req.params.id));
  } catch (err) {
    next(err);
  }
}

module.exports = {
  status,
  speak,
  chat,
  confirm,
  cancel,
  listConversations,
  getConversation,
  removeConversation,
};
