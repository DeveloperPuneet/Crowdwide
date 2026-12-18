const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema({
  role: { type: String, enum: ['user', 'assistant'], required: true },
  content: { type: String, required: true, maxlength: 4000 },
  confidence: { type: String, maxlength: 60, default: '' },
  job: { type: mongoose.Schema.Types.ObjectId, ref: 'CroJob', default: null },
  createdAt: { type: Date, default: Date.now }
}, { _id: true });

const croConversationSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  messages: { type: [messageSchema], default: [] },
  lastJob: { type: mongoose.Schema.Types.ObjectId, ref: 'CroJob', default: null }
}, { timestamps: true, collection: 'croconversations' });

croConversationSchema.index({ user: 1, updatedAt: -1 });
module.exports = mongoose.model('CroConversation', croConversationSchema);
