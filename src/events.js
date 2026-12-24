const { EventEmitter } = require('node:events');

// In-process wake-up bus. Every listener still reads durable state from PostgreSQL;
// notifications only reduce latency. The sweeper/polling loop covers other processes.
const bus = new EventEmitter();
bus.setMaxListeners(0);

function emitOrder(orderId) {
  bus.emit('order', orderId);
}
function emitRider(riderId) {
  bus.emit('rider', riderId);
}
function onOrder(orderId, fn) {
  const listener = (id) => {
    if (id === orderId) fn();
  };
  bus.on('order', listener);
  return () => bus.off('order', listener);
}
function onRider(riderId, fn) {
  const listener = (id) => {
    if (id === riderId) fn();
  };
  bus.on('rider', listener);
  return () => bus.off('rider', listener);
}

module.exports = { emitOrder, emitRider, onOrder, onRider };
