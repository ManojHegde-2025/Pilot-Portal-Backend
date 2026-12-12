const mongoose = require('mongoose');

const Schema = mongoose.Schema;

const passwordResetOtpSchema = new Schema(
  {
    user_id: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    otpSalt: {
      type: String,
      required: true,
    },
    otpHash: {
      type: String,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastSentAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    consumedAt: {
      type: Date,
      default: null,
    },
    invalidatedAt: {
      type: Date,
      default: null,
    },
    resetTokenSalt: {
      type: String,
      default: null,
    },
    resetTokenHash: {
      type: String,
      default: null,
    },
    resetTokenExpiresAt: {
      type: Date,
      default: null,
    },
    resetTokenConsumedAt: {
      type: Date,
      default: null,
    },
    cleanupAt: {
      type: Date,
      required: true,
    },
  },
  { timestamps: true }
);

// TTL cleanup runs on cleanupAt so an active 10-minute resetToken is not deleted when the 5-minute OTP expires.
passwordResetOtpSchema.index({ cleanupAt: 1 }, { expireAfterSeconds: 0 });
passwordResetOtpSchema.index({ user_id: 1, createdAt: -1 });

module.exports = mongoose.model('PasswordResetOtp', passwordResetOtpSchema);
