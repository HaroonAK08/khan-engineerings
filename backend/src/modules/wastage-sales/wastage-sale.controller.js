const service = require("./wastage-sale.service");
async function list(req, res, next) { try { res.json({ sales: await service.list(req.query) }); } catch (e) { next(e); } }
async function create(req, res, next) { try { res.status(201).json({ sale: await service.create(req.body) }); } catch (e) { next(e); } }
async function remove(req, res, next) { try { res.json(await service.remove(req.params.id)); } catch (e) { next(e); } }
module.exports = { list, create, remove };
