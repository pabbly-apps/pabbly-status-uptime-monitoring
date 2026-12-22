/**
 * incidents.ack_token authorises the unauthenticated responder endpoint, so it
 * must only ever leave the server inside the push sent to a routed device.
 */

// An incident row that is safe to return from an API.
export const withoutAckToken = (incident) => {
  if (!incident) return incident;
  const { ack_token, ...safe } = incident;
  return safe;
};

// Remove the token from responder links inside a logged payload (object or string).
export const redactAckLinks = (payload) => {
  if (payload === null || payload === undefined) return payload;
  const redact = (text) =>
    text.replace(/(\/api\/public\/ack\/\d+\?t=)[^&"\s]+/g, '$1[redacted]');
  return typeof payload === 'string'
    ? redact(payload)
    : JSON.parse(redact(JSON.stringify(payload)));
};
