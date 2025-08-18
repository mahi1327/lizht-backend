// index.js
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
require('dotenv').config();

const { authRequired } = require('./utils/auth');

const app = express();

// ---- Config ----
const PORT = Number(process.env.PORT) || 5000; // Render provides PORT
const HOST = '0.0.0.0';                         // listen on all interfaces

// ---- App Hardening / Proxies ----
app.set('trust proxy', 1); // respect X-Forwarded-* from Render
app.use(helmet({
  crossOriginResourcePolicy: false, // allow images/fonts from CDN if any
}));
app.disable('x-powered-by');

// ---- CORS ----
app.use(cors()); // allow all origins
app.use(express.json({ limit: '1mb' })); // adjust if you need larger bodies

// ---- Routes ----
const productRoutes  = require('./routes/productRoutes');
const wishlistRoutes = require('./routes/wishlistRoutes');
const storeRoutes    = require('./routes/storeRoutes');
const paymentRoutes  = require('./routes/paymentRoutes');
const authRoutes     = require('./routes/authRoutes');

// Health (used by Render Health Checks)
app.get('/health', (_req, res) => {
  const dbState = mongoose.connection.readyState; // 0:disconnected,1:connected,2:connecting,3:disconnecting
  res.status(200).json({
    ok: true,
    db: ['down', 'up', 'connecting', 'disconnecting'][dbState] || 'unknown',
    time: new Date().toISOString(),
    version: process.env.COMMIT || 'local',
  });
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
const connectWithRetry = async (uri, options = {}) => {
  const maxAttempts = Number(process.env.MONGO_MAX_ATTEMPTS || 10);
  const baseDelayMs = Number(process.env.MONGO_RETRY_DELAY_MS || 2000);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await mongoose.connect(uri, {
        autoIndex: false,
        serverSelectionTimeoutMS: 10000,
        maxPoolSize: Number(process.env.MONGO_MAX_POOL || 10),
        minPoolSize: 0,
        ...options,
      });
      console.log('✅ MongoDB connected');
      return;
    } catch (err) {
      console.error(`❌ MongoDB connect failed (attempt ${attempt}/${maxAttempts}):`, err.message);
      if (attempt === maxAttempts) throw err;
      const delay = baseDelayMs * attempt;
      await new Promise(r => setTimeout(r, delay));
    }
  }
};

(async () => {
  try {
    if (!process.env.MONGO_URI) {
      console.warn('⚠️  MONGO_URI is not set. Set it in Render → Environment.');
    }
    await connectWithRetry(process.env.MONGO_URI);

    const server = app.listen(PORT, HOST, () => {
      console.log(`🚀 Server listening on http://${HOST}:${PORT}`);
    });

    // Helpful behind proxies/load balancers (keep-alives slightly > 60s)
    server.keepAliveTimeout = 65000;
    server.headersTimeout   = 66000;
    server.requestTimeout   = 60000;

    const shutdown = (signal) => async () => {
      try {
        console.log(`\n${signal} received: closing server...`);
        server.close(async () => {
          try {
            await mongoose.connection.close(false);
            console.log('🛑 Server and DB connections closed. Bye!');
            process.exit(0);
          } catch (e) {
            console.error('Error closing Mongo connection', e);
            process.exit(1);
          }
        });
      } catch (e) {
        console.error('Error during shutdown', e);
        process.exit(1);
      }
    };
    process.on('SIGTERM', shutdown('SIGTERM'));
    process.on('SIGINT', shutdown('SIGINT'));
  } catch (err) {
    console.error('❌ Fatal startup error:', err);
    process.exit(1);
  }
})();
