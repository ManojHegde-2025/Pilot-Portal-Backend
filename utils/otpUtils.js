const crypto = require('crypto');

const OTP_EXPIRY_MS = 5 * 60 * 1000; // 5 minutes
const OTP_COOLDOWN_MS = 60 * 1000; // 60 seconds
const OTP_MAX_ATTEMPTS = 5;

function getOtpSecret() {
  const secret = process.env.OTP_SECRET || process.env.SECRET;
  if (!secret) {
    throw new Error('OTP hashing secret is not configured.');
  }
  return secret;
}

function generateNumericOtp() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

function generateOtpSalt() {
  return crypto.randomBytes(16).toString('hex');
}

function hashOtp(userId, otp, salt, secret = getOtpSecret()) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${salt}:${String(userId)}:${String(otp)}`)
    .digest('hex');
}

function verifyOtpHash(userId, candidateOtp, salt, storedHash, secret = getOtpSecret()) {
  if (!candidateOtp || !salt || !storedHash) return false;
  const candidateHash = hashOtp(userId, candidateOtp, salt, secret);
  const candidateBuf = Buffer.from(candidateHash, 'hex');
  const storedBuf = Buffer.from(String(storedHash), 'hex');
  if (candidateBuf.length !== storedBuf.length || candidateBuf.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(candidateBuf, storedBuf);
}

module.exports = {
  OTP_EXPIRY_MS,
  OTP_COOLDOWN_MS,
  OTP_MAX_ATTEMPTS,
  generateNumericOtp,
  generateOtpSalt,
  hashOtp,
  verifyOtpHash,
};
