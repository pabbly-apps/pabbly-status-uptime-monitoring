// Every value this public repository has ever shown for JWT_SECRET. Anyone can
// sign an admin token with one of these, so the server must not run on them.
const PUBLISHED_JWT_SECRETS = new Set([
  'change_this_to_a_strong_random_secret',
  'generate-a-long-random-secret-key-here',
  'your-secret-key-here',
  'your-super-secret-jwt-key-change-in-production',
  '<random-string>',
  '<generate with: openssl rand -base64 32>',
]);

/**
 * @returns {{ fatal: string|null, warnings: string[] }}
 */
export const checkSecrets = (env = process.env) => {
  const secret = (env.JWT_SECRET || '').trim();
  const howTo = 'Generate one with: openssl rand -base64 32';

  if (!secret) return { fatal: `JWT_SECRET is not set. ${howTo}`, warnings: [] };
  if (PUBLISHED_JWT_SECRETS.has(secret.toLowerCase())) {
    return { fatal: `JWT_SECRET is a published example value, so anyone can sign in as admin. ${howTo}`, warnings: [] };
  }

  const warnings = [];
  if (secret.length < 32) warnings.push(`JWT_SECRET is shorter than 32 characters. ${howTo}`);
  if (!env.ENCRYPTION_KEY) warnings.push('ENCRYPTION_KEY is not set: SMTP and Home Assistant credentials are stored in plaintext.');
  return { fatal: null, warnings };
};
