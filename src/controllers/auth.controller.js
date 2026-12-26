const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { getPrisma } = require('../config/db');

function signToken(user) {
  return jwt.sign({ id: user.id, username: user.username }, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn,
  });
}

function cookieOpts() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: false, // true jika BASE_URL https + proxy terpercaya
    maxAge: 12 * 60 * 60 * 1000,
    path: '/',
  };
}

async function showLogin(req, res) {
  if (req.user) return res.redirect('/');
  return res.render('login', { error: null });
}

async function doLogin(req, res) {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).render('login', { error: 'Isi nama pengguna dan kata sandi.' });
  }
  try {
    const prisma = getPrisma();
    const user = await prisma.user.findUnique({ where: { username: String(username) } });
    if (!user) return res.status(401).render('login', { error: 'Nama pengguna atau kata sandi salah.' });
    const ok = await bcrypt.compare(String(password), user.passwordHash);
    if (!ok) return res.status(401).render('login', { error: 'Nama pengguna atau kata sandi salah.' });
    const token = signToken(user);
    res.cookie(env.cookieName, token, cookieOpts());
    return res.redirect('/');
  } catch (e) {
    console.error('[auth] login gagal:', e.message);
    return res.status(500).render('login', { error: 'Server sibuk. Coba lagi sebentar.' });
  }
}

function doLogout(_req, res) {
  res.clearCookie(env.cookieName, { path: '/' });
  return res.redirect('/login');
}

async function changePassword(req, res) {
  const { oldPassword, newPassword, confirmPassword } = req.body || {};
  if (!newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ ok: false, message: 'Kata sandi baru minimal 6 karakter.' });
  }
  if (newPassword !== confirmPassword) {
    return res.status(400).json({ ok: false, message: 'Konfirmasi kata sandi tidak sama.' });
  }
  try {
    const prisma = getPrisma();
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user) return res.status(404).json({ ok: false, message: 'Akun tidak ditemukan.' });
    const ok = await bcrypt.compare(String(oldPassword || ''), user.passwordHash);
    if (!ok) return res.status(400).json({ ok: false, message: 'Kata sandi lama salah.' });
    const hash = await bcrypt.hash(String(newPassword), 10);
    await prisma.user.update({
      where: { id: req.user.id },
      data: { passwordHash: hash, mustChangePassword: false },
    });
    return res.json({ ok: true, message: 'Kata sandi berhasil diganti.' });
  } catch (e) {
    console.error('[auth] ganti password gagal:', e.message);
    return res.status(500).json({ ok: false, message: 'Gagal menyimpan. Coba lagi.' });
  }
}

module.exports = { showLogin, doLogin, doLogout, changePassword };
