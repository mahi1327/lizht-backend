const mongoose = require('mongoose');

const transactionSchema = new mongoose.Schema({
  storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
  userId: { type: String, default: 'test_user' },
  billAmount: { type: Number, required: true },
  discountPercent: { type: Number },
  discountedAmount: { type: Number },
  paymentStatus: {
    type: String,
    enum: ['pending', 'success', 'failed'],
    default: 'pending'
  },
  razorpayOrderId: { type: String }, // Simulated for now
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Transaction', transactionSchema);
