import net from 'net';
import { sendSecurityAlert } from '../services/googleChatService.js';

const WINDOW_MS = 15 * 60 * 1000;
const COOLDOWN_MS = 60 * 60 * 1000;
const THRESHOLD = 20;

let windowStart = 0;
let lastAlertAt = -Infinity;
let total = 0;
let sources = new Map();

// Behind Cloudflare req.ip is an edge address, so prefer the header. It can be
// forged on a direct connection, so it only labels the alert: the trigger is
// the overall count, which a forged header cannot dodge.
const sourceOf = (req) => {
  const forwarded = req.get('cf-connecting-ip');
  return net.isIP(forwarded || '') ? forwarded : req.ip;
};

/**
 * Count refused requests on the sign-in and admin routes, and post one Google
 * Chat alert when there is a burst of them.
 */
export const securityMonitor = (req, res, next) => {
  res.on('finish', () => {
    if (![401, 403, 429].includes(res.statusCode)) return;

    const now = Date.now();
    if (now - windowStart > WINDOW_MS) {
      windowStart = now;
      total = 0;
      sources = new Map();
    }

    total += 1;
    const source = sourceOf(req);
    if (sources.has(source) || sources.size < 1000) sources.set(source, (sources.get(source) || 0) + 1);

    if (total < THRESHOLD || now - lastAlertAt < COOLDOWN_MS) return;
    lastAlertAt = now;

    const top = [...sources].sort((a, b) => b[1] - a[1]).slice(0, 5);
    console.warn(`Security: ${total} refused sign-in/admin requests in 15 minutes`, top);
    sendSecurityAlert(total, top);
  });
  next();
};
