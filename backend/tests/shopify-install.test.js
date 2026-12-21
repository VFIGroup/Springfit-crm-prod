import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

// A made-up store whose app sits in another organization, so it connects by install link.
const SHOP = 'demo-linked.myshopify.com';
const SECRET = 'demo_linked_secret_for_tests_only_12345';
const CLIENT_ID = 'demolinkedclientid000001';

let server;
let fake;
let client;
let ShopifyStoreState;

/** A fake Shopify: the approval-code swap, token renewal, and a GraphQL call checking the token. */
function startFakeShopify() {
  const state = { exchanges: [], renewals: 0, clientCredentials: 0, current: null, refresh: null, used: [] };
  let serial = 0;
  const issue = () => {
    serial += 1;
    state.current = `linked-access-${serial}`;
    state.refresh = `linked-refresh-${serial}`;
    return {
      access_token: state.current,
      refresh_token: state.refresh,
      expires_in: 3600,
      refresh_token_expires_in: 7776000,
      scope: 'read_orders,read_all_orders,read_customers',
    };
  };
  const httpServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const send = (status, json) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(json));
      };
      if (req.url === `/${SHOP}/admin/oauth/access_token`) {
        const form = Object.fromEntries(new URLSearchParams(body));
        if (form.client_secret !== SECRET) return send(400, { error: 'invalid_client' });
        if (form.grant_type === 'client_credentials') {
          state.clientCredentials += 1;
          return send(400, { error: 'shop_not_permitted' });
        }
        if (form.grant_type === 'refresh_token') {
          state.renewals += 1;
          if (form.refresh_token !== state.refresh) return send(401, { error: 'invalid_request' });
          return send(200, issue());
        }
        state.exchanges.push(form);
        if (form.code !== 'good-code') return send(400, { error: 'invalid_request' });
        return send(200, issue());
      }
      if (req.url === `/${SHOP}/admin/api/2026-10/graphql.json`) {
        const token = req.headers['x-shopify-access-token'];
        state.used.push(token);
        if (token !== state.current) return send(401, { errors: 'Invalid API key or access token' });
        return send(200, { data: { shop: { name: 'Demo linked store' } } });
      }
      return send(404, {});
    });
  });
  return new Promise((resolve) => {
    httpServer.listen(0, '127.0.0.1', () =>
      resolve({ state, httpServer, origin: `http://127.0.0.1:${httpServer.address().port}` }),
    );
  });
}

/** Signs query parameters the way Shopify does (hex HMAC of the sorted key=value pairs). */
function signed(params, secret = SECRET) {
  const message = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&');
  const hmac = createHmac('sha256', secret).update(message).digest('hex');
  return new URLSearchParams({ ...params, hmac }).toString();
}
const now = () => String(Math.floor(Date.now() / 1000));
const get = (path) => request(server.app).get(`${API}/webhooks/shopify${path}`);

async function install() {
  const start = await get(`/install?${signed({ shop: SHOP, timestamp: now(), host: 'ZGVtbw' })}`);
  assert.equal(start.status, 302, start.text);
  const authorize = new URL(start.headers.location);
  return { start, authorize, state: authorize.searchParams.get('state') };
}

before(async () => {
  fake = await startFakeShopify();
  server = await startTestServer({
    env: {
      SHOPIFY_STORES: `${SHOP}=amore`,
      SHOPIFY_CLIENT_IDS: `${SHOP}=${CLIENT_ID}`,
      SHOPIFY_CLIENT_SECRETS: `${SHOP}=${SECRET}`,
      SHOPIFY_API_ORIGIN: fake.origin,
      SHOPIFY_WEBHOOK_URL: 'https://crm.demo.test/api/v1/webhooks/shopify',
    },
  });
  client = await import('#modules/integration/shopify/shopify.client.js');
  ({ ShopifyStoreState } = await import('#modules/integration/shopify/shopify.models.js'));
});

after(async () => {
  await server?.stop();
  fake?.httpServer.close();
});

describe('Connecting a store by install link', () => {
  it('refuses an unsigned link or an unknown store', async () => {
    const forged = await get(
      `/install?${signed({ shop: SHOP, timestamp: now() }, 'not-the-secret-000000000000')}`,
    );
    assert.equal(forged.status, 401);
    assert.match(forged.text, /not signed by Shopify/);
    const unknown = await get(`/install?${signed({ shop: 'someone-else.myshopify.com', timestamp: now() })}`);
    assert.equal(unknown.status, 404);
    const old = await get(`/install?${signed({ shop: SHOP, timestamp: '1600000000' })}`);
    assert.equal(old.status, 400);
  });

  it('sends the browser to Shopify’s approval page with our scopes, callback and a one-time state', async () => {
    const { authorize, state } = await install();
    assert.equal(authorize.origin, `https://${SHOP}`);
    assert.equal(authorize.pathname, '/admin/oauth/authorize');
    assert.equal(authorize.searchParams.get('client_id'), CLIENT_ID);
    assert.equal(authorize.searchParams.get('scope'), 'read_orders,read_all_orders,read_customers');
    assert.equal(
      authorize.searchParams.get('redirect_uri'),
      'https://crm.demo.test/api/v1/webhooks/shopify/callback',
    );
    assert.ok(state && state.length >= 32);
    const saved = await ShopifyStoreState.findOne({ store: SHOP }).lean();
    assert.notEqual(saved.installState, state, 'only a hash of the state is kept');
  });

  it('the callback needs the right state, swaps the code for tokens and keeps them encrypted', async () => {
    const { state } = await install();
    const wrong = await get(
      `/callback?${signed({ shop: SHOP, code: 'good-code', state: 'not-the-state', timestamp: now() })}`,
    );
    assert.equal(wrong.status, 400);

    const done = await get(`/callback?${signed({ shop: SHOP, code: 'good-code', state, timestamp: now() })}`);
    assert.equal(done.status, 302, done.text);
    assert.match(done.headers.location, /\/developer\/integrations\?shopify=amore$/);
    const exchange = fake.state.exchanges.at(-1);
    assert.equal(exchange.expiring, '1', 'asks for an expiring token with a refresh token');
    assert.equal(exchange.client_id, CLIENT_ID);

    const saved = await ShopifyStoreState.findOne({ store: SHOP }).lean();
    assert.ok(saved.oauth.accessEnc && saved.oauth.refreshEnc && saved.oauth.installedAt);
    assert.ok(!JSON.stringify(saved).includes('linked-access-'), 'tokens are stored encrypted');
    assert.ok(!JSON.stringify(saved).includes('linked-refresh-'));
    assert.equal(saved.installState, null);

    const again = await get(
      `/callback?${signed({ shop: SHOP, code: 'good-code', state, timestamp: now() })}`,
    );
    assert.equal(again.status, 400, 'a state works once');
  });

  it('API calls use the saved token, not the client credentials grant', async () => {
    client.forgetTokens();
    const store = client.storeFor(SHOP);
    const data = await client.shopifyGraphql(store, '{ shop { name } }');
    assert.equal(data.shop.name, 'Demo linked store');
    assert.equal(fake.state.used.at(-1), fake.state.current);
    assert.equal(fake.state.clientCredentials, 0);
    const { linked } = await client.accessToken(store);
    assert.equal(linked, true);
  });

  it('an expired access token is renewed once, even when asked for twice at the same time', async () => {
    const store = client.storeFor(SHOP);
    await ShopifyStoreState.updateOne(
      { store: SHOP },
      { $set: { 'oauth.accessExpiresAt': new Date(Date.now() - 1000) } },
    );
    client.forgetTokens();
    const before = fake.state.renewals;
    const [first, second] = await Promise.all([client.accessToken(store), client.accessToken(store)]);
    assert.equal(fake.state.renewals - before, 1);
    assert.equal(first.token, fake.state.current);
    assert.equal(second.token, fake.state.current);
    const data = await client.shopifyGraphql(store, '{ shop { name } }');
    assert.equal(data.shop.name, 'Demo linked store');
    const saved = await ShopifyStoreState.findOne({ store: SHOP }).lean();
    assert.ok(saved.oauth.accessExpiresAt > new Date(), 'the renewed token and its expiry are saved');
  });

  it('a refused renewal ends the install-link access, so the link has to be opened again', async () => {
    const { encryptField } = await import('#utils/field-encryption.js');
    const store = client.storeFor(SHOP);
    await ShopifyStoreState.updateOne(
      { store: SHOP },
      {
        $set: {
          'oauth.accessExpiresAt': new Date(Date.now() - 1000),
          'oauth.refreshEnc': encryptField('revoked'),
        },
      },
    );
    client.forgetTokens();
    await assert.rejects(client.accessToken(store), (error) => {
      assert.equal(error.code, 'AUTH_FAILED');
      assert.match(error.message, /install link/);
      return true;
    });
    const saved = await ShopifyStoreState.findOne({ store: SHOP }).lean();
    assert.equal(saved.oauth, null);
  });
});
