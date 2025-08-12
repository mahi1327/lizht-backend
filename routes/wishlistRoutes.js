const express = require('express');
const router = express.Router();
const WishlistItem = require('../models/WishlistItem');

// Require auth on every route (if you don't already mount with authRequired at index.js)
const { authRequired } = require('../utils/auth');

// If you already did: app.use('/api/wishlist', authRequired, wishlistRoutes);
// then you can remove `authRequired` below and keep the guards.

const ensureUser = (req, res) => {
  const userId = req.user && req.user.sub;
  if (!userId) {
    res.status(401).json({ message: 'Unauthorized' });
    return null;
  }
  return userId;
};

// GET /api/wishlist
router.get('/', authRequired, async (req, res, next) => {
  try {
    const userId = ensureUser(req, res);
    if (!userId) return;

    const items = await WishlistItem.find({ userId })
      .sort({ createdAt: -1 })
      .lean();

    res.json(items);
  } catch (e) {
    next(e);
  }
});

// POST /api/wishlist   { productId, title, image, price, affiliateLink }
router.post('/', authRequired, async (req, res, next) => {
  try {
    const userId = ensureUser(req, res);
    if (!userId) return;

    const { productId, title, image, price, affiliateLink } = req.body || {};
    if (!productId) return res.status(400).json({ message: 'productId required' });

    const doc = await WishlistItem.findOneAndUpdate(
      { userId, productId },
      { $set: { userId, productId, title, image, price, affiliateLink } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    ).lean();

    // 200 is fine for upsert; 201 also acceptable if you want to signal creation
    res.status(200).json(doc);
  } catch (e) {
    // If you add a unique index and hit a race, handle duplicate key as success
    if (e.code === 11000) {
      return res.status(200).json({ message: 'Already exists' });
    }
    next(e);
  }
});

// DELETE /api/wishlist/:productId   (idempotent)
router.delete('/:productId', authRequired, async (req, res, next) => {
  try {
    const userId = ensureUser(req, res);
    if (!userId) return;

    const { productId } = req.params;
    if (!productId) return res.status(400).json({ message: 'productId required' });

    await WishlistItem.deleteOne({ userId, productId });
    // Always 204 — even if it wasn't there (idempotent), so the client won't roll back.
    res.status(204).end();
  } catch (e) {
    next(e);
  }
});

module.exports = router;
