const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');

process.env.SECRET = process.env.SECRET || 'test-jwt-secret-key-for-profile-tests';

const User = require('../models/userModel');
const userRoutes = require('../routes/user');
const { loginUser, getUserProfile, updateUserProfile } = require('../controllers/userController');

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

function setupUserStore(initialUsers = []) {
  const users = initialUsers.map((u) => ({ tokenVersion: 0, ...u }));
  let lastUpdatePayload = null;

  const origFindOne = User.findOne;
  const origFindById = User.findById;
  const origFindOneAndUpdate = User.findOneAndUpdate;

  function sanitizeProjection(doc) {
    if (!doc) return null;
    return {
      _id: doc._id,
      name: doc.name,
      email: doc.email,
      tokenVersion: doc.tokenVersion,
    };
  }

  User.findOne = (query) => {
    const found =
      users.find((u) =>
        Object.entries(query).every(([k, v]) => String(u[k]) === String(v))
      ) || null;
    return {
      select: async () => sanitizeProjection(found),
      then: (resolve, reject) =>
        Promise.resolve(found ? { ...found } : null).then(resolve, reject),
    };
  };

  User.findById = (id) => {
    const found = users.find((u) => String(u._id) === String(id)) || null;
    return {
      select: async () => sanitizeProjection(found),
    };
  };

  User.findOneAndUpdate = (query, update) => {
    lastUpdatePayload = update;
    const target = users.find((u) =>
      Object.entries(query).every(([k, v]) => String(u[k]) === String(v))
    );
    if (target && update && update.$set) {
      Object.assign(target, update.$set);
    }
    return {
      select: async () => sanitizeProjection(target),
    };
  };

  return {
    users,
    getLastUpdatePayload: () => lastUpdatePayload,
    restore() {
      User.findOne = origFindOne;
      User.findById = origFindById;
      User.findOneAndUpdate = origFindOneAndUpdate;
    },
  };
}

test('loginUser returns stored name from user document without deriving from email', async () => {
  const pwHash = await bcrypt.hash('StrongPass#123', 8);
  const store = setupUserStore([
    {
      _id: '000000000000000000000201',
      name: 'Manoj Hegde',
      email: 'pilot99@aeroclubnitte.in',
      password: pwHash,
      tokenVersion: 0,
    },
  ]);

  try {
    const res = createResMock();
    await loginUser(
      { body: { email: 'pilot99@aeroclubnitte.in', password: 'StrongPass#123' } },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.name, 'Manoj Hegde');
    assert.equal(res.body.email, 'pilot99@aeroclubnitte.in');
    assert.ok(res.body.token);
  } finally {
    store.restore();
  }
});

test('getUserProfile and updateUserProfile validate, sanitize, and protect restricted fields', async () => {
  const userA = {
    _id: '000000000000000000000202',
    name: 'Initial Pilot',
    email: 'a@aeroclubnitte.in',
    password: 'hashed-password-secret',
    tokenVersion: 2,
  };
  const userB = {
    _id: '000000000000000000000203',
    name: 'Other Pilot',
    email: 'b@aeroclubnitte.in',
    password: 'hashed-password-other',
    tokenVersion: 0,
  };

  const store = setupUserStore([userA, userB]);

  try {
    // 1. Fetch profile returns stored name and email, never password hash
    const getRes = createResMock();
    await getUserProfile({ user: { _id: userA._id } }, getRes);
    assert.equal(getRes.statusCode, 200);
    assert.deepEqual(getRes.body, {
      name: 'Initial Pilot',
      email: 'a@aeroclubnitte.in',
    });
    assert.equal('password' in getRes.body, false);

    // 2. Reject empty name
    const emptyRes = createResMock();
    await updateUserProfile({ user: { _id: userA._id }, body: { name: '' } }, emptyRes);
    assert.equal(emptyRes.statusCode, 400);
    assert.match(emptyRes.body.error, /empty|whitespace/i);

    // 3. Reject whitespace-only name
    const wsRes = createResMock();
    await updateUserProfile({ user: { _id: userA._id }, body: { name: '    \t  ' } }, wsRes);
    assert.equal(wsRes.statusCode, 400);
    assert.match(wsRes.body.error, /empty|whitespace/i);

    // 4. Reject too-short / too-long names
    const shortRes = createResMock();
    await updateUserProfile({ user: { _id: userA._id }, body: { name: 'A' } }, shortRes);
    assert.equal(shortRes.statusCode, 400);

    const longRes = createResMock();
    await updateUserProfile({ user: { _id: userA._id }, body: { name: 'A'.repeat(81) } }, longRes);
    assert.equal(longRes.statusCode, 400);

    // 5. Successful update trims whitespace, ignores target userId/protected fields, never affects userB
    const validRes = createResMock();
    await updateUserProfile(
      {
        user: { _id: userA._id },
        body: {
          name: '   Manoj Hegde   ',
          _id: userB._id,
          userId: userB._id,
          email: 'hacked@evil.com',
          password: 'hacked',
          role: 'admin',
          permissions: ['*'],
          tokenVersion: 99,
        },
      },
      validRes
    );

    assert.equal(validRes.statusCode, 200);
    assert.equal(validRes.body.name, 'Manoj Hegde');
    assert.equal(validRes.body.email, 'a@aeroclubnitte.in');
    assert.equal('password' in validRes.body, false);
    assert.equal('role' in validRes.body, false);

    // Only $set: { name } was issued
    assert.deepEqual(store.getLastUpdatePayload(), { $set: { name: 'Manoj Hegde' } });
    assert.equal(store.users[0].name, 'Manoj Hegde');
    assert.equal(store.users[0].email, 'a@aeroclubnitte.in');
    assert.equal(store.users[0].password, 'hashed-password-secret');
    assert.equal(store.users[0].tokenVersion, 2);
    assert.equal(store.users[1].name, 'Other Pilot');
  } finally {
    store.restore();
  }
});

test('Express routes require JWT authentication for GET /profile and PATCH /update-profile', async () => {
  const userId = '000000000000000000000204';
  const store = setupUserStore([
    {
      _id: userId,
      name: 'Verified Pilot',
      email: 'verified@aeroclubnitte.in',
      tokenVersion: 0,
    },
  ]);

  const app = express();
  app.use(express.json());
  app.use('/api/user', userRoutes);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/user`;

  try {
    // Unauthenticated GET /profile rejected
    const unauthGet = await fetch(`${baseUrl}/profile`);
    assert.equal(unauthGet.status, 401);

    // Unauthenticated PATCH /update-profile rejected
    const unauthPatch = await fetch(`${baseUrl}/update-profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Should Fail' }),
    });
    assert.equal(unauthPatch.status, 401);

    // Authenticated PATCH succeeds for token owner
    const token = jwt.sign({ _id: userId, tv: 0 }, process.env.SECRET, { expiresIn: '1h' });
    const authPatch = await fetch(`${baseUrl}/update-profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ name: '  Captain Manoj  ' }),
    });
    assert.equal(authPatch.status, 200);
    const patchBody = await authPatch.json();
    assert.equal(patchBody.name, 'Captain Manoj');
    assert.equal(store.users[0].name, 'Captain Manoj');
  } finally {
    store.restore();
    await new Promise((resolve) => server.close(resolve));
  }
});
