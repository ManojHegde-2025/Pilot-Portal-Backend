const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');

process.env.SECRET = process.env.SECRET || 'test-jwt-secret-key-for-forgot-pw';
process.env.OTP_HASH_SECRET = process.env.OTP_HASH_SECRET || 'test-otp-hmac-secret';

const User = require('../models/userModel');
const PasswordResetOtp = require('../models/passwordResetOtpModel');
const PasswordChangeOtp = require('../models/passwordChangeOtpModel');
const reqAuth = require('../middleware/reqAuth');
const userRoutes = require('../routes/user');
const {
  loginUser,
  requestForgotPasswordOtp,
  verifyForgotPasswordOtp,
  resetPasswordWithToken,
} = require('../controllers/userController');
const { buildPasswordResetOtpEmail } = require('../utils/emailService');

function makeObjectId(num) {
  return String(num).padStart(24, '0');
}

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
      if ('$regex' in cond && cond.$regex instanceof RegExp) {
        if (typeof val !== 'string' || !cond.$regex.test(val)) return false;
      }
    } else if (cond === null) {
      if (val !== null && val !== undefined) return false;
    } else {
      if (String(val) !== String(cond)) return false;
    }
  }
  return true;
}

function applyUpdate(doc, update) {
  if (update.$set) {
    Object.assign(doc, update.$set);
  }
  if (update.$inc) {
    for (const [field, amount] of Object.entries(update.$inc)) {
      doc[field] = (typeof doc[field] === 'number' ? doc[field] : 0) + amount;
    }
  }
}

function setupInMemoryStores(initialUsers = []) {
  const users = initialUsers.map((u) => ({ tokenVersion: 0, ...u }));
  const resetOtps = [];
  const changeOtps = [];
  let seq = 1;

  const origUserFindOne = User.findOne;
  const origUserUpdateOne = User.updateOne;
  const origResetFindById = PasswordResetOtp.findById;
  const origResetFindOne = PasswordResetOtp.findOne;
  const origResetUpdateMany = PasswordResetOtp.updateMany;
  const origResetUpdateOne = PasswordResetOtp.updateOne;
  const origResetFindOneAndUpdate = PasswordResetOtp.findOneAndUpdate;
  const origResetCreate = PasswordResetOtp.create;
  const origChangeUpdateMany = PasswordChangeOtp.updateMany;

  User.findOne = (query) => {
    const found = users.find((u) => matchesCriteria(u, query)) || null;
    return {
      select: async () => (found ? { ...found } : null),
      then: (resolve, reject) => Promise.resolve(found ? { ...found } : null).then(resolve, reject),
    };
  };

  User.updateOne = async (query, update) => {
    const target = users.find((u) => matchesCriteria(u, query));
    if (target) {
      applyUpdate(target, update);
      return { modifiedCount: 1 };
    }
    return { modifiedCount: 0 };
  };

  PasswordResetOtp.findById = async (id) => {
    const found = resetOtps.find((o) => String(o._id) === String(id)) || null;
    return found ? { ...found } : null;
  };

  PasswordResetOtp.findOne = (query) => {
    const matched = resetOtps.filter((o) => matchesCriteria(o, query));
    return {
      sort: async () => {
        const sorted = [...matched].sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
        return sorted[0] ? { ...sorted[0] } : null;
      },
    };
  };

  PasswordResetOtp.updateMany = async (query, update) => {
    let count = 0;
    for (const doc of resetOtps) {
      if (matchesCriteria(doc, query)) {
        applyUpdate(doc, update);
        count += 1;
      }
    }
    return { modifiedCount: count };
  };

  PasswordResetOtp.updateOne = async (query, update) => {
    const doc = resetOtps.find((o) => matchesCriteria(o, query));
    if (doc) {
      applyUpdate(doc, update);
      return { modifiedCount: 1 };
    }
    return { modifiedCount: 0 };
  };

  PasswordResetOtp.findOneAndUpdate = async (query, update) => {
    const doc = resetOtps.find((o) => matchesCriteria(o, query));
    if (!doc) return null;
    applyUpdate(doc, update);
    return { ...doc };
  };

  PasswordResetOtp.create = async (payload) => {
    const doc = {
      _id: makeObjectId(seq++),
      createdAt: new Date(),
      consumedAt: null,
      invalidatedAt: null,
      resetTokenSalt: null,
      resetTokenHash: null,
      resetTokenExpiresAt: null,
      resetTokenConsumedAt: null,
      ...payload,
    };
    resetOtps.push(doc);
    return { ...doc };
  };

  PasswordChangeOtp.updateMany = async (query, update) => {
    let count = 0;
    for (const doc of changeOtps) {
      if (matchesCriteria(doc, query)) {
        applyUpdate(doc, update);
        count += 1;
      }
    }
    return { modifiedCount: count };
  };

  return {
    users,
    resetOtps,
    restore() {
      User.findOne = origUserFindOne;
      User.updateOne = origUserUpdateOne;
      PasswordResetOtp.findById = origResetFindById;
      PasswordResetOtp.findOne = origResetFindOne;
      PasswordResetOtp.updateMany = origResetUpdateMany;
      PasswordResetOtp.updateOne = origResetUpdateOne;
      PasswordResetOtp.findOneAndUpdate = origResetFindOneAndUpdate;
      PasswordResetOtp.create = origResetCreate;
      PasswordChangeOtp.updateMany = origChangeUpdateMany;
    },
  };
}

test('buildPasswordResetOtpEmail renders dark Pilot Portal template, OTP, expiry & ignore notice without secrets', () => {
  const emailContent = buildPasswordResetOtpEmail({ name: 'Asha <script>', otp: '482910' });
  assert.match(emailContent.subject, /Password Reset Verification Code/i);
  assert.match(emailContent.html, /#03050A/);
  assert.match(emailContent.html, /482910/);
  assert.match(emailContent.html, /5 minutes/i);
  assert.match(emailContent.html, /Never share this verification code/i);
  assert.match(emailContent.html, /did not request a password reset, you can safely ignore this email/i);
  assert.doesNotMatch(emailContent.html, /<script>/);
  assert.match(emailContent.text, /482910/);
  assert.match(emailContent.text, /safely ignore this email/i);
});

test('requestForgotPasswordOtp handles validation, anti-enumeration, cooldown, email failures & prior OTP invalidation', async () => {
  const userId = makeObjectId(101);
  const store = setupInMemoryStores([
    { _id: userId, name: 'Test Pilot', email: 'pilot@aeroclubnitte.in', password: 'old' },
  ]);

  try {
    // 1. Invalid / empty email returns 400
    const invalidRes = createResMock();
    await requestForgotPasswordOtp({ body: { email: 'not-an-email' } }, invalidRes, {
      sendEmail: async () => {
        throw new Error('should not send');
      },
    });
    assert.equal(invalidRes.statusCode, 400);

    // 2. Unknown email returns generic 200 WITHOUT calling sendEmail or creating OTP
    let sentCount = 0;
    const unknownRes = createResMock();
    await requestForgotPasswordOtp({ body: { email: 'unknown@aeroclubnitte.in' } }, unknownRes, {
      sendEmail: async () => {
        sentCount += 1;
      },
    });
    assert.equal(unknownRes.statusCode, 200);
    assert.equal(sentCount, 0);
    assert.equal(store.resetOtps.length, 0);

    // 3. Known email receives 200 with exact same generic keys & stores hashed OTP (no plaintext OTP saved)
    let capturedOtp = null;
    const validRes = createResMock();
    await requestForgotPasswordOtp({ body: { email: 'PILOT@aeroclubnitte.in' } }, validRes, {
      sendEmail: async ({ to, otp }) => {
        sentCount += 1;
        capturedOtp = otp;
        assert.equal(to, 'pilot@aeroclubnitte.in');
      },
    });
    assert.equal(validRes.statusCode, 200);
    assert.equal(sentCount, 1);
    assert.equal(validRes.body.message, unknownRes.body.message);
    assert.equal(validRes.body.expiresInSeconds, unknownRes.body.expiresInSeconds);
    assert.equal(validRes.body.cooldownSeconds, unknownRes.body.cooldownSeconds);
    assert.equal(JSON.stringify(validRes.body).includes(capturedOtp), false);
    assert.equal(store.resetOtps.length, 1);
    assert.notEqual(store.resetOtps[0].otpHash, capturedOtp);

    // 4. Request within 60s enforces cooldown (429)
    const cooldownRes = createResMock();
    await requestForgotPasswordOtp({ body: { email: 'pilot@aeroclubnitte.in' } }, cooldownRes, {
      sendEmail: async () => {},
    });
    assert.equal(cooldownRes.statusCode, 429);
    assert.ok(cooldownRes.body.retryAfterSeconds >= 1);

    // 5. After cooldown expires, failed email delivery returns 502 and leaves first OTP active
    store.resetOtps[0].lastSentAt = new Date(Date.now() - 65000);
    const failedEmailRes = createResMock();
    await requestForgotPasswordOtp({ body: { email: 'pilot@aeroclubnitte.in' } }, failedEmailRes, {
      sendEmail: async () => {
        throw new Error('Resend unavailable');
      },
    });
    assert.equal(failedEmailRes.statusCode, 502);
    assert.equal(store.resetOtps.length, 1);
    assert.equal(store.resetOtps[0].invalidatedAt, null);

    // 6. Successful reissue invalidates previous OTP
    let secondOtp = null;
    const reissueRes = createResMock();
    await requestForgotPasswordOtp({ body: { email: 'pilot@aeroclubnitte.in' } }, reissueRes, {
      sendEmail: async ({ otp }) => {
        secondOtp = otp;
      },
    });
    assert.equal(reissueRes.statusCode, 200);
    assert.equal(store.resetOtps.length, 2);
    assert.ok(store.resetOtps[0].invalidatedAt instanceof Date);
    assert.equal(store.resetOtps[1].invalidatedAt, null);
    assert.match(secondOtp, /^\d{6}$/);
  } finally {
    store.restore();
  }
});

test('verifyForgotPasswordOtp enforces unknown-email anti-enumeration, wrong OTP, 5 attempts limit, expiry & concurrent replay protection', async () => {
  const userId = makeObjectId(102);
  const store = setupInMemoryStores([
    { _id: userId, name: 'Pilot Two', email: 'pilot2@aeroclubnitte.in', password: 'old' },
  ]);

  try {
    let issuedOtp = null;
    await requestForgotPasswordOtp({ body: { email: 'pilot2@aeroclubnitte.in' } }, createResMock(), {
      sendEmail: async ({ otp }) => {
        issuedOtp = otp;
      },
    });

    // Unknown email & wrong OTP share same generic 400 error
    const unknownVerify = createResMock();
    await verifyForgotPasswordOtp(
      { body: { email: 'missing@aeroclubnitte.in', otp: '123456' } },
      unknownVerify
    );
    assert.equal(unknownVerify.statusCode, 400);

    const wrongOtp = issuedOtp === '000000' ? '111111' : '000000';
    for (let i = 1; i <= 4; i += 1) {
      const wrongRes = createResMock();
      await verifyForgotPasswordOtp(
        { body: { email: 'pilot2@aeroclubnitte.in', otp: wrongOtp } },
        wrongRes
      );
      assert.equal(wrongRes.statusCode, 400);
      assert.equal(wrongRes.body.error, unknownVerify.body.error);
      assert.equal(store.resetOtps[0].attempts, i);
    }

    // 5th failed attempt exhausts OTP
    const fifthRes = createResMock();
    await verifyForgotPasswordOtp(
      { body: { email: 'pilot2@aeroclubnitte.in', otp: wrongOtp } },
      fifthRes
    );
    assert.equal(fifthRes.statusCode, 400);
    assert.match(fifthRes.body.error, /Maximum verification attempts exceeded/i);
    assert.ok(store.resetOtps[0].invalidatedAt instanceof Date);

    // Even correct OTP is now rejected
    const afterExhaustion = createResMock();
    await verifyForgotPasswordOtp(
      { body: { email: 'pilot2@aeroclubnitte.in', otp: issuedOtp } },
      afterExhaustion
    );
    assert.equal(afterExhaustion.statusCode, 400);

    // Issue a fresh OTP, force expiry, ensure explicit expiry rejection
    store.resetOtps[0].lastSentAt = new Date(Date.now() - 65000);
    let expiringOtp = null;
    await requestForgotPasswordOtp({ body: { email: 'pilot2@aeroclubnitte.in' } }, createResMock(), {
      sendEmail: async ({ otp }) => {
        expiringOtp = otp;
      },
    });
    store.resetOtps[1].expiresAt = new Date(Date.now() - 1000);

    const expiredRes = createResMock();
    await verifyForgotPasswordOtp(
      { body: { email: 'pilot2@aeroclubnitte.in', otp: expiringOtp } },
      expiredRes
    );
    assert.equal(expiredRes.statusCode, 400);
    assert.match(expiredRes.body.error, /expired/i);

    // Issue a fresh valid OTP and test concurrent verify calls -> only ONE succeeds
    store.resetOtps[1].lastSentAt = new Date(Date.now() - 65000);
    let freshOtp = null;
    await requestForgotPasswordOtp({ body: { email: 'pilot2@aeroclubnitte.in' } }, createResMock(), {
      sendEmail: async ({ otp }) => {
        freshOtp = otp;
      },
    });

    const race1 = createResMock();
    const race2 = createResMock();
    await Promise.all([
      verifyForgotPasswordOtp({ body: { email: 'pilot2@aeroclubnitte.in', otp: freshOtp } }, race1),
      verifyForgotPasswordOtp({ body: { email: 'pilot2@aeroclubnitte.in', otp: freshOtp } }, race2),
    ]);

    const statuses = [race1.statusCode, race2.statusCode].sort();
    assert.deepEqual(statuses, [200, 400]);

    // Subsequent OTP reuse must fail
    const reuseRes = createResMock();
    await verifyForgotPasswordOtp({ body: { email: 'pilot2@aeroclubnitte.in', otp: freshOtp } }, reuseRes);
    assert.equal(reuseRes.statusCode, 400);
  } finally {
    store.restore();
  }
});

test('resetPasswordWithToken enforces policy, confirmation, expiry, atomic single-use, bcrypt login & JWT session invalidation', async () => {
  const userId = makeObjectId(103);
  const oldPassword = 'OldStrongPassword#1';
  const newPassword = 'NewStrongPassword#2';
  const oldHash = await bcrypt.hash(oldPassword, 8);

  const store = setupInMemoryStores([
    {
      _id: userId,
      name: 'Pilot Three',
      email: 'pilot3@aeroclubnitte.in',
      password: oldHash,
      tokenVersion: 0,
    },
  ]);

  try {
    // Capture an active JWT before reset
    const loginResBefore = createResMock();
    await loginUser({ body: { email: 'pilot3@aeroclubnitte.in', password: oldPassword } }, loginResBefore);
    assert.equal(loginResBefore.statusCode, 200);
    const oldJwt = loginResBefore.body.token;

    // Request + Verify OTP to obtain single-use resetToken
    let issuedOtp = null;
    await requestForgotPasswordOtp({ body: { email: 'pilot3@aeroclubnitte.in' } }, createResMock(), {
      sendEmail: async ({ otp }) => {
        issuedOtp = otp;
      },
    });

    const verifyRes = createResMock();
    await verifyForgotPasswordOtp(
      { body: { email: 'pilot3@aeroclubnitte.in', otp: issuedOtp } },
      verifyRes
    );
    assert.equal(verifyRes.statusCode, 200);
    const resetToken = verifyRes.body.resetToken;
    assert.ok(resetToken && resetToken.includes('.'));
    // Reset token must NOT be the user's JWT
    assert.throws(() => jwt.verify(resetToken, process.env.SECRET));

    // Weak password rejected
    const weakRes = createResMock();
    await resetPasswordWithToken(
      { body: { resetToken, newPassword: 'weak', confirmPassword: 'weak' } },
      weakRes
    );
    assert.equal(weakRes.statusCode, 400);
    assert.match(weakRes.body.error, /STRONG Password/i);

    // Mismatched confirmation rejected
    const mismatchRes = createResMock();
    await resetPasswordWithToken(
      { body: { resetToken, newPassword, confirmPassword: 'DifferentPassword#2' } },
      mismatchRes
    );
    assert.equal(mismatchRes.statusCode, 400);
    assert.match(mismatchRes.body.error, /do not match/i);

    // Expired reset token rejected explicitly
    const origExpiry = store.resetOtps[0].resetTokenExpiresAt;
    store.resetOtps[0].resetTokenExpiresAt = new Date(Date.now() - 1000);
    const expiredTokenRes = createResMock();
    await resetPasswordWithToken(
      { body: { resetToken, newPassword, confirmPassword: newPassword } },
      expiredTokenRes
    );
    assert.equal(expiredTokenRes.statusCode, 400);
    assert.match(expiredTokenRes.body.error, /expired/i);

    // Restore valid expiry and test concurrent reset attempts -> only ONE succeeds
    store.resetOtps[0].resetTokenExpiresAt = origExpiry;
    store.resetOtps[0].invalidatedAt = null;
    const resetRace1 = createResMock();
    const resetRace2 = createResMock();
    await Promise.all([
      resetPasswordWithToken(
        { body: { resetToken, newPassword, confirmPassword: newPassword } },
        resetRace1
      ),
      resetPasswordWithToken(
        { body: { resetToken, newPassword, confirmPassword: newPassword } },
        resetRace2
      ),
    ]);
    assert.deepEqual([resetRace1.statusCode, resetRace2.statusCode].sort(), [200, 400]);

    // Subsequent reset token reuse fails
    const reuseTokenRes = createResMock();
    await resetPasswordWithToken(
      { body: { resetToken, newPassword, confirmPassword: newPassword } },
      reuseTokenRes
    );
    assert.equal(reuseTokenRes.statusCode, 400);

    // Old password no longer logs in; new password succeeds
    const oldLoginRes = createResMock();
    await loginUser({ body: { email: 'pilot3@aeroclubnitte.in', password: oldPassword } }, oldLoginRes);
    assert.equal(oldLoginRes.statusCode, 400);

    const newLoginRes = createResMock();
    await loginUser({ body: { email: 'pilot3@aeroclubnitte.in', password: newPassword } }, newLoginRes);
    assert.equal(newLoginRes.statusCode, 200);
    assert.ok(newLoginRes.body.token);

    // Prior JWT from before password reset is invalidated by reqAuth (tokenVersion incremented)
    const oldSessionRes = createResMock();
    let oldNextCalled = false;
    await reqAuth(
      { headers: { authorization: `Bearer ${oldJwt}` } },
      oldSessionRes,
      () => {
        oldNextCalled = true;
      }
    );
    assert.equal(oldNextCalled, false);
    assert.equal(oldSessionRes.statusCode, 401);

    // New JWT issued after reset passes reqAuth
    const newSessionRes = createResMock();
    let newNextCalled = false;
    await reqAuth(
      { headers: { authorization: `Bearer ${newLoginRes.body.token}` } },
      newSessionRes,
      () => {
        newNextCalled = true;
      }
    );
    assert.equal(newNextCalled, true);
  } finally {
    store.restore();
  }
});

test('Express router enforces unauthenticated rate limiting on forgot-password endpoints', async () => {
  const store = setupInMemoryStores([]);
  const app = express();
  app.use(express.json());
  app.use('/api/user', userRoutes);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/user`;

  try {
    // 5 allowed per IP + email within window, 6th returns 429
    const email = `ratelimit-${Date.now()}@aeroclubnitte.in`;
    for (let i = 0; i < 5; i += 1) {
      const resp = await fetch(`${baseUrl}/forgot-password/request-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      assert.equal(resp.status, 200);
    }

    const throttled = await fetch(`${baseUrl}/forgot-password/request-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    assert.equal(throttled.status, 429);
  } finally {
    store.restore();
    await new Promise((resolve) => server.close(resolve));
  }
});
