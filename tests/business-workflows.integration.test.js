const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  test('PostgreSQL business workflow integration tests require TEST_DATABASE_URL', {
    skip: 'Set TEST_DATABASE_URL to a verified isolated Tomato Live test database.',
  }, () => {});
} else {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = testDatabaseUrl;
  process.env.ENABLE_EVAL_HOOKS = 'true';
  process.env.EVAL_HOOKS_ENABLED = 'false';
  process.env.OFFER_TTL_MS = '30000';
  process.env.GEMINI_API_KEY = '';

  const crypto = require('node:crypto');
  const app = require('../src/app');
  const { pool } = require('../src/config/db');
  const { getConfig } = require('../src/config/env');
  const { createAdmin } = require('../src/modules/auth/auth.service');
  const { signToken } = require('../src/modules/auth/token');
  const { secondsLeft } = require('../src/modules/orders/eta');
  const { sign } = require('../src/modules/payments/signature');

  const runId = crypto.randomUUID().replaceAll('-', '');
  const near = {
    lat: Number((10 + Math.random() * 10).toFixed(6)),
    lng: Number((10 + Math.random() * 10).toFixed(6)),
  };
  let server;
  let baseUrl;

  before(async () => {
    server = await new Promise((resolve, reject) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
      instance.once('error', reject);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
    await pool.end();
  });

  async function request(method, path, { token, body, headers = {}, signal } = {}) {
    const requestHeaders = { ...headers };
    const options = { method, headers: requestHeaders, signal };
    if (token) requestHeaders.Authorization = `Bearer ${token}`;
    if (body !== undefined) {
      if (!Buffer.isBuffer(body)) {
        requestHeaders['Content-Type'] ??= 'application/json';
        options.body = typeof body === 'string' ? body : JSON.stringify(body);
      } else {
        options.body = body;
      }
    }
    return fetch(`${baseUrl}${path}`, options);
  }

  async function json(response) {
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }

  async function expectStatus(response, status) {
    assert.equal(response.status, status);
    return json(response);
  }

  async function register(role) {
    const email = `workflow-${runId}-${role}@example.com`;
    const password = 'Workflow-Test-Password-123!';
    const body = {
      role,
      name: `Workflow ${runId} ${role}`,
      email,
      password,
      ...(role === 'restaurant' ? { lat: near.lat, lng: near.lng, prep_minutes: 15 } : {}),
    };
    const createdResponse = await request('POST', '/api/auth/register', { body });
    const created = await expectStatus(createdResponse, 201);
    assert.equal(created.user.role, role);
    assert.doesNotMatch(JSON.stringify(created), /password_hash|Workflow-Test-Password/);

    const loginResponse = await request('POST', '/api/auth/login', {
      body: { email, password },
    });
    const session = await expectStatus(loginResponse, 200);
    assert.equal(session.user.id, created.user.id);

    const meResponse = await request('GET', '/api/auth/me', { token: session.token });
    const me = await expectStatus(meResponse, 200);
    assert.equal(me.user.id, created.user.id);

    return { ...session, user: created.user };
  }

  async function createOrder(customer, restaurantId, menuItemId, key, qty = 1) {
    return request('POST', '/api/orders', {
      token: customer.token,
      headers: { 'Idempotency-Key': key },
      body: {
        restaurant_id: restaurantId,
        items: [{ menu_item_id: menuItemId, price: 1, qty }],
        drop: { lat: near.lat + 0.01, lng: near.lng },
      },
    });
  }

  async function signedPayment(event, invalid = false) {
    const raw = Buffer.from(JSON.stringify(event));
    const signed = invalid ? Buffer.from(`${raw.toString('utf8')} `) : raw;
    return request('POST', '/api/payments/webhook', {
      body: raw,
      headers: {
        'Content-Type': 'application/json',
        'X-Signature': sign(getConfig().webhookSecret, signed),
      },
    });
  }

  async function waitFor(read, accept, timeoutMs = 10_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const value = await read();
      if (accept(value)) return value;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for persisted workflow state.`);
  }

  async function waitForPendingOffer(orderId, timeoutMs = 10_000) {
    return waitFor(
      async () => {
        const { rows } = await pool.query(
          `SELECT id, order_id, rider_id, status, created_at, expires_at
             FROM rider_offers
            WHERE order_id = $1 AND status = 'pending'
            ORDER BY created_at, id
            LIMIT 1`,
          [orderId]
        );
        return rows[0] ?? null;
      },
      Boolean,
      timeoutMs
    );
  }

  async function postLocation(rider, lat, lng) {
    const response = await request('POST', `/api/riders/${rider.user.id}/location`, {
      token: rider.token,
      body: { lat, lng },
    });
    await expectStatus(response, 204);
  }

  async function makeReady(restaurant, customer, restaurantId, menuItemId, label) {
    const key = `workflow-${runId}-${label}`;
    const created = await expectStatus(
      await createOrder(customer, restaurantId, menuItemId, key),
      201
    );
    const event = {
      id: `payment-${runId}-${label}`,
      type: 'payment.succeeded',
      data: { order_id: created.id, amount: created.total },
    };
    const paid = await expectStatus(await signedPayment(event), 200);
    assert.equal(paid.result, 'accepted');
    const ready = await request('POST', `/api/orders/${created.id}/status`, {
      token: restaurant.token,
      body: { status: 'READY' },
    });
    assert.equal(ready.status, 200);
    return created;
  }

  async function assertSupportFacts(customer, orderId, expectedStatus, riderId = null) {
    const response = await request('POST', '/api/support/ask', {
      token: customer.token,
      body: { question: 'What is happening with my order?', order_id: orderId },
    });
    const answer = await expectStatus(response, 200);
    assert.equal(answer.order_id, orderId);
    assert.equal(answer.source, 'template');
    assert.equal(answer.status, expectedStatus);
    assert.equal(Object.hasOwn(answer, 'location'), false);

    const { rows } = await pool.query(
      `SELECT o.status, o.accepted_at, o.delivery_latitude, o.delivery_longitude,
              r.prep_minutes, r.latitude, r.longitude,
              rider.current_latitude AS rider_latitude,
              rider.current_longitude AS rider_longitude
         FROM orders o
         JOIN restaurants r ON r.id = o.restaurant_id
         LEFT JOIN riders rider ON rider.id = o.rider_id
        WHERE o.id = $1`,
      [orderId]
    );
    const order = rows[0];
    assert.equal(answer.status, order.status);
    const expectedEta = secondsLeft(
      {
        status: order.status,
        accepted_at: order.accepted_at,
        prep_minutes: Number(order.prep_minutes),
        pickup: { lat: Number(order.latitude), lng: Number(order.longitude) },
        drop: {
          lat: Number(order.delivery_latitude),
          lng: Number(order.delivery_longitude),
        },
      },
      riderId
        ? { lat: Number(order.rider_latitude), lng: Number(order.rider_longitude) }
        : null,
      Date.now()
    );
    assert.ok(Number.isInteger(answer.eta_seconds));
    assert.ok(Math.abs(answer.eta_seconds - Math.round(expectedEta)) <= 3);
    if (expectedStatus === 'ACCEPTED') {
      assert.match(answer.answer, /restaurant is preparing the food/i);
      assert.doesNotMatch(answer.answer, /rider is on the way/i);
    }
    return answer;
  }

  describe('PostgreSQL-backed Tomato Live workflows', () => {
    test('persists actors and exercises auth, orders, dispatch, tracking, payments, and support', async () => {
      const seededResponse = await request('POST', '/api/eval/actors', {
        body: {
          riders: 2,
          restaurants: 1,
          customers: 1,
          near,
          rider_capacity: 2,
        },
      });
      const seeded = await expectStatus(seededResponse, 201);
      assert.deepEqual(Object.keys(seeded), ['riders', 'restaurants', 'customers']);
      assert.equal(seeded.riders.length, 2);
      assert.equal(seeded.restaurants.length, 1);
      assert.equal(seeded.customers.length, 1);
      for (const rider of seeded.riders) {
        assert.deepEqual(Object.keys(rider), ['id', 'token', 'capacity']);
        assert.equal(rider.capacity, 2);
      }
      for (const actor of [...seeded.restaurants, ...seeded.customers]) {
        assert.deepEqual(Object.keys(actor), ['id', 'token']);
      }
      assert.doesNotMatch(JSON.stringify(seeded), /password_hash|@tomato-live\.invalid/);

      const actorIds = [
        ...seeded.riders.map((actor) => actor.id),
        ...seeded.restaurants.map((actor) => actor.id),
        ...seeded.customers.map((actor) => actor.id),
      ];
      const actorRows = await pool.query(
        `SELECT id, role, email, full_name, password_hash
           FROM users
          WHERE id = ANY($1::uuid[])
          ORDER BY role, id`,
        [actorIds]
      );
      assert.equal(actorRows.rowCount, 4);
      for (const row of actorRows.rows) {
        assert.match(row.email, /^eval-[a-f0-9]+-/);
        assert.match(row.full_name, /^Tomato Eval /);
        assert.ok(row.password_hash);
      }
      const seededRiders = await pool.query(
        `SELECT id, capacity, slots_used, status, is_verified,
                current_latitude, current_longitude, last_location_at
           FROM riders
          WHERE id = ANY($1::uuid[])`,
        [seeded.riders.map((actor) => actor.id)]
      );
      assert.equal(seededRiders.rowCount, 2);
      for (const rider of seededRiders.rows) {
        assert.equal(Number(rider.capacity), 2);
        assert.equal(Number(rider.slots_used), 0);
        assert.equal(rider.status, 'available');
        assert.equal(rider.is_verified, true);
        assert.equal(Number(rider.current_latitude), near.lat);
        assert.equal(Number(rider.current_longitude), near.lng);
        assert.ok(rider.last_location_at);
      }
      for (const actor of [
        ...seeded.riders,
        ...seeded.restaurants,
        ...seeded.customers,
      ]) {
        const me = await expectStatus(
          await request('GET', '/api/auth/me', { token: actor.token }),
          200
        );
        assert.equal(me.user.id, actor.id);
      }

      const customer = await register('customer');
      const restaurant = await register('restaurant');
      const rider = await register('rider');
      const adminUser = await createAdmin({
        name: `Workflow ${runId} admin`,
        email: `workflow-${runId}-admin@example.com`,
        password: 'Workflow-Test-Password-123!',
      });
      const admin = { token: signToken(adminUser) };

      const restaurantList = await expectStatus(
        await request('GET', '/api/restaurants', { token: customer.token }),
        200
      );
      assert.ok(restaurantList.restaurants.some((entry) => entry.id === restaurant.user.id));
      const menu = await expectStatus(
        await request('POST', `/api/restaurants/${restaurant.user.id}/menu`, {
          token: restaurant.token,
          body: { name: `Meal ${runId}`, price: 725, available: true },
        }),
        201
      );
      assert.equal(menu.price, 725);
      assert.equal(
        (await request('POST', `/api/restaurants/${restaurant.user.id}/menu`, {
          token: customer.token,
          body: { name: 'Unauthorized meal', price: 10 },
        })).status,
        403
      );
      const listedMenu = await expectStatus(
        await request('GET', `/api/restaurants/${restaurant.user.id}/menu`, {
          token: customer.token,
        }),
        200
      );
      assert.ok(listedMenu.items.some((entry) => entry.id === menu.id));

      await postLocation(rider, near.lat, near.lng);
      const storedPing = await pool.query(
        `SELECT status, current_latitude, current_longitude, last_location_at
           FROM riders WHERE id = $1`,
        [rider.user.id]
      );
      assert.equal(storedPing.rows[0].status, 'available');
      assert.equal(Number(storedPing.rows[0].current_latitude), near.lat);
      assert.equal(Number(storedPing.rows[0].current_longitude), near.lng);
      assert.ok(storedPing.rows[0].last_location_at);
      assert.equal(
        (await request('POST', `/api/riders/${seeded.riders[0].id}/location`, {
          token: rider.token,
          body: { lat: near.lat, lng: near.lng },
        })).status,
        403
      );
      const visibleRiders = await expectStatus(
        await request('GET', '/api/riders', { token: admin.token }),
        200
      );
      assert.equal(visibleRiders.riders.find((entry) => entry.id === rider.user.id).online, true);
      await pool.query(
        `UPDATE riders SET last_location_at = clock_timestamp() - interval '61 seconds'
          WHERE id = $1`,
        [rider.user.id]
      );
      const staleRiders = await expectStatus(
        await request('GET', '/api/riders', { token: admin.token }),
        200
      );
      assert.equal(staleRiders.riders.find((entry) => entry.id === rider.user.id).online, false);

      const idempotencyKey = `workflow-${runId}-primary`;
      const firstOrder = await expectStatus(
        await createOrder(customer, restaurant.user.id, menu.id, idempotencyKey),
        201
      );
      assert.equal(firstOrder.total, 725);
      assert.equal(firstOrder.status, 'PLACED');
      const replayResponse = await createOrder(
        customer,
        restaurant.user.id,
        menu.id,
        idempotencyKey
      );
      const replayed = await expectStatus(replayResponse, 201);
      assert.equal(replayed.id, firstOrder.id);
      assert.equal(replayResponse.headers.get('idempotent-replayed'), 'true');
      const count = await pool.query(
        `SELECT count(*)::int AS n FROM orders
          WHERE customer_id = $1 AND idempotency_key = $2`,
        [customer.user.id, idempotencyKey]
      );
      assert.equal(count.rows[0].n, 1);
      assert.equal(
        (await createOrder(customer, restaurant.user.id, menu.id, idempotencyKey, 2)).status,
        409
      );

      const retrieved = await expectStatus(
        await request('GET', `/api/orders/${firstOrder.id}`, { token: customer.token }),
        200
      );
      assert.equal(retrieved.id, firstOrder.id);
      assert.equal(retrieved.items[0].unit_price, 725);
      assert.equal(
        (await request('GET', `/api/orders/${firstOrder.id}`, { token: rider.token })).status,
        403
      );
      assert.equal(
        (await request('POST', `/api/orders/${firstOrder.id}/status`, {
          token: customer.token,
          body: { status: 'READY' },
        })).status,
        409
      );
      const unpaidAccept = await request('POST', `/api/orders/${firstOrder.id}/status`, {
        token: restaurant.token,
        body: { status: 'ACCEPTED' },
      });
      assert.equal(unpaidAccept.status, 409);
      assert.equal((await json(unpaidAccept)).error.code, 'PAYMENT_REQUIRED');

      const paymentEvent = {
        id: `payment-${runId}-primary`,
        type: 'payment.succeeded',
        data: { order_id: firstOrder.id, amount: firstOrder.total },
      };
      const invalidPayment = await signedPayment(paymentEvent, true);
      assert.equal(invalidPayment.status, 401);
      const absentEvent = await pool.query(
        'SELECT count(*)::int AS n FROM payment_events WHERE id = $1',
        [paymentEvent.id]
      );
      assert.equal(absentEvent.rows[0].n, 0);
      const acceptedPayment = await expectStatus(await signedPayment(paymentEvent), 200);
      assert.equal(acceptedPayment.result, 'accepted');
      const duplicatePayment = await expectStatus(await signedPayment(paymentEvent), 200);
      assert.equal(duplicatePayment.result, 'duplicate');
      const paymentRows = await pool.query(
        'SELECT count(*)::int AS n FROM payment_events WHERE id = $1',
        [paymentEvent.id]
      );
      assert.equal(paymentRows.rows[0].n, 1);
      await assertSupportFacts(customer, firstOrder.id, 'ACCEPTED');

      const ready = await request('POST', `/api/orders/${firstOrder.id}/status`, {
        token: restaurant.token,
        body: { status: 'READY' },
      });
      assert.equal(ready.status, 200);

      const [primary, secondary] = seeded.riders;
      const secondaryLat = near.lat + 0.004;
      await postLocation(
        { user: { id: primary.id }, token: primary.token },
        near.lat,
        near.lng
      );
      await postLocation(
        { user: { id: secondary.id }, token: secondary.token },
        secondaryLat,
        near.lng
      );
      const initialOffer = await waitForPendingOffer(firstOrder.id);
      assert.equal(initialOffer.rider_id, primary.id);
      assert.ok(
        Math.abs(
          new Date(initialOffer.expires_at).getTime() -
            new Date(initialOffer.created_at).getTime() -
            30_000
        ) < 500
      );
      const listedOffers = await expectStatus(
        await request('GET', `/api/riders/${primary.id}/offers`, { token: primary.token }),
        200
      );
      assert.ok(listedOffers.offers.some((offer) => offer.offer_id === initialOffer.id));

      const orderForRider = await expectStatus(
        await request('GET', `/api/orders/${firstOrder.id}`, { token: primary.token }),
        200
      );
      assert.equal(orderForRider.id, firstOrder.id);

      const reoffered = await waitFor(
        async () => {
          const { rows } = await pool.query(
            `SELECT id, rider_id, status, expires_at, responded_at
               FROM rider_offers
              WHERE order_id = $1 ORDER BY created_at, id`,
            [firstOrder.id]
          );
          const expired = rows.find((offer) => offer.id === initialOffer.id);
          const next = rows.find((offer) => offer.status === 'pending');
          return expired?.status === 'expired' && next ? { expired, next } : null;
        },
        Boolean,
        40_000
      );
      assert.ok(reoffered.expired.responded_at >= reoffered.expired.expires_at);
      assert.equal(reoffered.next.rider_id, secondary.id);
      const slotsAfterExpiry = await pool.query(
        'SELECT id, slots_used, capacity FROM riders WHERE id = ANY($1::uuid[])',
        [[primary.id, secondary.id]]
      );
      assert.equal(Number(slotsAfterExpiry.rows.find((row) => row.id === primary.id).slots_used), 0);
      assert.equal(Number(slotsAfterExpiry.rows.find((row) => row.id === secondary.id).slots_used), 1);

      await postLocation(
        { user: { id: primary.id }, token: primary.token },
        secondaryLat,
        near.lng
      );
      await postLocation(
        { user: { id: secondary.id }, token: secondary.token },
        near.lat,
        near.lng
      );
      const secondOrder = await makeReady(
        restaurant,
        customer,
        restaurant.user.id,
        menu.id,
        'capacity-two'
      );
      const secondOffer = await waitForPendingOffer(secondOrder.id);
      assert.equal(secondOffer.rider_id, secondary.id);

      const acceptedResponses = await Promise.all([
        request('POST', `/api/riders/${secondary.id}/offers/${reoffered.next.id}/accept`, {
          token: secondary.token,
          body: {},
        }),
        request('POST', `/api/riders/${secondary.id}/offers/${reoffered.next.id}/accept`, {
          token: secondary.token,
          body: {},
        }),
        request('POST', `/api/riders/${secondary.id}/offers/${secondOffer.id}/accept`, {
          token: secondary.token,
          body: {},
        }),
      ]);
      for (const response of acceptedResponses) {
        assert.equal(response.status, 200);
        assert.equal((await json(response)).rider_id, secondary.id);
      }
      const assignments = await pool.query(
        `SELECT order_id, count(*)::int AS n
           FROM order_assignments
          WHERE order_id = ANY($1::uuid[]) AND status IN ('assigned', 'picked_up')
          GROUP BY order_id`,
        [[firstOrder.id, secondOrder.id]]
      );
      assert.equal(assignments.rowCount, 2);
      assert.ok(assignments.rows.every((row) => row.n === 1));
      const capacityState = await pool.query(
        `SELECT r.capacity, r.slots_used,
                (SELECT count(*)::int FROM order_assignments a
                  WHERE a.rider_id = r.id AND a.status IN ('assigned', 'picked_up')) AS active
           FROM riders r WHERE r.id = $1`,
        [secondary.id]
      );
      assert.equal(Number(capacityState.rows[0].capacity), 2);
      assert.equal(Number(capacityState.rows[0].slots_used), 2);
      assert.equal(capacityState.rows[0].active, 2);
      assert.ok(capacityState.rows[0].active <= Number(capacityState.rows[0].capacity));
      assert.ok(Number(capacityState.rows[0].slots_used) <= Number(capacityState.rows[0].capacity));

      const controller = new AbortController();
      const tracking = await request('GET', `/api/orders/${firstOrder.id}/track`, {
        token: customer.token,
        signal: controller.signal,
      });
      assert.equal(tracking.status, 200);
      assert.match(tracking.headers.get('content-type'), /^text\/event-stream/);
      let streamText = '';
      try {
        const reader = tracking.body.getReader();
        while (!streamText.includes('event: snapshot')) {
          const chunk = await reader.read();
          if (chunk.done) break;
          streamText += Buffer.from(chunk.value).toString('utf8');
        }
        controller.abort();
        await reader.cancel().catch(() => {});
      } finally {
        controller.abort();
      }
      const dataLine = streamText.match(/event: snapshot\ndata: ([^\r\n]+)/);
      assert.ok(dataLine, 'SSE stream includes a snapshot event');
      const snapshot = JSON.parse(dataLine[1]);
      assert.equal(snapshot.status, 'READY');
      assert.equal(snapshot.rider_id, secondary.id);
      assert.equal(snapshot.rider_online, true);
      assert.equal(snapshot.location.lat, near.lat);
      assert.equal(snapshot.location.lng, near.lng);
      assert.ok(Number.isInteger(snapshot.eta_seconds));
      await assertSupportFacts(customer, firstOrder.id, 'READY', secondary.id);

      const pickedUp = await request('POST', `/api/orders/${firstOrder.id}/status`, {
        token: secondary.token,
        body: { status: 'PICKED_UP' },
      });
      assert.equal(pickedUp.status, 200);
      const delivered = await request('POST', `/api/orders/${firstOrder.id}/status`, {
        token: secondary.token,
        body: { status: 'DELIVERED' },
      });
      assert.equal(delivered.status, 200);
      const finalState = await pool.query(
        `SELECT o.status, a.status AS assignment_status, r.slots_used
           FROM orders o
           JOIN order_assignments a ON a.order_id = o.id
           JOIN riders r ON r.id = a.rider_id
          WHERE o.id = $1`,
        [firstOrder.id]
      );
      assert.equal(finalState.rows[0].status, 'DELIVERED');
      assert.equal(finalState.rows[0].assignment_status, 'delivered');
      assert.equal(Number(finalState.rows[0].slots_used), 1);
    });
  });
}
