// models/Product.js
const mongoose = require('mongoose');

const productSchema = new mongoose.Schema({
  title: String,              // Product Name
  image: String,              // Image Link
  price: Number,              // Price
  affiliateLink: String,      // Product link
  category: String,           // Category
  addedAt: {
    type: Date,
    default: Date.now
  }
});

module.exports = mongoose.model('Product', productSchema);
