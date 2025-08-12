// routes/productRoutes.js
const express = require('express');
const router = express.Router();
const Product = require('../models/Product');

// GET all products
router.get('/', async (req, res) => {
  try {
    const products = await Product.find().sort({ addedAt: -1 });
    res.json(products);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch products' });
  }
});


const xlsx = require('xlsx');
const upload = require('../middlewares/upload');

// POST /api/products/upload → Upload Excel and insert to DB
router.post('/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    const workbook = xlsx.readFile(req.file.path);
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows = xlsx.utils.sheet_to_json(sheet);

    const formatted = rows.map(item => ({
      title: item.title,
      link: item.link,
      price: item.price,
      image: item.image
    }));

    await Product.insertMany(formatted);

    res.status(200).json({ message: `${formatted.length} products uploaded successfully` });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to upload products' });
  }
});


module.exports = router;
