// index.js
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
require('dotenv').config();

const { authRequired } = require('./utils/auth');

const app = express();
const PORT = process.env.PORT || 5000;
const HOST = '0.0.0.0'; // good practice on PaaS

// --- Middleware ---
app.use(cors({
  origin: process.env.CORS_ORIGIN || '*', // set this in Railway later
  methods: ['GET','POST','PUT','PATCH','DELETE','OPTIONS'],
  allowedHeaders: ['Content-Type','Authorization']
}));
app.use(express.json());

// --- Routes ---
const productRoutes  = require('./routes/productRoutes');
const wishlistRoutes = require('./routes/wishlistRoutes');
const storeRoutes    = require('./routes/storeRoutes');
const paymentRoutes  = require('./routes/paymentRoutes');
const authRoutes     = require('./routes/authRoutes');

// Health check
app.get('/health', (_req, res) => res.status(200).send('ok'));
app.get('/', (_req, res) => res.send('Lizht backend is running!'));

// Public
app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/stores', storeRoutes);
app.use('/api/pay', paymentRoutes);

// Protected
app.use('/api/wishlist', authRequired, wishlistRoutes);

// 404 fallback
app.use((req, res) => res.status(404).json({ message: 'Not Found' }));

// Global error handler
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(err.status || 500).json({ message: err.message || 'Server error' });
});

// --- Mongo + Server ---
mongoose.connect(process.env.MONGO_URI, { useNewUrlParser: true, useUnifiedTopology: true })
  .then(() => {
    console.log('✅ MongoDB connected');
    app.listen(PORT, HOST, () => console.log(`🚀 Server on port ${PORT}`));
  })
  .catch(err => console.error('❌ MongoDB connection error:', err));
