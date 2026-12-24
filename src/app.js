const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');

const { getConfig } = require('./config/env');
const { authRoutes } = require('./modules/auth/auth.routes');
const { dispatchRoutes } = require('./modules/dispatch/dispatch.routes');
const { evalActorRoutes } = require('./modules/eval/eval.routes');
const healthRoutes = require('./modules/health/health.routes');
const { locationRoutes } = require('./modules/locations/location.routes');
const { orderRoutes } = require('./modules/orders/order.routes');
const { paymentRoutes } = require('./modules/payments/payment.routes');
const { restaurantRoutes } = require('./modules/restaurants/restaurant.routes');
const { supportRoutes } = require('./modules/support/support.routes');
const { trackingRoutes } = require('./modules/tracking/tracking.routes');
const notFound = require('./middleware/notFound');
const errorHandler = require('./middleware/errorHandler');

function createApp(config = getConfig()) {
  const app = express();

  app.disable('x-powered-by');

  app.use(helmet());
  app.use(cors({ origin: config.corsOrigin }));
  app.use(
    morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev', {
      skip: () => process.env.NODE_ENV === 'test',
    })
  );

  app.use(paymentRoutes);
  app.use(express.json({ limit: '1mb' }));

  app.use('/api/health', healthRoutes);
  app.use(authRoutes);
  if (config.evalActorsEnabled) app.use(evalActorRoutes);
  app.use(orderRoutes({ evalHooks: config.evalHooks }));
  app.use(restaurantRoutes);
  app.use(dispatchRoutes);
  app.use(locationRoutes);
  app.use(trackingRoutes());
  app.use(supportRoutes());

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

const app = createApp();
app.createApp = createApp;

module.exports = app;
