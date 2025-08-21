const mongoose = require('mongoose');

const transactionSchema = new mongoose.Schema(
  {
    // May be null when webhook can't map the store (e.g., missing notes.storeId)
    storeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Store',
      default: null,
      index: true
    },

    // Linked payer id (we set this from payment.notes.userId in the webhook)
    userId: {
      type: String,
      default: 'guest',
      index: true
    },

    // Amounts
    billAmount:       { type: Number, required: true, min: 0 }, // Original amount (or paid amount via webhook)
    discountPercent:  { type: Number, min: 0, max: 100 },
    discountedAmount: { type: Number, min: 0 },                 // Final paid amount

    // Status
    paymentStatus: {
      type: String,
      enum: ['pending', 'success', 'failed'],
      default: 'pending',
      index: true
    },

    /* ---------- PSP (Razorpay) fields ---------- */
    provider:          { type: String, trim: true },  // e.g. 'razorpay'
    providerPaymentId: { type: String, trim: true },  // e.g. 'pay_XXXX'
    method:            { type: String, trim: true },  // e.g. 'upi', 'card', 'netbanking'
    currency:          { type: String, trim: true, default: 'INR' },

    metadata: { type: mongoose.Schema.Types.Mixed },  // e.g. notes, raw payload bits

    createdAt: { type: Date, default: Date.now, index: true }
  },
  { timestamps: false }
);

/* ---------- Money normalization ---------- */
function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

transactionSchema.pre('save', function (next) {
  if (typeof this.billAmount === 'number')       this.billAmount       = round2(this.billAmount);
  if (typeof this.discountedAmount === 'number') this.discountedAmount = round2(this.discountedAmount);
  next();
});

// Ensure upserts (findOneAndUpdate) also round monetary fields
transactionSchema.pre('findOneAndUpdate', function (next) {
  const update = this.getUpdate() || {};
  const $set = update.$set || {};
  if ($set.billAmount != null)       $set.billAmount       = round2($set.billAmount);
  if ($set.discountedAmount != null) $set.discountedAmount = round2($set.discountedAmount);
  update.$set = $set;
  this.setUpdate(update);
  next();
});

/* ---------- Helpful indexes ---------- */
transactionSchema.index({ storeId: 1, createdAt: -1 });
transactionSchema.index({ provider: 1, providerPaymentId: 1 }); // fast Razorpay lookups

module.exports = mongoose.model('Transaction', transactionSchema);
