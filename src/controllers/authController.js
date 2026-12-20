'use strict';

const { z } = require('zod');
const authService = require('../services/authService');
const profileService = require('../services/profileService');

const registerSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3)
    .max(20)
    .regex(/^[A-Za-z0-9_-]+$/, 'Only letters, numbers, "_" and "-" are allowed'),
  email: z.string().trim().email().max(254),
  // bcrypt only uses the first 72 bytes, so longer passwords are rejected instead of silently truncated.
  password: z
    .string()
    .min(8)
    .refine((v) => Buffer.byteLength(v, 'utf8') <= 72, 'Password must be at most 72 bytes'),
  displayName: z.string().trim().min(3).max(24).optional(),
});

const loginSchema = z.object({
  identifier: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(200),
});

async function register(req, res) {
  const input = registerSchema.parse(req.body);
  const { user, token } = await authService.register(input);
  res.status(201).json({ user, token });
}

async function login(req, res) {
  const input = loginSchema.parse(req.body);
  const { user, token } = await authService.login(input);
  res.json({ user, token });
}

async function logout(req, res) {
  await authService.logout(req.user.id);
  res.json({ message: 'Logged out. All previous tokens for this account are now invalid.' });
}

async function me(req, res) {
  res.json(await profileService.getProfile(req.user.id));
}

module.exports = { register, login, logout, me };
