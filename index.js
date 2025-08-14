// index.js
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
require('dotenv').config();

const { authRequired } = require('./utils/auth');

const app = express();
const PORT = process.env.PORT || 5000;
const HOST = '0.0.0.0'; // required on most PaaS

// --- Crash visibility ---
process.on('unhandledRejection', (err) => {
  console.error('🛑 Unhandled Rejection:', err);
  process.exit(1);
});
process.on('uncaughtException', (err) => {
  console.error('🛑 Uncaught Exception:', err);
  process.exit(1);
});

// --- Minimal health checks FIRST (unconditional 200) ---
app.get('/health', (_req, res) => res.status(200).send('ok'));
app.get('/', (_req, res) => res.status(200).send('Lizht backend is running!'));

// --- Middleware ---
app.use(cors({
  origin: process.env.CORS_ORIGIN || '*',   // tighten later if you want
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));
app.use(express.json());

// --- Routes ---
const productRoutes  = require('./routes/productRoutes');
const wishlistRoutes = require('./routes/wishlistRoutes');
const storeRoutes    = require('./routes/storeRoutes');
const paymentRoutes  = require('./routes/paymentRoutes');
const authRoutes     = require('./routes/authRoutes');

// Public routes
app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/stores', storeRoutes);
app.use('/api/pay', paymentRoutes);

// Protected routes
app.use('/api/wishlist', authRequired, wishlistRoutes);

// 404 fallback
app.use((req, res) => res.status(404).json({ message: 'Not Found' }));

// Global error handler
app.use((err, req, res, _next) => {
  console.error('Unhandled error:', err);
  res.status(err.status || 500).json({ message: err.message || 'Server error' });
});

// --- Env sanity checks (helpful after you added variables) ---
console.log('ENV CHECK:', {
  NODE_ENV: process.env.NODE_ENV,
  PORT: process.env.PORT,
  HAS_MONGO_URI: !!process.env.MONGO_URI,
  CORS_ORIGIN: process.env.CORS_ORIGIN || '*',
});

// --- Mongo + Server ---
// NOTE: No deprecated options; add timeouts to fail fast if URI is wrong.
if (!process.env.MONGO_URI) {
  console.error('❌ MONGO_URI is not set');
  process.exit(1);
}

mongoose.connect(process.env.MONGO_URI, {
  serverSelectionTimeoutMS: 10000, // fail fast if cluster unreachable
})
  .then(() => {
    console.log('✅ MongoDB connected');
    app.listen(PORT, HOST, () => {
      console.log(`🚀 Server on port ${PORT}`);
    });
  })
  .catch((err) => {
    console.error('❌ MongoDB connection error:', err);
    process.exit(1); // ensure container shows failure instead of hanging
  });
