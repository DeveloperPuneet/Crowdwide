const mongoose = require('mongoose');

// A single heartbeat document the Python service updates, so the /cro page can show whether Cro AI is running.
const croStateSchema = new mongoose.Schema({
  _id: { type: String },
  heartbeatAt: Date,
  startedAt: Date,
  version: String,
  learnedPosts: { type: Number, default: 0 },
  learnedComments: { type: Number, default: 0 },
  sentences: { type: Number, default: 0 },
  facts: { type: Number, default: 0 },
  catchingUp: { type: Boolean, default: false },
  queue: { type: Number, default: 0 },
  research: { type: Boolean, default: false },
  webLookup: { type: Boolean, default: false }
}, { collection: 'crostates', timestamps: true });

module.exports = mongoose.model('CroState', croStateSchema);
