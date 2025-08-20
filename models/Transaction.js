const mongoose = require('mongoose');

const transactionSchema = new mongoose.Schema(
  {
    storeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Store',
      required: true,
      index: true
    },
    userId: {
      type: String,
      default: 'guest',
      index: true
    },

    billAmount: { type: Number, required: true, min: 0 },     // Original amount
    discountPercent: { type: Number, min: 0, max: 100 },      // % discount, if applied
    discountedAmount: { type: Number, min: 0 },               // Final amount paid

    paymentStatus: {
      type: String,
      enum: ['pending', 'success', 'failed'],
      default: 'pending',
      index: true
    },

    /* ---------- Razorpay (or other PSP) fields ---------- */
    provider:          { type: String, trim: true },  // e.g. 'razorpay'
    providerPaymentId: { type: String, trim: true },  // e.g. pay_XXXXXX
    method:            { type: String, trim: true },  // e.g. 'upi', 'card', 'netbanking'
    currency:          { type: String, trim: true, default: 'INR' },

    metadata: { type: mongoose.Schema.Types.Mixed }, // any extra fields (notes, etc.)

    createdAt: { type: Date, default: Date.now, index: true }
  },
  { timestamps: false }
);

/* ---------- Money normalization ---------- */
transactionSchema.pre('save', function (next) {
  const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  if (typeof this.billAmount === 'number')       this.billAmount       = round2(this.billAmount);
  if (typeof this.discountedAmount === 'number') this.discountedAmount = round2(this.discountedAmount);
  next();
});

/* ---------- Helpful indexes ---------- */
transactionSchema.index({ storeId: 1, createdAt: -1 });
transactionSchema.index({ provider: 1, providerPaymentId: 1 }); // fast Razorpay lookups

module.exports = mongoose.model('Transaction', transactionSchema);
