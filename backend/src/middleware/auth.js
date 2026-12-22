import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';
import { query } from '../config/database.js';

dotenv.config();

/**
 * A signature alone is not authority.
 *
 * The token carries only {id, email} and lives for 7 days, so until the row is
 * re-read every request, deactivating or deleting an admin does nothing: their
 * token keeps working until it expires. Re-reading the row makes "remove this
 * admin" take effect on their next request.
 *
 * Returns the row, or null when the account is gone or deactivated. Throws only
 * when the database itself is unreachable, which callers report as 503 rather
 * than treating a database outage as a bad token.
 */
const loadActiveUser = async (userId) => {
  const result = await query(
    'SELECT id, email, is_active FROM admin_user WHERE id = $1',
    [userId]
  );
  const user = result.rows[0];
  if (!user || user.is_active === false) return null;
  return user;
};

// Verify JWT token middleware
export const authenticateToken = async (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1]; // Bearer TOKEN

  if (!token) {
    return res.status(401).json({
      error: 'Access denied',
      message: 'No token provided',
    });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({
        error: 'Token expired',
        message: 'Please login again',
      });
    }
    return res.status(403).json({
      error: 'Invalid token',
      message: 'Token verification failed',
    });
  }

  try {
    const user = await loadActiveUser(decoded.id);
    if (!user) {
      return res.status(401).json({
        error: 'Access denied',
        message: 'This account is no longer active. Please login again.',
      });
    }
    // Trust the database for identity, not the token's copy of it.
    req.user = { ...decoded, id: user.id, email: user.email };
    next();
  } catch (error) {
    console.error('Auth user lookup failed:', error.message);
    return res.status(503).json({
      error: 'Service unavailable',
      message: 'Could not verify the account just now. Please retry.',
    });
  }
};

// Attach the user when a valid token is present, but never reject.
// Used by public routes that must stay open to visitors while still
// showing private data to a signed-in admin.
export const optionalAuth = async (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  // No token is the common case on these routes, and it costs no query.
  if (!token) return next();

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await loadActiveUser(decoded.id);
    if (user) req.user = { ...decoded, id: user.id, email: user.email };
  } catch {
    // A bad, expired or no-longer-valid token means the caller is treated as a
    // visitor. A database error does the same here rather than failing the
    // page: these routes must keep serving public data regardless.
  }

  next();
};

// Optional: Refresh token functionality
export const generateAccessToken = (user) => {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
    },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRY || '7d' }
  );
};
