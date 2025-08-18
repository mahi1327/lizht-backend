const mongoose = require('mongoose');

const UpiSchema = new mongoose.Schema(
  {
    orderId: { type: String },               // removed: index: true (to avoid duplicate)
    vpa: String,                             // store VPA used for the payment
    note: String,                            // tn sent to UPI app
    currency: { type: String, default: 'INR' },

    // Callback details parsed from UPI response
    rawResponse: String,                     // original "key=value&..." string
    txnId: String,                           // bank/UPI txn id
    approvalRefNo: String,                   // sometimes provided
    txnRef: String                           // txnRef/tr (often equals orderId)
  },
  { _id: false }
);

const transactionSchema = new mongoose.Schema(
  {
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
    userId:   { type: String, default: 'test_user', index: true },

    billAmount:        { type: Number, required: true, min: 0 },
    discountPercent:   { type: Number, min: 0, max: 100 },
    discountedAmount:  { type: Number, min: 0 },

    paymentStatus: {
      type: String,
      enum: ['pending', 'success', 'failed'],
      default: 'pending',
      index: true
    },

    // Legacy Razorpay support (kept optional)
    razorpayOrderId: { type: String },

    // NEW: UPI Intent details
    upi: UpiSchema,

    createdAt: { type: Date, default: Date.now, index: true }
  },
  { timestamps: false }
);

// Normalize money to 2 decimals
transactionSchema.pre('save', function (next) {
  if (typeof this.billAmount === 'number')        this.billAmount       = Math.round((this.billAmount + Number.EPSILON) * 100) / 100;
  if (typeof this.discountedAmount === 'number')  this.discountedAmount = Math.round((this.discountedAmount + Number.EPSILON) * 100) / 100;
  next();
});

/** Helpful indexes */
transactionSchema.index({ storeId: 1, createdAt: -1 });
transactionSchema.index({ 'upi.orderId': 1 }); // keep only this for orderId

module.exports = mongoose.model('Transaction', transactionSchema);
