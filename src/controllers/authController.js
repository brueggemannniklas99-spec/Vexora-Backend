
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
    .regex(/^[A-Za-z0-9_-]+$/),
  email: z.string().trim().email().max(254),
  password: z
    .string()
    .min(8)
    .refine(
      (v) => Buffer.byteLength(v, 'utf8') <= 72,
      'Password must be at most 72 bytes'
    ),
  displayName: z.string().trim().min(3).max(24).optional(),
});

const loginSchema = z.object({
  identifier: z.string().trim().min(1).max(254).optional(),
  email: z.string().trim().min(1).max(254).optional(),
  password: z.string().min(1).max(200),
}).refine(
  (data) => Boolean(data.identifier || data.email),
  { message: 'Email or username is required' }
);
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(8).refine((value) => Buffer.byteLength(value, 'utf8') <= 72, 'Password must be at most 72 bytes'),
}).refine((value) => value.currentPassword !== value.newPassword, {
  path: ['newPassword'],
  message: 'New password must be different from the current password',
});

async function register(req, res) {
  const input = registerSchema.parse(req.body);
  const { user, token } = await authService.register(input);
  res.status(201).json({ user, token });
}

async function login(req, res) {
  const input = loginSchema.parse(req.body);

  const { user, token } = await authService.login({
    identifier: input.identifier || input.email,
    password: input.password,
  });

  res.json({ user, token });
}

async function logout(req, res) {
  await authService.logout(req.user.id);
  res.json({
    message: 'Logged out. All previous tokens for this account are now invalid.'
  });
}

async function me(req, res) {
  res.json(await profileService.getProfile(req.user.id));
}

async function changePassword(req, res) {
  const input = changePasswordSchema.parse(req.body);
  res.json(await authService.changePassword(req.user.id, input.currentPassword, input.newPassword));
}

module.exports = { register, login, logout, me, changePassword };
