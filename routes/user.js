const express = require('express');

// User controller functions
const {
    signupUser,
    loginUser,
    getUserProfile,
    updateUserProfile,
    requestPasswordChangeOtp,
    verifyOtpAndChangePassword,
    requestForgotPasswordOtp,
    verifyForgotPasswordOtp,
    resetPasswordWithToken,
} = require('../controllers/userController');
const reqAuth = require('../middleware/reqAuth');
const { createRateLimiter } = require('../middleware/rateLimit');

const router = express.Router();

function emailKeySuffix(req) {
    const rawEmail = req.body && typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    return rawEmail || 'no-email';
}

function resetTokenKeySuffix(req) {
    const rawToken =
        req.body && typeof req.body.resetToken === 'string' ? req.body.resetToken.trim() : '';
    const dotIndex = rawToken.indexOf('.');
    return dotIndex > 0 ? rawToken.slice(0, dotIndex) : 'no-token';
}

const otpRequestLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 5,
    message: 'Too many verification code requests. Please try again later.',
});

const otpVerifyLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: 'Too many verification attempts. Please try again later.',
});

const forgotOtpRequestLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 5,
    message: 'Too many password reset requests. Please try again later.',
    keyGenerator: (req, ipPart) => `fp-req:${ipPart}:${emailKeySuffix(req)}`,
});

const forgotOtpIpLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 25,
    message: 'Too many password reset requests from this network. Please try again later.',
    keyGenerator: (_req, ipPart) => `fp-ip:${ipPart}`,
});

const forgotOtpVerifyLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: 'Too many verification attempts. Please try again later.',
    keyGenerator: (req, ipPart) => `fp-ver:${ipPart}:${emailKeySuffix(req)}`,
});

const forgotResetLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: 'Too many password reset attempts. Please try again later.',
    keyGenerator: (req, ipPart) => `fp-rst:${ipPart}:${resetTokenKeySuffix(req)}`,
});

// login route
router.post('/login', loginUser);

// sign-up route
router.post('/signup', signupUser);

// authenticated profile routes
router.get('/profile', reqAuth, (req, res) => getUserProfile(req, res));
router.patch('/update-profile', reqAuth, (req, res) => updateUserProfile(req, res));

// authenticated email OTP password change routes
router.post('/change-password/request-otp', reqAuth, otpRequestLimiter, (req, res) =>
    requestPasswordChangeOtp(req, res)
);
router.post('/change-password/verify-otp', reqAuth, otpVerifyLimiter, (req, res) =>
    verifyOtpAndChangePassword(req, res)
);

// unauthenticated forgot password email OTP routes
router.post(
    '/forgot-password/request-otp',
    forgotOtpIpLimiter,
    forgotOtpRequestLimiter,
    (req, res) => requestForgotPasswordOtp(req, res)
);
router.post('/forgot-password/verify-otp', forgotOtpVerifyLimiter, (req, res) =>
    verifyForgotPasswordOtp(req, res)
);
router.post('/forgot-password/reset-password', forgotResetLimiter, (req, res) =>
    resetPasswordWithToken(req, res)
);

module.exports = router;
module.exports.otpRequestLimiter = otpRequestLimiter;
module.exports.otpVerifyLimiter = otpVerifyLimiter;
module.exports.forgotOtpRequestLimiter = forgotOtpRequestLimiter;
module.exports.forgotOtpIpLimiter = forgotOtpIpLimiter;
module.exports.forgotOtpVerifyLimiter = forgotOtpVerifyLimiter;
module.exports.forgotResetLimiter = forgotResetLimiter;
