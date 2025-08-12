// index.js
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
require('dotenv').config();

const { authRequired } = require('./utils/auth'); // <- middleware for Bearer access tokens

const app = express();
const PORT = process.env.PORT || 5000;

// --- Middleware ---
app.use(cors({ origin: '*', methods: ['GET','POST','PUT','PATCH','DELETE','OPTIONS'], allowedHeaders: ['Content-Type','Authorization'] }));
app.use(express.json());

// --- Routes ---
const productRoutes   = require('./routes/productRoutes');
const wishlistRoutes  = require('./routes/wishlistRoutes');
const storeRoutes     = require('./routes/storeRoutes');
const paymentRoutes   = require('./routes/paymentRoutes');
// Auth routes you created from earlier step
const authRoutes      = require('./routes/authRoutes'); 

// Health check
app.get('/', (req, res) => res.send('Lizht backend is running!'));

// Public
app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/stores', storeRoutes);
app.use('/api/pay', paymentRoutes);

// Protected (requires valid Authorization: Bearer <accessToken>)
app.use('/api/wishlist', authRequired, wishlistRoutes);

// 404 fallback
app.use((req, res) => res.status(404).json({ message: 'Not Found' }));

// Global error handler (optional but handy)
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(err.status || 500).json({ message: err.message || 'Server error' });
});

// --- Mongo + Server ---
mongoose.connect(process.env.MONGO_URI, { useNewUrlParser: true, useUnifiedTopology: true })
  .then(() => {
    console.log('✅ MongoDB connected');
    app.listen(PORT, () => console.log(`🚀 Server running on http://localhost:${PORT}`));
  })
  .catch(err => console.error('❌ MongoDB connection error:', err));
