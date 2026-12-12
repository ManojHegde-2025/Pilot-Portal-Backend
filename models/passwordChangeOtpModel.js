const mongoose = require('mongoose');

const Schema = mongoose.Schema;

const passwordChangeOtpSchema = new Schema(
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
      required: true,
      default: 0,
      min: 0,
    },
    consumedAt: {
      type: Date,
      default: null,
    },
    invalidatedAt: {
      type: Date,
      default: null,
    },
    lastSentAt: {
      type: Date,
      required: true,
    },
  },
  { timestamps: true }
);

// MongoDB TTL index for eventual cleanup (verification always enforces expiresAt explicitly)
passwordChangeOtpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
passwordChangeOtpSchema.index({ user_id: 1, createdAt: -1 });

module.exports = mongoose.model('PasswordChangeOtp', passwordChangeOtpSchema);
