const claimService = require("./claim.service");

async function list(req, res, next) {
  try {
    const claims = await claimService.list(req.query);
    res.json({ claims });
  } catch (err) {
    next(err);
  }
}

async function partyContext(req, res, next) {
  try {
    const context = await claimService.partyContext(req.query.customer, {
      excludeClaimId: req.query.excludeClaimId,
    });
    res.json({ context });
  } catch (err) {
    next(err);
  }
}

async function previousYearPrice(req, res, next) {
  try {
    const price = await claimService.previousYearPrice(req.query.customer, req.query.product);
    res.json({ price });
  } catch (err) {
    next(err);
  }
}

async function getOne(req, res, next) {
  try {
    const claim = await claimService.getById(req.params.id);
    res.json({ claim });
  } catch (err) {
    next(err);
  }
}

async function create(req, res, next) {
  try {
    const claim = await claimService.create(req.body);
    res.status(201).json({ claim });
  } catch (err) {
    next(err);
  }
}

async function update(req, res, next) {
  try {
    const claim = await claimService.update(req.params.id, req.body);
    res.json({ claim });
  } catch (err) {
    next(err);
  }
}

async function remove(req, res, next) {
  try {
    const result = await claimService.remove(req.params.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

module.exports = { previousYearPrice, list, partyContext, getOne, create, update, remove };
