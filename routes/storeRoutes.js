const express = require('express');
const router = express.Router();
const Store = require('../models/Store');

// GET all active stores
router.get('/', async (req, res) => {
  try {
    const stores = await Store.find({ active: true });
    res.json(stores);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch stores' });
  }
});

module.exports = router;
