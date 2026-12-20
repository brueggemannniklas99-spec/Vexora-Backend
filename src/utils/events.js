'use strict';

const { EventEmitter } = require('events');

// In-process event bus.
//   'player:update' (userId)  -> a player's matchmaking status changed (pushed over WebSocket)
//   'matchmaker:kick'         -> run a matchmaking tick as soon as possible
// Note: this only works inside one running instance of the backend.
const bus = new EventEmitter();
bus.setMaxListeners(50);

module.exports = bus;
