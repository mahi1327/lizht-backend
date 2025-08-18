const mongoose = require('mongoose');

// Very light UPI VPA checker (keeps it permissive for real-world VPAs)
const VPA_REGEX = /^[\w.\-]{2,256}@[A-Za-z]{2,64}$/;

const storeSchema = new mongoose.Schema({
  name: { type: String, trim: true },
  address: { type: String, trim: true },
  contact: { type: String, trim: true },          // Phone Number
  timings: { type: String, trim: true },          // Shop Timings

  // Discounts (you already use discountPercent)
  discountPercent: { type: Number, min: 0, max: 100 },

  images: [String],

  // NEW: UPI info for UPI Intent flow
  vpa: {
    type: String,
    trim: true,
    // not "required" to avoid breaking existing docs; your route will enforce it
    validate: {
      validator: function (v) {
        if (!v) return true;          // allow empty (legacy docs)
        return VPA_REGEX.test(v);
      },
      message: 'Invalid UPI VPA format'
    }
  },
  upiDisplayName: { type: String, trim: true },   // optional: shown as pn (payee name)

  active: {
    type: Boolean,
    default: true
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

module.exports = mongoose.model('Store', storeSchema);
