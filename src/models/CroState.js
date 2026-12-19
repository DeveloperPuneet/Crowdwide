const mongoose = require('mongoose');

// A single heartbeat document the Cro engine (src/cro) updates, so the /cro page can show whether Cro AI is running.
const croStateSchema = new mongoose.Schema({
  _id: { type: String },
  heartbeatAt: Date,
  startedAt: Date,
  version: String,
  modelVersion: String,
  modelParameters: { type: Number, default: 0 },
  processCpuSeconds: { type: Number, default: 0 },
  processMemoryMb: { type: Number, default: 0 },
  learnedPosts: { type: Number, default: 0 },
  learnedComments: { type: Number, default: 0 },
  sentences: { type: Number, default: 0 },
  facts: { type: Number, default: 0 },
  documents: { type: Number, default: 0 },
  languageBatches: { type: Number, default: 0 },
  vocabulary: { type: Number, default: 0 },
  wordOccurrences: { type: Number, default: 0 },
  grammarPatterns: { type: Number, default: 0 },
  categoryHypotheses: { type: Number, default: 0 },
  learningEvents: { type: Number, default: 0 },
  rebuildRequired: { type: Boolean, default: false },
  rebuildReason: { type: String, maxlength: 120, default: '' },
  rebuildRequestedAt: Date,
  catchingUp: { type: Boolean, default: false },
  queue: { type: Number, default: 0 },
  research: { type: Boolean, default: false },
  webLookup: { type: Boolean, default: false },
  // Live engine snapshot (activity, pacing, model, resource guard) written by src/cro/service.js heartbeat.
  engine: { type: mongoose.Schema.Types.Mixed, default: null }
}, { collection: 'crostates', timestamps: true });

module.exports = mongoose.model('CroState', croStateSchema);
