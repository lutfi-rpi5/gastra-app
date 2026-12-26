const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { getPrisma } = require('../config/db');

function getTokenFromReq(req) {
  if (req.cookies && req.cookies[env.cookieName]) return req.cookies[env.cookieName];
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7);
  return null;
}

function attachUser(req, _res, next) {
  const token = getTokenFromReq(req);
  if (!token) {
    req.user = null;
    return next();
  }
  try {
    req.user = jwt.verify(token, env.jwtSecret);
  } catch (_e) {
    req.user = null;
  }
  return next();
}

function requireAuth(req, res, next) {
  if (req.user) return next();
  const url = req.originalUrl || req.path || '';
  if (url.startsWith('/api/')) {
    return res.status(401).json({ ok: false, message: 'Belum login.' });
  }
  return res.redirect('/login');
}

async function attachMustChangeFlag(req, _res, next) {
  req.mustChangePassword = false;
  if (req.user) {
    try {
      const prisma = getPrisma();
      const u = await prisma.user.findUnique({
        where: { id: req.user.id },
        select: { mustChangePassword: true },
      });
      req.mustChangePassword = !!(u && u.mustChangePassword);
    } catch (_e) {
      req.mustChangePassword = false;
    }
  }
  return next();
}

module.exports = { attachUser, requireAuth, attachMustChangeFlag };
