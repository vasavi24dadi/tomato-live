const { Router } = require('express');
const { currentUser, requireAuth } = require('../../middleware/auth');
const { getConfig } = require('../../config/env');
const logger = require('../../utils/logger');
const { idParams, validate } = require('../../utils/validation');
const { isOverStatus, loadTracked, track } = require('./tracking.service');

/** Authenticated, authorized Server-Sent Events stream for one order. */
function trackingRoutes(options = {}) {
  const config = getConfig();
  const heartbeatMs = options.heartbeatMs ?? config.trackingHeartbeatMs;
  const maxMs = options.maxMs ?? config.trackingMaxMs;
  const pollMs = options.pollMs ?? config.trackingPollMs;
  const router = Router();

  router.get('/api/orders/:id/track', requireAuth, async (req, res) => {
    const { id } = validate(idParams, req.params);
    const order = await loadTracked(currentUser(req), id);

    // A client reconnecting after the final event would loop forever; 204 says stop.
    if (isOverStatus(order.status) && req.get('last-event-id') === order.lastEvent) {
      res.status(204).end();
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    });
    res.write('retry: 1000\n\n');

    const gone = new AbortController();
    const timer = setTimeout(() => gone.abort(), maxMs);
    const onClose = () => gone.abort();
    res.on('close', onClose);

    try {
      await track(
        order,
        {
          send: (event, eventId) => {
            if (res.writableEnded) return;
            res.write(
              `${eventId ? `id: ${eventId}\n` : ''}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
            );
          },
          heartbeat: () => {
            if (!res.writableEnded) res.write(': still here\n\n');
          },
        },
        gone.signal,
        heartbeatMs,
        pollMs
      );
    } catch (error) {
      // Too late for an error response; reconnect gives a fresh snapshot.
      logger.error('Tracking stream failed', { orderId: id, errorCode: error?.code });
    } finally {
      clearTimeout(timer);
      res.off('close', onClose);
      if (!res.writableEnded) res.end();
    }
  });

  return router;
}

module.exports = { trackingRoutes };
