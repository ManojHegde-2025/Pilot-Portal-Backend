const express = require('express');

// User controller functions
const {
    signupUser,
    loginUser,
    requestPasswordChangeOtp,
    verifyOtpAndChangePassword,
} = require('../controllers/userController');
const reqAuth = require('../middleware/reqAuth');
const { createRateLimiter } = require('../middleware/rateLimit');

const router = express.Router();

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

// login route
router.post('/login', loginUser);

// sign-up route
router.post('/signup', signupUser);

// authenticated email OTP password change routes
router.post('/change-password/request-otp', reqAuth, otpRequestLimiter, (req, res) =>
    requestPasswordChangeOtp(req, res)
);
router.post('/change-password/verify-otp', reqAuth, otpVerifyLimiter, (req, res) =>
    verifyOtpAndChangePassword(req, res)
);

module.exports = router;
module.exports.otpRequestLimiter = otpRequestLimiter;
module.exports.otpVerifyLimiter = otpVerifyLimiter;
