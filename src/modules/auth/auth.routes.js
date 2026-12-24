const { Router } = require('express');
const { currentUser, requireAuth } = require('../../middleware/auth');
const { limitSignIns, limitGuesses } = require('../../middleware/rateLimit');
const { validate } = require('../../utils/validation');
const { loginBody, registerBody } = require('./auth.schema');
const { getUser, login, register } = require('./auth.service');

const authRoutes = Router();

authRoutes.post('/api/auth/register', limitSignIns, async (req, res) => {
  res.status(201).json(await register(validate(registerBody, req.body)));
});

authRoutes.post('/api/auth/login', limitSignIns, limitGuesses, async (req, res) => {
  const { email, password } = validate(loginBody, req.body);
  res.json(await login(email, password));
});

authRoutes.get('/api/auth/me', requireAuth, async (req, res) => {
  res.json({ user: await getUser(currentUser(req).id) });
});

module.exports = { authRoutes };
