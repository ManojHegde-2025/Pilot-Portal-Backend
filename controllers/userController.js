const User = require('../models/userModel');
const PasswordChangeOtp = require('../models/passwordChangeOtpModel');
const PasswordResetOtp = require('../models/passwordResetOtpModel');
const Validator = require('validator');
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
const {
    RESET_TOKEN_EXPIRY_MS,
    generateResetSecret,
    generateResetSalt,
    hashResetToken,
    verifyResetTokenHash,
    formatResetToken,
    parseResetToken,
} = require('../utils/resetTokenUtils');
const {
    sendPasswordChangeOtpEmail,
    sendPasswordResetOtpEmail,
} = require('../utils/emailService');

function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function findUserByEmail(rawEmail) {
    const trimmed = String(rawEmail || '').trim();
    if (!trimmed) {
        return null;
    }

    const exact = await User.findOne({ email: trimmed }).select('_id name email');
    if (exact) {
        return exact;
    }

    return User.findOne({
        email: { $regex: new RegExp(`^${escapeRegex(trimmed)}$`, 'i') },
    }).select('_id name email');
}

function getCooldownRetrySeconds(latestOtp, now) {
    if (!latestOtp || !latestOtp.lastSentAt) {
        return 0;
    }
    const elapsedMs = now.getTime() - new Date(latestOtp.lastSentAt).getTime();
    if (elapsedMs >= OTP_COOLDOWN_MS) {
        return 0;
    }
    return Math.max(1, Math.ceil((OTP_COOLDOWN_MS - elapsedMs) / 1000));
}

function sendMappedEmailError(res, emailError) {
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

function validatePasswordPair(newPassword, confirmPassword) {
    if (newPassword !== confirmPassword) {
        return 'New password and confirmation do not match.';
    }
    try {
        User.validatePasswordStrength(newPassword);
        return null;
    } catch (policyError) {
        return policyError.message;
    }
}

const PROFILE_NAME_MIN_LENGTH = 2;
const PROFILE_NAME_MAX_LENGTH = 80;

function validateAndSanitizeProfileName(rawName) {
    if (typeof rawName !== 'string') {
        return {
            valid: false,
            error: 'Name is required and must be a valid text value.',
        };
    }

    const sanitized = Array.from(rawName)
        .filter((ch) => {
            const code = ch.charCodeAt(0);
            return code >= 32 && code !== 127;
        })
        .join('')
        .trim();
    if (!sanitized) {
        return {
            valid: false,
            error: 'Name cannot be empty or whitespace only.',
        };
    }

    if (sanitized.length < PROFILE_NAME_MIN_LENGTH) {
        return {
            valid: false,
            error: `Name must be at least ${PROFILE_NAME_MIN_LENGTH} characters long.`,
        };
    }

    if (sanitized.length > PROFILE_NAME_MAX_LENGTH) {
        return {
            valid: false,
            error: `Name cannot exceed ${PROFILE_NAME_MAX_LENGTH} characters.`,
        };
    }

    return { valid: true, name: sanitized };
}

const createToken = (userOrId) => {
    const _id = userOrId && userOrId._id ? userOrId._id : userOrId;
    const tv = userOrId && typeof userOrId.tokenVersion === 'number' ? userOrId.tokenVersion : 0;
    return jwt.sign({ _id, tv }, process.env.SECRET, { expiresIn: '3d' });
};

// login user
const loginUser = async (req, res) => {
    const { email, password } = req.body;

    try {
        const user = await User.login(email, password);
        const token = createToken(user);
        res.status(200).json({ email: user.email, name: user.name || '', token });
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
        const token = createToken(user);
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

        const retryAfterSeconds = getCooldownRetrySeconds(latestOtp, now);
        if (retryAfterSeconds > 0) {
            return res.status(429).json({
                error: `Please wait ${retryAfterSeconds}s before requesting a new verification code.`,
                retryAfterSeconds,
            });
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
            return sendMappedEmailError(res, emailError);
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

    const passwordError = validatePasswordPair(newPassword, confirmPassword);
    if (passwordError) {
        return res.status(400).json({ error: passwordError });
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

// POST /api/user/forgot-password/request-otp
const requestForgotPasswordOtp = async (req, res, { sendEmail = sendPasswordResetOtpEmail } = {}) => {
    const rawEmail = req.body && req.body.email;
    if (typeof rawEmail !== 'string' || !rawEmail.trim() || !Validator.isEmail(rawEmail.trim())) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
    }

    const genericSuccessPayload = {
        message: 'If an account is registered with that email address, a 6-digit verification code has been sent.',
        expiresInSeconds: Math.floor(OTP_EXPIRY_MS / 1000),
        cooldownSeconds: Math.floor(OTP_COOLDOWN_MS / 1000),
    };

    try {
        const user = await findUserByEmail(rawEmail);
        if (!user || !user.email) {
            return res.status(200).json(genericSuccessPayload);
        }

        const now = new Date();
        const latestOtp = await PasswordResetOtp.findOne({ user_id: user._id }).sort({
            createdAt: -1,
        });

        const retryAfterSeconds = getCooldownRetrySeconds(latestOtp, now);
        if (retryAfterSeconds > 0) {
            return res.status(429).json({
                error: `Please wait ${retryAfterSeconds}s before requesting a new verification code.`,
                retryAfterSeconds,
            });
        }

        const otp = generateNumericOtp();
        const otpSalt = generateOtpSalt();
        const otpHash = hashOtp(user._id, otp, otpSalt);
        const expiresAt = new Date(now.getTime() + OTP_EXPIRY_MS);
        const cleanupAt = new Date(now.getTime() + OTP_EXPIRY_MS + RESET_TOKEN_EXPIRY_MS);

        try {
            await sendEmail({
                to: user.email,
                name: user.name,
                otp,
            });
        } catch (emailError) {
            return sendMappedEmailError(res, emailError);
        }

        await PasswordResetOtp.updateMany(
            { user_id: user._id, invalidatedAt: null },
            { $set: { invalidatedAt: now } }
        );

        await PasswordResetOtp.create({
            user_id: user._id,
            otpSalt,
            otpHash,
            expiresAt,
            attempts: 0,
            lastSentAt: now,
            cleanupAt,
        });

        return res.status(200).json(genericSuccessPayload);
    } catch (error) {
        return res.status(500).json({ error: 'Unable to process password reset request right now.' });
    }
};

// POST /api/user/forgot-password/verify-otp
const verifyForgotPasswordOtp = async (req, res) => {
    const { email, otp } = req.body || {};

    if (typeof email !== 'string' || !email.trim() || !Validator.isEmail(email.trim())) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
    }

    if (typeof otp !== 'string' || !/^\d{6}$/.test(otp.trim())) {
        return res.status(400).json({ error: 'Verification code must be a 6-digit number.' });
    }

    const normalizedOtp = otp.trim();
    const genericInvalidMessage = 'Verification code is invalid or has expired.';

    try {
        const user = await findUserByEmail(email);
        if (!user) {
            return res.status(400).json({ error: genericInvalidMessage });
        }

        const now = new Date();
        const activeOtp = await PasswordResetOtp.findOne({
            user_id: user._id,
            consumedAt: null,
            invalidatedAt: null,
        }).sort({ createdAt: -1 });

        if (!activeOtp) {
            return res.status(400).json({ error: genericInvalidMessage });
        }

        if (new Date(activeOtp.expiresAt).getTime() <= now.getTime()) {
            await PasswordResetOtp.updateOne(
                { _id: activeOtp._id, invalidatedAt: null },
                { $set: { invalidatedAt: now } }
            );
            return res.status(400).json({
                error: 'Verification code has expired. Please request a new code.',
            });
        }

        if (activeOtp.attempts >= OTP_MAX_ATTEMPTS) {
            await PasswordResetOtp.updateOne(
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
            const incremented = await PasswordResetOtp.findOneAndUpdate(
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
                await PasswordResetOtp.updateOne(
                    { _id: activeOtp._id, invalidatedAt: null },
                    { $set: { invalidatedAt: now } }
                );
                return res.status(400).json({
                    error: 'Maximum verification attempts exceeded. Please request a new code.',
                });
            }

            return res.status(400).json({ error: genericInvalidMessage });
        }

        const rawSecret = generateResetSecret();
        const resetTokenSalt = generateResetSalt();
        const resetTokenHash = hashResetToken(
            activeOtp._id,
            user._id,
            rawSecret,
            resetTokenSalt
        );
        const resetTokenExpiresAt = new Date(now.getTime() + RESET_TOKEN_EXPIRY_MS);
        const cleanupAt = new Date(now.getTime() + RESET_TOKEN_EXPIRY_MS + 60000);

        const claimedOtp = await PasswordResetOtp.findOneAndUpdate(
            {
                _id: activeOtp._id,
                user_id: user._id,
                consumedAt: null,
                invalidatedAt: null,
                expiresAt: { $gt: now },
                attempts: { $lt: OTP_MAX_ATTEMPTS },
            },
            {
                $set: {
                    consumedAt: now,
                    resetTokenSalt,
                    resetTokenHash,
                    resetTokenExpiresAt,
                    cleanupAt,
                },
            },
            { new: true }
        );

        if (!claimedOtp) {
            return res.status(400).json({ error: genericInvalidMessage });
        }

        const resetToken = formatResetToken(claimedOtp._id, rawSecret);

        return res.status(200).json({
            message: 'Verification code confirmed. Set your new password below.',
            resetToken,
            expiresInSeconds: Math.floor(RESET_TOKEN_EXPIRY_MS / 1000),
        });
    } catch (error) {
        return res.status(500).json({ error: 'Unable to verify code right now.' });
    }
};

// POST /api/user/forgot-password/reset-password
const resetPasswordWithToken = async (req, res) => {
    const { resetToken, newPassword, confirmPassword } = req.body || {};

    if (
        typeof resetToken !== 'string' ||
        typeof newPassword !== 'string' ||
        typeof confirmPassword !== 'string' ||
        !resetToken.trim() ||
        !newPassword ||
        !confirmPassword
    ) {
        return res.status(400).json({
            error: 'Reset token, new password, and confirmation are required.',
        });
    }

    const passwordError = validatePasswordPair(newPassword, confirmPassword);
    if (passwordError) {
        return res.status(400).json({ error: passwordError });
    }

    const parsedToken = parseResetToken(resetToken);
    if (!parsedToken) {
        return res.status(400).json({
            error: 'Password reset session is invalid or has expired. Please start again.',
        });
    }

    try {
        const now = new Date();
        const resetRecord = await PasswordResetOtp.findById(parsedToken.recordId);

        if (
            !resetRecord ||
            !resetRecord.consumedAt ||
            !resetRecord.resetTokenHash ||
            resetRecord.invalidatedAt
        ) {
            return res.status(400).json({
                error: 'Password reset session is invalid or has expired. Please start again.',
            });
        }

        if (resetRecord.resetTokenConsumedAt) {
            return res.status(400).json({
                error: 'Password reset session has already been used. Please start again.',
            });
        }

        if (
            !resetRecord.resetTokenExpiresAt ||
            new Date(resetRecord.resetTokenExpiresAt).getTime() <= now.getTime()
        ) {
            await PasswordResetOtp.updateOne(
                { _id: resetRecord._id, invalidatedAt: null },
                { $set: { invalidatedAt: now } }
            );
            return res.status(400).json({
                error: 'Password reset session has expired. Please request a new code.',
            });
        }

        const isTokenMatch = verifyResetTokenHash(
            resetRecord._id,
            resetRecord.user_id,
            parsedToken.rawSecret,
            resetRecord.resetTokenSalt,
            resetRecord.resetTokenHash
        );

        if (!isTokenMatch) {
            return res.status(400).json({
                error: 'Password reset session is invalid or has expired. Please start again.',
            });
        }

        // Atomically consume the single-use reset token before hashing/updating so concurrent requests cannot reuse it.
        const claimedReset = await PasswordResetOtp.findOneAndUpdate(
            {
                _id: resetRecord._id,
                user_id: resetRecord.user_id,
                resetTokenHash: resetRecord.resetTokenHash,
                resetTokenConsumedAt: null,
                invalidatedAt: null,
                resetTokenExpiresAt: { $gt: now },
            },
            { $set: { resetTokenConsumedAt: now, invalidatedAt: now } },
            { new: true }
        );

        if (!claimedReset) {
            return res.status(400).json({
                error: 'Password reset session is invalid, expired, or has already been used.',
            });
        }

        const hashedPassword = await User.hashPassword(newPassword);
        await User.updateOne(
            { _id: resetRecord.user_id },
            { $set: { password: hashedPassword }, $inc: { tokenVersion: 1 } }
        );

        await PasswordResetOtp.updateMany(
            { user_id: resetRecord.user_id, invalidatedAt: null },
            { $set: { invalidatedAt: now } }
        );

        await PasswordChangeOtp.updateMany(
            { user_id: resetRecord.user_id, consumedAt: null, invalidatedAt: null },
            { $set: { invalidatedAt: now } }
        );

        return res.status(200).json({
            message: 'Password reset successfully. You can now log in with your new password.',
        });
    } catch (error) {
        return res.status(500).json({ error: 'Unable to reset password right now.' });
    }
};

// GET /api/user/profile
const getUserProfile = async (req, res) => {
    if (!req.user || !req.user._id) {
        return res.status(401).json({ error: 'Authentication token required' });
    }

    try {
        const user = await User.findById(req.user._id).select('_id name email');
        if (!user) {
            return res.status(401).json({ error: 'request is not authorized' });
        }

        return res.status(200).json({
            name: typeof user.name === 'string' ? user.name : '',
            email: user.email,
        });
    } catch (error) {
        return res.status(500).json({ error: 'Unable to load profile information right now.' });
    }
};

// PATCH /api/user/update-profile
const updateUserProfile = async (req, res) => {
    if (!req.user || !req.user._id) {
        return res.status(401).json({ error: 'Authentication token required' });
    }

    const validation = validateAndSanitizeProfileName(req.body ? req.body.name : undefined);
    if (!validation.valid) {
        return res.status(400).json({ error: validation.error });
    }

    try {
        // Strictly restrict updates to the authenticated user's own name field only.
        const updatedUser = await User.findOneAndUpdate(
            { _id: req.user._id },
            { $set: { name: validation.name } },
            { new: true }
        ).select('_id name email');

        if (!updatedUser) {
            return res.status(401).json({ error: 'request is not authorized' });
        }

        return res.status(200).json({
            message: 'Profile name updated successfully.',
            name: updatedUser.name,
            email: updatedUser.email,
        });
    } catch (error) {
        return res.status(500).json({ error: 'Unable to update profile right now.' });
    }
};

module.exports = {
    loginUser,
    signupUser,
    getUserProfile,
    updateUserProfile,
    requestPasswordChangeOtp,
    verifyOtpAndChangePassword,
    requestForgotPasswordOtp,
    verifyForgotPasswordOtp,
    resetPasswordWithToken,
};
