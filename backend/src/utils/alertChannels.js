import { decrypt } from './encryption.js';

const blank = (value) => !value || !String(value).trim();

// A stored secret that cannot be read back, usually a lost or changed ENCRYPTION_KEY.
const unreadable = (stored) => !blank(stored) && blank(decrypt(stored));

/**
 * Alert channels that look switched on but would deliver nothing.
 * @param {object} s - a system_settings row with its stored (unmasked) secrets
 * @returns {string[]}
 */
export const alertChannelProblems = (s) => {
  if (!s) return [];
  const problems = [];

  if (s.google_chat_webhook_enabled && blank(s.google_chat_webhook_url)) {
    problems.push('Google Chat alerts are on but have no webhook URL');
  }
  if (s.webhook_enabled && blank(s.webhook_url)) {
    problems.push('Webhook alerts are on but have no URL');
  }
  if (s.critical_alert_enabled) {
    const missing = [];
    if (blank(s.ha_base_url)) missing.push('a Home Assistant URL');
    if (blank(s.ha_token)) missing.push('a token');
    if (blank(s.ha_notify_targets)) missing.push('any devices');
    if (missing.length) problems.push(`Phone alarm is on but does not have ${missing.join(' or ')}`);
    if (unreadable(s.ha_token)) problems.push('Phone alarm token cannot be decrypted (check ENCRYPTION_KEY)');
  }
  if (!blank(s.smtp_host) && !blank(s.smtp_user)) {
    if (blank(s.smtp_recipients) && blank(s.notification_email)) problems.push('Email is configured but has no recipients');
    if (unreadable(s.smtp_pass)) problems.push('SMTP password cannot be decrypted (check ENCRYPTION_KEY)');
  }
  return problems;
};
