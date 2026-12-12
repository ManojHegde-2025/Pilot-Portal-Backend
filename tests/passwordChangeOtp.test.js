const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');

process.env.SECRET = process.env.SECRET || 'test-jwt-secret-key-for-otp-tests';
process.env.OTP_SECRET = process.env.OTP_SECRET || 'test-otp-hmac-secret';

const User = require('../models/userModel');
const PasswordChangeOtp = require('../models/passwordChangeOtpModel');
const userRoutes = require('../routes/user');
const {
    requestPasswordChangeOtp,
    verifyOtpAndChangePassword,
} = require('../controllers/userController');
const { buildPasswordChangeOtpEmail } = require('../utils/emailService');
const { generateNumericOtp } = require('../utils/otpUtils');

function createResMock() {
    return {
        statusCode: 200,
        headers: {},
        body: null,
        setHeader(key, value) {
            this.headers[key] = value;
        },
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        },
    };
}

function matchesCriteria(doc, query) {
    for (const [key, cond] of Object.entries(query)) {
        const val = doc[key];
        if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
            if ('$gt' in cond) {
                if (!(val instanceof Date) && typeof val !== 'number') return false;
                if (new Date(val).getTime() <= new Date(cond.$gt).getTime()) return false;
            }
            if ('$lt' in cond) {
                if (typeof val !== 'number' || val >= cond.$lt) return false;
            }
        } else if (cond === null) {
            if (val !== null && val !== undefined) return false;
        } else {
            if (String(val) !== String(cond)) return false;
        }
    }
    return true;
}

function setupInMemoryStores(initialUsers = []) {
    const users = initialUsers.map((u) => ({ ...u }));
    const otps = [];
    let seq = 1;

    const origUserFindOne = User.findOne;
    const origUserFindById = User.findById;
    const origUserUpdateOne = User.updateOne;
    const origOtpFindOne = PasswordChangeOtp.findOne;
    const origOtpUpdateMany = PasswordChangeOtp.updateMany;
    const origOtpUpdateOne = PasswordChangeOtp.updateOne;
    const origOtpFindOneAndUpdate = PasswordChangeOtp.findOneAndUpdate;
    const origOtpCreate = PasswordChangeOtp.create;

    User.findOne = (query) => {
        const found = users.find((u) => matchesCriteria(u, query)) || null;
        return {
            select: async () => (found ? { ...found } : null),
            then: (resolve) => resolve(found ? { ...found } : null),
        };
    };

    User.findById = (id) => {
        const found = users.find((u) => String(u._id) === String(id)) || null;
        return {
            select: async () => (found ? { ...found } : null),
        };
    };

    User.updateOne = async (query, update) => {
        const target = users.find((u) => matchesCriteria(u, query));
        if (target && update.$set) {
            Object.assign(target, update.$set);
            return { modifiedCount: 1 };
        }
        return { modifiedCount: 0 };
    };

    PasswordChangeOtp.findOne = (query) => {
        const matched = otps.filter((o) => matchesCriteria(o, query));
        return {
            sort: async (sortObj) => {
                if (sortObj && sortObj.createdAt === -1) {
                    matched.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
                }
                return matched[0] ? { ...matched[0] } : null;
            },
        };
    };

    PasswordChangeOtp.updateMany = async (query, update) => {
        let count = 0;
        for (const doc of otps) {
            if (matchesCriteria(doc, query) && update.$set) {
                Object.assign(doc, update.$set);
                count += 1;
            }
        }
        return { modifiedCount: count };
    };

    PasswordChangeOtp.updateOne = async (query, update) => {
        const doc = otps.find((o) => matchesCriteria(o, query));
        if (doc && update.$set) {
            Object.assign(doc, update.$set);
            return { modifiedCount: 1 };
        }
        return { modifiedCount: 0 };
    };

    // Synchronous atomic check-and-modify simulating MongoDB document write lock
    PasswordChangeOtp.findOneAndUpdate = async (query, update) => {
        const doc = otps.find((o) => matchesCriteria(o, query));
        if (!doc) return null;
        if (update.$set) {
            Object.assign(doc, update.$set);
        }
        if (update.$inc) {
            for (const [k, delta] of Object.entries(update.$inc)) {
                doc[k] = (doc[k] || 0) + delta;
            }
        }
        return { ...doc };
    };

    PasswordChangeOtp.create = async (payload) => {
        const doc = {
            _id: `otp-${seq++}`,
            consumedAt: null,
            invalidatedAt: null,
            createdAt: new Date(Date.now() + seq),
            ...payload,
        };
        otps.push(doc);
        return { ...doc };
    };

    return {
        users,
        otps,
        restore() {
            User.findOne = origUserFindOne;
            User.findById = origUserFindById;
            User.updateOne = origUserUpdateOne;
            PasswordChangeOtp.findOne = origOtpFindOne;
            PasswordChangeOtp.updateMany = origOtpUpdateMany;
            PasswordChangeOtp.updateOne = origOtpUpdateOne;
            PasswordChangeOtp.findOneAndUpdate = origOtpFindOneAndUpdate;
            PasswordChangeOtp.create = origOtpCreate;
        },
    };
}

test('generateNumericOtp creates 6-digit zero-padded numeric strings', () => {
    for (let i = 0; i < 20; i += 1) {
        const otp = generateNumericOtp();
        assert.match(otp, /^\d{6}$/);
    }
});

test('HTML email template renders Pilot Portal dark-blue theme, 6-digit OTP, expiry & warning without secrets', () => {
    const { subject, html, text } = buildPasswordChangeOtpEmail({
        name: 'Test Pilot <script>',
        otp: '482910',
    });
    assert.match(subject, /Verification Code/);
    assert.match(html, /#03050A/);
    assert.match(html, /#3B82F6/);
    assert.match(html, /482910/);
    assert.match(html, /5 minutes/i);
    assert.match(html, /Never share/i);
    assert.doesNotMatch(html, /<script>/); // XSS escaped
    assert.match(text, /482910/);
    assert.match(text, /5 minutes/i);
});

test('OTP request hashes OTP, enforces 60s cooldown, handles email failure, and invalidates prior OTP', async () => {
    const oldHash = await User.hashPassword('OldPass@1234');
    const stores = setupInMemoryStores([
        { _id: 'user-a', name: 'Pilot A', email: 'pilota@example.com', password: oldHash },
    ]);

    try {
        const sentPayloads = [];
        const res1 = createResMock();
        await requestPasswordChangeOtp(
            { user: { _id: 'user-a' } },
            res1,
            {
                sendEmail: async (payload) => {
                    sentPayloads.push(payload);
                },
            }
        );

        assert.equal(res1.statusCode, 200);
        assert.equal(sentPayloads.length, 1);
        const firstOtp = sentPayloads[0].otp;
        assert.match(firstOtp, /^\d{6}$/);
        // Response must never expose OTP or hash
        assert.equal(JSON.stringify(res1.body).includes(firstOtp), false);
        assert.equal(stores.otps.length, 1);
        assert.notEqual(stores.otps[0].otpHash, firstOtp);

        // Cooldown blocks immediate second request
        const resCooldown = createResMock();
        await requestPasswordChangeOtp(
            { user: { _id: 'user-a' } },
            resCooldown,
            { sendEmail: async () => {} }
        );
        assert.equal(resCooldown.statusCode, 429);
        assert.ok(resCooldown.body.retryAfterSeconds >= 1);

        // Advance past cooldown -> email delivery failure must NOT save or invalidate existing OTP
        stores.otps[0].lastSentAt = new Date(Date.now() - 61000);
        const resEmailFail = createResMock();
        await requestPasswordChangeOtp(
            { user: { _id: 'user-a' } },
            resEmailFail,
            {
                sendEmail: async () => {
                    throw new Error('Provider outage');
                },
            }
        );
        assert.equal(resEmailFail.statusCode, 502);
        assert.equal(stores.otps.length, 1);
        assert.equal(stores.otps[0].invalidatedAt, null);

        // Successful reissue invalidates previous OTP
        const res2 = createResMock();
        await requestPasswordChangeOtp(
            { user: { _id: 'user-a' } },
            res2,
            {
                sendEmail: async (payload) => {
                    sentPayloads.push(payload);
                },
            }
        );
        assert.equal(res2.statusCode, 200);
        assert.equal(stores.otps.length, 2);
        assert.ok(stores.otps[0].invalidatedAt instanceof Date);
        assert.equal(stores.otps[1].invalidatedAt, null);
    } finally {
        stores.restore();
    }
});

test('OTP verification enforces expiry, 5-attempt limit, user isolation, atomic single-use, password policy & bcrypt login', async () => {
    const oldPassword = 'OldStrong@123';
    const newPassword = 'NewStrong@456';
    const oldHash = await User.hashPassword(oldPassword);
    const stores = setupInMemoryStores([
        { _id: 'user-a', name: 'Pilot A', email: 'pilota@example.com', password: oldHash },
        { _id: 'user-b', name: 'Pilot B', email: 'pilotb@example.com', password: oldHash },
    ]);

    try {
        let issuedOtp = null;
        await requestPasswordChangeOtp(
            { user: { _id: 'user-a' } },
            createResMock(),
            {
                sendEmail: async ({ otp }) => {
                    issuedOtp = otp;
                },
            }
        );

        // Wrong user cannot use user-a's OTP
        const resOtherUser = createResMock();
        await verifyOtpAndChangePassword(
            {
                user: { _id: 'user-b' },
                body: { otp: issuedOtp, newPassword, confirmPassword: newPassword },
            },
            resOtherUser
        );
        assert.equal(resOtherUser.statusCode, 400);

        // Mismatched passwords rejected
        const resMismatch = createResMock();
        await verifyOtpAndChangePassword(
            {
                user: { _id: 'user-a' },
                body: { otp: issuedOtp, newPassword, confirmPassword: 'Different@999' },
            },
            resMismatch
        );
        assert.equal(resMismatch.statusCode, 400);

        // Weak password rejected
        const resWeak = createResMock();
        await verifyOtpAndChangePassword(
            {
                user: { _id: 'user-a' },
                body: { otp: issuedOtp, newPassword: 'weak', confirmPassword: 'weak' },
            },
            resWeak
        );
        assert.equal(resWeak.statusCode, 400);

        // Expired OTP rejected even before TTL cleanup
        stores.otps[0].expiresAt = new Date(Date.now() - 1000);
        const resExpired = createResMock();
        await verifyOtpAndChangePassword(
            {
                user: { _id: 'user-a' },
                body: { otp: issuedOtp, newPassword, confirmPassword: newPassword },
            },
            resExpired
        );
        assert.equal(resExpired.statusCode, 400);
        assert.match(resExpired.body.error, /expired/i);

        // Issue fresh OTP and test 5 failed attempts exhaustion
        stores.otps[0].lastSentAt = new Date(Date.now() - 65000);
        await requestPasswordChangeOtp(
            { user: { _id: 'user-a' } },
            createResMock(),
            {
                sendEmail: async ({ otp }) => {
                    issuedOtp = otp;
                },
            }
        );

        const wrongOtp = issuedOtp === '000000' ? '999999' : '000000';
        for (let attempt = 1; attempt <= 5; attempt += 1) {
            const resWrong = createResMock();
            await verifyOtpAndChangePassword(
                {
                    user: { _id: 'user-a' },
                    body: { otp: wrongOtp, newPassword, confirmPassword: newPassword },
                },
                resWrong
            );
            assert.equal(resWrong.statusCode, 400);
        }

        // Even the correct OTP must fail once 5 attempts exhausted
        const resExhausted = createResMock();
        await verifyOtpAndChangePassword(
            {
                user: { _id: 'user-a' },
                body: { otp: issuedOtp, newPassword, confirmPassword: newPassword },
            },
            resExhausted
        );
        assert.equal(resExhausted.statusCode, 400);

        // Issue fresh OTP and run two concurrent verification requests -> only ONE succeeds
        stores.otps[stores.otps.length - 1].lastSentAt = new Date(Date.now() - 65000);
        await requestPasswordChangeOtp(
            { user: { _id: 'user-a' } },
            createResMock(),
            {
                sendEmail: async ({ otp }) => {
                    issuedOtp = otp;
                },
            }
        );

        const concurrentRes1 = createResMock();
        const concurrentRes2 = createResMock();
        await Promise.all([
            verifyOtpAndChangePassword(
                {
                    user: { _id: 'user-a' },
                    body: { otp: issuedOtp, newPassword, confirmPassword: newPassword },
                },
                concurrentRes1
            ),
            verifyOtpAndChangePassword(
                {
                    user: { _id: 'user-a' },
                    body: { otp: issuedOtp, newPassword, confirmPassword: newPassword },
                },
                concurrentRes2
            ),
        ]);

        const statuses = [concurrentRes1.statusCode, concurrentRes2.statusCode].sort();
        assert.deepEqual(statuses, [200, 400]);

        // Reusing already-consumed OTP fails
        const resReuse = createResMock();
        await verifyOtpAndChangePassword(
            {
                user: { _id: 'user-a' },
                body: { otp: issuedOtp, newPassword, confirmPassword: newPassword },
            },
            resReuse
        );
        assert.equal(resReuse.statusCode, 400);

        // Verify bcrypt password updated: new password passes login, old password fails
        const loggedInUser = await User.login('pilota@example.com', newPassword);
        assert.equal(loggedInUser._id, 'user-a');
        assert.equal(await bcrypt.compare(newPassword, stores.users[0].password), true);
        await assert.rejects(() => User.login('pilota@example.com', oldPassword));
    } finally {
        stores.restore();
    }
});

test('Express router enforces JWT authentication and rate limiting on OTP endpoints', async () => {
    const stores = setupInMemoryStores([
        { _id: 'user-rl', name: 'Pilot RL', email: 'rl@example.com', password: 'hash' },
    ]);
    userRoutes.otpRequestLimiter.clear();
    userRoutes.otpVerifyLimiter.clear();

    const app = express();
    app.use(express.json());
    app.use('/api/user', userRoutes);

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    try {
        // Unauthenticated requests are rejected with 401
        const unauthReq = await fetch(
            `http://127.0.0.1:${port}/api/user/change-password/request-otp`,
            { method: 'POST' }
        );
        assert.equal(unauthReq.status, 401);

        const unauthVerify = await fetch(
            `http://127.0.0.1:${port}/api/user/change-password/verify-otp`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ otp: '123456', newPassword: 'Abc@1234', confirmPassword: 'Abc@1234' }),
            }
        );
        assert.equal(unauthVerify.status, 401);

        // Rate limiter blocks after 5 request-otp hits within window
        const token = jwt.sign({ _id: 'user-rl' }, process.env.SECRET, { expiresIn: '1h' });
        for (let i = 0; i < 5; i += 1) {
            const resp = await fetch(
                `http://127.0.0.1:${port}/api/user/change-password/request-otp`,
                {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${token}` },
                }
            );
            // Without RESEND_API_KEY, controller safely returns 503 (never 200)
            assert.equal(resp.status, 503);
        }

        const rateLimited = await fetch(
            `http://127.0.0.1:${port}/api/user/change-password/request-otp`,
            {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}` },
            }
        );
        assert.equal(rateLimited.status, 429);
    } finally {
        userRoutes.otpRequestLimiter.clear();
        userRoutes.otpVerifyLimiter.clear();
        await new Promise((resolve) => server.close(resolve));
        stores.restore();
    }
});
