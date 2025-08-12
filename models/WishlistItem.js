const mongoose = require('mongoose');

const WishlistItemSchema = new mongoose.Schema({
  userId: { type: String, index: true, required: true },
  productId: { type: String, required: true },
  title: String,
  image: String,
  price: Number,
  affiliateLink: String,
}, { timestamps: true });

WishlistItemSchema.index({ userId: 1, productId: 1 }, { unique: true });

module.exports = mongoose.model('WishlistItem', WishlistItemSchema);
