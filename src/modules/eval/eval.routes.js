const { Router } = require('express');
const { validate } = require('../../utils/validation');
const { evalActorsBody } = require('./eval.schema');
const { createEvalActors } = require('./eval.service');

const evalActorRoutes = Router();

evalActorRoutes.post('/api/eval/actors', async (req, res) => {
  const input = validate(evalActorsBody, req.body);
  res.status(201).json(await createEvalActors(input));
});

module.exports = { evalActorRoutes };
