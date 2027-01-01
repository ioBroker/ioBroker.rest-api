// Unit tests for the login of the API itself, as it works as a web extension: without the OAuth2 handler in front of it.
// The adapter is mocked, no JS-Controller is required. The tests run against the build output, so call
// "npm run build" before.
const { expect } = require('chai');
const express = require('express');
const { getPasswordMark } = require('@iobroker/webserver');
const RestAPI = require('./lib/restApi');

const HASH = 'hash of the password';

const user = (name, common) => ({
    _id: `system.user.${name}`,
    type: 'user',
    common: { name, enabled: true, password: HASH, ...common },
    native: {},
});

const USERS = {
    'system.user.normal': user('normal'),
    'system.user.disabled': user('disabled', { enabled: false }),
    'system.user.second': user('second', { externalAuthentication: { totp: { secret: 'JBSWY3DPEHPK3PXP' } } }),
};

const SESSIONS = {
    'a:valid': { user: 'normal', passwordMark: getPasswordMark(HASH) },
    'a:second': { user: 'second', passwordMark: getPasswordMark(HASH) },
    'a:old-version': { user: 'normal' },
    'a:disabled': { user: 'disabled', passwordMark: getPasswordMark(HASH) },
    'a:deleted': { user: 'deleted', passwordMark: getPasswordMark(HASH) },
    'a:old-password': { user: 'normal', passwordMark: getPasswordMark('hash of the old password') },
};

function createAdapter() {
    const adapter = {
        config: { auth: true, noUI: true, checkInterval: 0 },
        namespace: 'rest-api.0',
        broken: false,
        log: { debug: () => {}, info: () => {}, silly: () => {}, warn: () => {}, error: () => {} },
        calculatePermissionsAsync: async () => ({}),
        getForeignObjectAsync: async id => {
            if (adapter.broken) {
                throw new Error('Connection is closed');
            }
            return USERS[id] || null;
        },
        getForeignObjectsAsync: async () => USERS,
        // as js-controller: the name is not case-sensitive, and the callback gets the ID of the user
        checkPassword: async (name, password, cb) => {
            const id = name.toLowerCase();
            cb(!!USERS[id]?.common.enabled && password === 'password', id);
        },
        getSession: async (id, cb) => cb(SESSIONS[id] || null),
    };
    return adapter;
}

describe('REST API login', () => {
    let adapter;
    let server;

    beforeEach(async () => {
        adapter = createAdapter();
        const app = express();
        const api = new RestAPI(null, adapter.config, adapter, null, app);
        await api.ready();
        server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
    });

    afterEach(() => new Promise(resolve => server.close(resolve)));

    /** The command complains about the missing ID with 422, as soon as the login was accepted */
    async function request(authorization, query) {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/v1/command/getState${query || ''}`, {
            headers: authorization ? { authorization } : {},
        });
        const { error } = await response.json();
        return { status: response.status, error };
    }

    const basic = (name, password) => `Basic ${Buffer.from(`${name}:${password}`).toString('base64')}`;

    it('accepts the password of a user', async () => {
        expect((await request(basic('normal', 'password'))).status).to.equal(422);
        expect((await request(null, '?user=normal&pass=password')).status).to.equal(422);
    });

    it('refuses a request without a login and a wrong password', async () => {
        expect((await request()).status).to.equal(401);
        expect((await request(basic('normal', 'wrong'))).status).to.equal(401);
        expect((await request(null, '?user=normal&pass=wrong')).status).to.equal(401);
    });

    it('refuses the password alone, if the user has two-factor authentication', async () => {
        for (const name of ['second', 'Second', 'system.user.second']) {
            const { status, error } = await request(basic(name, 'password'));
            expect(status).to.equal(401);
            expect(error).to.contain('Two-factor');
        }
        expect((await request(null, '?user=second&pass=password')).status).to.equal(401);
    });

    it('does not tell with a wrong password that the user has two-factor authentication', async () => {
        const { status, error } = await request(basic('second', 'wrong'));
        expect(status).to.equal(401);
        expect(error).not.to.contain('Two-factor');
    });

    it('accepts access tokens', async () => {
        for (const token of ['valid', 'second', 'old-version']) {
            expect((await request(`Bearer ${token}`)).status, token).to.equal(422);
        }
    });

    it('refuses access tokens that are unknown or not valid any more', async () => {
        for (const token of ['unknown', 'disabled', 'deleted', 'old-password']) {
            expect((await request(`Bearer ${token}`)).status, token).to.equal(401);
        }
    });

    it('refuses an access token, if the user cannot be read', async () => {
        adapter.broken = true;
        expect((await request('Bearer valid')).status).to.equal(500);
    });
});
