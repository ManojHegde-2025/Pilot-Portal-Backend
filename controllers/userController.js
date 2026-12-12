const User = require('../models/userModel');
const PasswordChangeOtp = require('../models/passwordChangeOtpModel');
const jwt = require('jsonwebtoken');
const {
    OTP_EXPIRY_MS,
    OTP_COOLDOWN_MS,
    OTP_MAX_ATTEMPTS,
    generateNumericOtp,
    generateOtpSalt,
    hashOtp,
    verifyOtpHash,
} = require('../utils/otpUtils');
const { sendPasswordChangeOtpEmail } = require('../utils/emailService');

const createToken = (_id) => {
    return jwt.sign({ _id }, process.env.SECRET, { expiresIn: '3d' });
};

// login user
const loginUser = async (req, res) => {
    const { email, password } = req.body;

    try {
        const user = await User.login(email, password);
        const token = createToken(user._id);
        res.status(200).json({ email, token });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
};

// sign up user
const signupUser = async (req, res) => {
    const { name, email, password, inviteCode } = req.body;
    if (inviteCode !== process.env.INVITE_CODE) {
        return res.status(401).json({ error: 'Invalid Club Invite Code.' });
    }

    try {
        const user = await User.signup(name, email, password);
        const token = createToken(user._id);
        res.status(200).json({ email, name: user.name, token });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
};

// POST /api/user/change-password/request-otp
const requestPasswordChangeOtp = async (req, res, deps = {}) => {
    const sendEmail = deps.sendEmail || sendPasswordChangeOtpEmail;

    if (!req.user || !req.user._id) {
        return res.status(401).json({ error: 'Authentication token required' });
    }

    try {
        const user = await User.findById(req.user._id).select('_id name email');
        if (!user || !user.email) {
            return res.status(401).json({ error: 'request is not authorized' });
        }

        const now = new Date();
        const latestOtp = await PasswordChangeOtp.findOne({ user_id: user._id }).sort({
            createdAt: -1,
        });

        if (latestOtp && latestOtp.lastSentAt) {
            const elapsedMs = now.getTime() - new Date(latestOtp.lastSentAt).getTime();
            if (elapsedMs < OTP_COOLDOWN_MS) {
                const retryAfterSeconds = Math.max(
                    1,
                    Math.ceil((OTP_COOLDOWN_MS - elapsedMs) / 1000)
                );
                return res.status(429).json({
                    error: `Please wait ${retryAfterSeconds}s before requesting a new verification code.`,
                    retryAfterSeconds,
                });
            }
        }

        const otp = generateNumericOtp();
        const otpSalt = generateOtpSalt();
        const otpHash = hashOtp(user._id, otp, otpSalt);
        const expiresAt = new Date(now.getTime() + OTP_EXPIRY_MS);

        try {
            await sendEmail({
                to: user.email,
                name: user.name,
                otp,
            });
        } catch (emailError) {
            const isConfigError =
                emailError &&
                typeof emailError.message === 'string' &&
                emailError.message.includes('not configured');
            return res.status(isConfigError ? 503 : 502).json({
                error: isConfigError
                    ? 'Email delivery service is not configured yet.'
                    : 'Failed to send verification code. Please try again later.',
            });
        }

        await PasswordChangeOtp.updateMany(
            { user_id: user._id, consumedAt: null, invalidatedAt: null },
            { $set: { invalidatedAt: now } }
        );

        await PasswordChangeOtp.create({
            user_id: user._id,
            otpSalt,
            otpHash,
            expiresAt,
            attempts: 0,
            lastSentAt: now,
        });

        return res.status(200).json({
            message: 'Verification code sent to your registered email address.',
            expiresInSeconds: Math.floor(OTP_EXPIRY_MS / 1000),
            cooldownSeconds: Math.floor(OTP_COOLDOWN_MS / 1000),
        });
    } catch (error) {
        return res.status(500).json({ error: 'Unable to process verification request.' });
    }
};

// POST /api/user/change-password/verify-otp
const verifyOtpAndChangePassword = async (req, res) => {
    if (!req.user || !req.user._id) {
        return res.status(401).json({ error: 'Authentication token required' });
    }

    const { otp, newPassword, confirmPassword } = req.body || {};

    if (
        typeof otp !== 'string' ||
        typeof newPassword !== 'string' ||
        typeof confirmPassword !== 'string' ||
        !otp.trim() ||
        !newPassword ||
        !confirmPassword
    ) {
        return res.status(400).json({ error: 'OTP, new password, and confirmation are required.' });
    }

    const normalizedOtp = otp.trim();
    if (!/^\d{6}$/.test(normalizedOtp)) {
        return res.status(400).json({ error: 'Verification code must be a 6-digit number.' });
    }

    if (newPassword !== confirmPassword) {
        return res.status(400).json({ error: 'New password and confirmation do not match.' });
    }

    try {
        User.validatePasswordStrength(newPassword);
    } catch (policyError) {
        return res.status(400).json({ error: policyError.message });
    }

    try {
        const user = await User.findById(req.user._id).select('_id email');
        if (!user) {
            return res.status(401).json({ error: 'request is not authorized' });
        }

        const now = new Date();
        const activeOtp = await PasswordChangeOtp.findOne({
            user_id: user._id,
            consumedAt: null,
            invalidatedAt: null,
        }).sort({ createdAt: -1 });

        if (!activeOtp) {
            return res.status(400).json({
                error: 'No active verification code found. Please request a new code.',
            });
        }

        if (new Date(activeOtp.expiresAt).getTime() <= now.getTime()) {
            await PasswordChangeOtp.updateOne(
                { _id: activeOtp._id, invalidatedAt: null },
                { $set: { invalidatedAt: now } }
            );
            return res.status(400).json({
                error: 'Verification code has expired. Please request a new code.',
            });
        }

        if (activeOtp.attempts >= OTP_MAX_ATTEMPTS) {
            await PasswordChangeOtp.updateOne(
                { _id: activeOtp._id, invalidatedAt: null },
                { $set: { invalidatedAt: now } }
            );
            return res.status(400).json({
                error: 'Maximum verification attempts exceeded. Please request a new code.',
            });
        }

        const isMatch = verifyOtpHash(
            user._id,
            normalizedOtp,
            activeOtp.otpSalt,
            activeOtp.otpHash
        );

        if (!isMatch) {
            const incremented = await PasswordChangeOtp.findOneAndUpdate(
                {
                    _id: activeOtp._id,
                    consumedAt: null,
                    invalidatedAt: null,
                    attempts: { $lt: OTP_MAX_ATTEMPTS },
                },
                { $inc: { attempts: 1 } },
                { new: true }
            );

            const attemptsUsed = incremented ? incremented.attempts : OTP_MAX_ATTEMPTS;
            if (attemptsUsed >= OTP_MAX_ATTEMPTS) {
                await PasswordChangeOtp.updateOne(
                    { _id: activeOtp._id, invalidatedAt: null },
                    { $set: { invalidatedAt: now } }
                );
                return res.status(400).json({
                    error: 'Maximum verification attempts exceeded. Please request a new code.',
                });
            }

            return res.status(400).json({
                error: 'Invalid verification code.',
                remainingAttempts: Math.max(0, OTP_MAX_ATTEMPTS - attemptsUsed),
            });
        }

        // Atomically consume the single-use OTP before updating the password so concurrent requests cannot reuse it
        const claimedOtp = await PasswordChangeOtp.findOneAndUpdate(
            {
                _id: activeOtp._id,
                user_id: user._id,
                consumedAt: null,
                invalidatedAt: null,
                expiresAt: { $gt: now },
                attempts: { $lt: OTP_MAX_ATTEMPTS },
            },
            { $set: { consumedAt: now } },
            { new: true }
        );

        if (!claimedOtp) {
            return res.status(400).json({
                error: 'Verification code is invalid, expired, or has already been used.',
            });
        }

        const hashedPassword = await User.hashPassword(newPassword);
        await User.updateOne({ _id: user._id }, { $set: { password: hashedPassword } });

        await PasswordChangeOtp.updateMany(
            { user_id: user._id, consumedAt: null, invalidatedAt: null },
            { $set: { invalidatedAt: now } }
        );

        return res.status(200).json({
            message: 'Password updated successfully.',
        });
    } catch (error) {
        return res.status(500).json({ error: 'Unable to update password right now.' });
    }
};

module.exports = {
    loginUser,
    signupUser,
    requestPasswordChangeOtp,
    verifyOtpAndChangePassword,
};
