/**
 * Unit tests for auth middleware (requireUserId)
 * Uses Node.js built-in test runner (node:test) — no extra dependencies needed.
 *
 * Run: node --test tests/middleware.auth.test.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requireUserId } from '../middleware/auth.js';

function mockReqRes(body = {}, query = {}) {
    const req = { body, query };
    const res = {
        _status: null,
        _json: null,
        status(code) { this._status = code; return this; },
        json(data)  { this._json = data; return this; },
    };
    return { req, res };
}

test('rejects missing userId', (t, done) => {
    const { req, res } = mockReqRes();
    requireUserId(req, res, () => { assert.fail('next should not be called'); });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /required/i);
    done();
});

test('rejects non-string userId', (t, done) => {
    const { req, res } = mockReqRes({ userId: 123 });
    requireUserId(req, res, () => { assert.fail('next should not be called'); });
    assert.equal(res._status, 400);
    done();
});

test('rejects invalid UUID format', (t, done) => {
    const { req, res } = mockReqRes({ userId: 'not-a-uuid' });
    requireUserId(req, res, () => { assert.fail('next should not be called'); });
    assert.equal(res._status, 400);
    assert.match(res._json.error, /uuid/i);
    done();
});

test('accepts valid UUID from body', (t, done) => {
    const id = '550e8400-e29b-41d4-a716-446655440000';
    const { req, res } = mockReqRes({ userId: id });
    let nextCalled = false;
    requireUserId(req, res, () => { nextCalled = true; });
    assert.ok(nextCalled, 'next() should be called for valid UUID');
    assert.equal(req.userId, id);
    done();
});

test('accepts valid UUID from query string', (t, done) => {
    const id = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const { req, res } = mockReqRes({}, { userId: id });
    let nextCalled = false;
    requireUserId(req, res, () => { nextCalled = true; });
    assert.ok(nextCalled, 'next() should be called for valid UUID in query');
    assert.equal(req.userId, id);
    done();
});

test('rejects UUID with uppercase (case-insensitive match)', (t, done) => {
    // UUID regex uses /i flag — both cases should work
    const id = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
    const { req, res } = mockReqRes({ userId: id });
    let nextCalled = false;
    requireUserId(req, res, () => { nextCalled = true; });
    assert.ok(nextCalled, 'UUID regex should be case-insensitive');
    done();
});
