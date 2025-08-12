// utils/auth.js
const jwt = require('jsonwebtoken');

const ACCESS_EXPIRES = '15m';
const REFRESH_EXPIRES = '30d';

function signAccessToken(user) {
  return jwt.sign({ sub: user._id, email: user.email }, process.env.JWT_ACCESS_SECRET, { expiresIn: ACCESS_EXPIRES });
}
function signRefreshToken(user) {
  return jwt.sign({ sub: user._id, tv: user.tokenVersion }, process.env.JWT_REFRESH_SECRET, { expiresIn: REFRESH_EXPIRES });
}

function authRequired(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ message: 'Missing token' });
  try {
    const payload = jwt.verify(token, process.env.JWT_ACCESS_SECRET);
    req.user = payload; // { sub, email, iat, exp }
    return next();
  } catch {
    return res.status(401).json({ message: 'Invalid/expired token' });
  }
}

module.exports = { signAccessToken, signRefreshToken, authRequired };
