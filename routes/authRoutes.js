// routes/auth.js
const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { signAccessToken, signRefreshToken } = require('../utils/auth');

const router = express.Router();

const RegisterSchema = z.object({
  name: z.string().min(1).max(60),
  email: z.string().email(),
  password: z.string().min(6).max(100),
});

router.post('/register', async (req, res) => {
  try {
    const { name, email, password } = RegisterSchema.parse(req.body);
    const exists = await User.findOne({ email });
    if (exists) return res.status(409).json({ message: 'Email already in use' });

    const passwordHash = await bcrypt.hash(password, 12);
    const user = await User.create({ name, email, passwordHash });

    const accessToken = signAccessToken(user);
    const refreshToken = signRefreshToken(user);

    res.json({ user: { _id: user._id, name: user.name, email: user.email }, accessToken, refreshToken });
  } catch (e) {
    res.status(400).json({ message: e.errors?.[0]?.message || e.message });
  }
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
});

router.post('/login', async (req, res) => {
  try {
    const { email, password } = LoginSchema.parse(req.body);
    const user = await User.findOne({ email });
    if (!user) return res.status(401).json({ message: 'Invalid credentials' });

    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) return res.status(401).json({ message: 'Invalid credentials' });

    const accessToken = signAccessToken(user);
    const refreshToken = signRefreshToken(user);

    res.json({ user: { _id: user._id, name: user.name, email: user.email }, accessToken, refreshToken });
  } catch (e) {
    res.status(400).json({ message: e.errors?.[0]?.message || e.message });
  }
});

router.post('/refresh', async (req, res) => {
  // body: { refreshToken }
  const { refreshToken } = req.body || {};
  if (!refreshToken) return res.status(400).json({ message: 'refreshToken required' });
  try {
    const payload = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET); // { sub, tv }
    const user = await User.findById(payload.sub);
    if (!user || user.tokenVersion !== payload.tv) return res.status(401).json({ message: 'Invalid refresh' });

    const accessToken = signAccessToken(user);
    const newRefreshToken = signRefreshToken(user); // rotate
    return res.json({ accessToken, refreshToken: newRefreshToken });
  } catch {
    return res.status(401).json({ message: 'Invalid refresh' });
  }
});

router.post('/logout', async (req, res) => {
  // Invalidate all refresh tokens by bumping version
  const { userId } = req.body || {};
  if (!userId) return res.status(400).json({ message: 'userId required' });
  await User.findByIdAndUpdate(userId, { $inc: { tokenVersion: 1 } });
  res.status(204).end();
});

module.exports = router;
