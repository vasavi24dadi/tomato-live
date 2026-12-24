const SERVICE_NAME = 'tomato-live';

/**
 * Report that the HTTP process is running.
 * This endpoint does not check PostgreSQL or Redis.
 */
function getHealth(req, res) {
  res.status(200).json({
    service: SERVICE_NAME,
    status: 'ok',
  });
}

module.exports = { getHealth };
