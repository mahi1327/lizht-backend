// index.js
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
require('dotenv').config();

const { authRequired } = require('./utils/auth');

const app = express();

// ---- Config ----
const PORT = Number(process.env.PORT) || 5000;
const HOST = '0.0.0.0';   // listen on all interfaces so other devices can reach it

// ---- Middleware ----
app.use(cors());
app.use(express.json());

// ---- Routes ----
const productRoutes  = require('./routes/productRoutes');
const wishlistRoutes = require('./routes/wishlistRoutes');
const storeRoutes    = require('./routes/storeRoutes');
const paymentRoutes  = require('./routes/paymentRoutes');
const authRoutes     = require('./routes/authRoutes');

// Health
app.get('/health', (_req, res) => {
  const dbOk = mongoose.connection.readyState === 1;
  res.status(200).json({ ok: true, db: dbOk ? 'up' : 'down', time: new Date().toISOString() });
});

app.get('/', (_req, res) => res.send('Lizht backend is running!'));

// Public
app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/stores', storeRoutes);
app.use('/api/pay', paymentRoutes);

// Protected
app.use('/api/wishlist', authRequired, wishlistRoutes);

// 404 + error
app.use((req, res) => res.status(404).json({ message: 'Not Found' }));
app.use((err, _req, res, _next) => {
  console.error('Unhandled error:', err);
  res.status(err.status || 500).json({ message: err.message || 'Server error' });
});

// ---- Mongo + Server ----
(async () => {
  try {
    if (!process.env.MONGO_URI) console.warn('⚠️  MONGO_URI is not set.');
    await mongoose.connect(process.env.MONGO_URI);
    console.log('✅ MongoDB connected');

    const server = app.listen(PORT, HOST, () =>
      console.log(`🚀 Server listening on http://${HOST}:${PORT}`)
    );

    const shutdown = (signal) => async () => {
      try {
        console.log(`\n${signal} received: closing server...`);
        server.close(async () => {
          await mongoose.connection.close(false);
          console.log('🛑 Server and DB connections closed. Bye!');
          process.exit(0);
        });
      } catch (e) {
        console.error('Error during shutdown', e);
        process.exit(1);
      }
    };
    process.on('SIGTERM', shutdown('SIGTERM'));
    process.on('SIGINT', shutdown('SIGINT'));
  } catch (err) {
    console.error('❌ MongoDB connection error:', err);
    process.exit(1);
  }
})();
