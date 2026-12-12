const crypto = require('crypto');

const RESET_TOKEN_EXPIRY_MS = 10 * 60 * 1000;

function getTokenSecret(overrideSecret) {
  return (
    overrideSecret ||
    process.env.OTP_HASH_SECRET ||
    process.env.SECRET ||
    'pilot-portal-reset-token-fallback'
  );
}

function generateResetSecret() {
  return crypto.randomBytes(32).toString('hex');
}

function generateResetSalt() {
  return crypto.randomBytes(16).toString('hex');
}

function hashResetToken(recordId, userId, rawSecret, salt, secret) {
  return crypto
    .createHmac('sha256', getTokenSecret(secret))
    .update(`reset:${String(recordId)}:${String(userId)}:${String(rawSecret)}:${String(salt)}`)
    .digest('hex');
}

function verifyResetTokenHash(recordId, userId, candidateSecret, salt, storedHash, secret) {
  if (!candidateSecret || !salt || !storedHash) {
    return false;
  }

  const candidateHash = hashResetToken(recordId, userId, candidateSecret, salt, secret);
  const candidateBuf = Buffer.from(candidateHash, 'hex');
  const storedBuf = Buffer.from(String(storedHash), 'hex');

  if (candidateBuf.length === 0 || candidateBuf.length !== storedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(candidateBuf, storedBuf);
}

function formatResetToken(recordId, rawSecret) {
  return `${String(recordId)}.${String(rawSecret)}`;
}

function parseResetToken(token) {
  if (typeof token !== 'string') {
    return null;
  }

  const trimmed = token.trim();
  const dotIndex = trimmed.indexOf('.');
  if (dotIndex <= 0 || dotIndex !== trimmed.lastIndexOf('.')) {
    return null;
  }

  const recordId = trimmed.slice(0, dotIndex);
  const rawSecret = trimmed.slice(dotIndex + 1);

  if (!/^[a-fA-F0-9]{24}$/.test(recordId) || !/^[a-fA-F0-9]{64}$/.test(rawSecret)) {
    return null;
  }

  return { recordId, rawSecret };
}

module.exports = {
  RESET_TOKEN_EXPIRY_MS,
  generateResetSecret,
  generateResetSalt,
  hashResetToken,
  verifyResetTokenHash,
  formatResetToken,
  parseResetToken,
};
