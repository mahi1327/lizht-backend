// importProducts.js
const mongoose = require('mongoose');
const dotenv = require('dotenv');
const xlsx = require('xlsx');
const Product = require('./models/Product');

dotenv.config();

// Connect to MongoDB
mongoose.connect(process.env.MONGO_URI, {
  useNewUrlParser: true,
  useUnifiedTopology: true
})
.then(() => console.log('✅ MongoDB connected'))
.catch((err) => console.error('❌ MongoDB connection error:', err));

// Read Excel file
const workbook = xlsx.readFile('Product List.xlsx');
const sheet = workbook.Sheets[workbook.SheetNames[0]];
const data = xlsx.utils.sheet_to_json(sheet);

// Transform and insert into DB
const products = data.map(item => ({
  title: item['Product Name'],
  image: item['Image Link'],
  price: item['Price'],
  affiliateLink: item['Product link'],
  category: item['Category']
}));

Product.insertMany(products)
  .then(() => {
    console.log(`✅ Imported ${products.length} products`);
    mongoose.disconnect();
  })
  .catch(err => {
    console.error('❌ Import failed:', err);
    mongoose.disconnect();
  });
