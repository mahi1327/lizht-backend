const mongoose = require('mongoose');

const storeSchema = new mongoose.Schema({
  name: { type: String, trim: true },
  address: { type: String, trim: true },
  contact: { type: String, trim: true },   // Phone Number
  timings: { type: String, trim: true },   // Shop Timings

  // Discounts
  discountPercent: { type: Number, min: 0, max: 100 },

  images: [String],

  // --- Razorpay Payment Button ---
  paymentEnabled: { type: Boolean, default: false },
  paymentProvider: {
    type: String,
    enum: ['razorpay_button', 'none'],
    default: 'none'
  },
  // e.g. "pl_R7YcagknTfkbi9"
  razorpayButtonId: { type: String, trim: true, index: true },

  // Optional: store full Razorpay button snippet (form+script). If present, render verbatim.
  razorpayButtonHtml: { type: String, trim: true },

  active: { type: Boolean, default: true },
}, { timestamps: true }); // adds createdAt & updatedAt automatically

module.exports = mongoose.model('Store', storeSchema);
