const express = require('express');
const crypto = require('crypto');
const Razorpay = require('razorpay');
const moment = require('moment');
const { Parser } = require('json2csv');
const { v4: uuidv4 } = require('uuid');

const Store = require('../models/Store');
const Transaction = require('../models/Transaction');

const router = express.Router();

/**
 * Razorpay instance (Test or Live depending on your env vars / dashboard toggle)
 */
const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET
});

/**
 * POST /api/pay/initiate
 * - Creates a Razorpay Order for the DISCOUNTED amount
 * - Records a Transaction with status "pending"
 * Body: { storeId: string, billAmount: number, userId?: string }
 */
router.post('/initiate', async (req, res) => {
  try {
    const { storeId, billAmount, userId = 'test_user' } = req.body;

    if (!storeId || !billAmount || isNaN(billAmount) || billAmount <= 0) {
      return res.status(400).json({ error: 'Invalid storeId or billAmount' });
    }

    const store = await Store.findById(storeId);
    if (!store) return res.status(404).json({ error: 'Store not found' });

    const discount = store.discountPercent || 0;
    const discountedAmount = Math.round(billAmount * (1 - discount / 100));

    // Razorpay needs amount in paise
    const orderOptions = {
      amount: discountedAmount * 100,
      currency: 'INR',
      receipt: `rcpt_${uuidv4().slice(0, 10)}`,
      notes: {
        storeId,
        storeName: store.name,
        billAmount: String(billAmount),
        discountPercent: String(discount)
      }
    };

    const order = await razorpay.orders.create(orderOptions);

    // Record transaction as pending
    const txn = await Transaction.create({
      storeId,
      userId,
      billAmount,
      discountPercent: discount,
      discountedAmount,
      paymentStatus: 'pending',
      razorpayOrderId: order.id
    });

    return res.status(200).json({
      message: 'Order created',
      orderId: order.id,
      amount: order.amount, // in paise
      currency: order.currency,
      originalAmount: billAmount,
      discountedAmount,
      store: store.name,
      transactionId: txn._id,
      razorpayKeyId: process.env.RAZORPAY_KEY_ID // send to client for Checkout
    });
  } catch (err) {
    console.error('INITIATE ERROR:', err);
    return res.status(500).json({ error: 'Payment initiation failed' });
  }
});

/**
 * POST /api/pay/verify
 * - Verifies payment signature coming from client (or webhook)
 * Body: {
 *   razorpay_order_id,
 *   razorpay_payment_id,
 *   razorpay_signature,
 *   transactionId
 * }
 */
router.post('/verify', async (req, res) => {
  try {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      transactionId
    } = req.body;

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature || !transactionId) {
      return res.status(400).json({ error: 'Missing verification params' });
    }

    // Compute expected signature
    const hmac = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET);
    hmac.update(razorpay_order_id + '|' + razorpay_payment_id);
    const expectedSignature = hmac.digest('hex');

    const isValid = expectedSignature === razorpay_signature;

    // Update transaction status
    const update = {
      razorpayPaymentId: razorpay_payment_id,
      razorpaySignature: razorpay_signature,
      paymentStatus: isValid ? 'success' : 'failed'
    };

    const txn = await Transaction.findByIdAndUpdate(transactionId, update, { new: true });

    if (!txn) {
      return res.status(404).json({ error: 'Transaction not found' });
    }

    if (!isValid) {
      return res.status(400).json({ error: 'Signature verification failed', transaction: txn });
    }

    return res.status(200).json({ message: 'Payment verified', transaction: txn });
  } catch (err) {
    console.error('VERIFY ERROR:', err);
    return res.status(500).json({ error: 'Payment verification failed' });
  }
});

/**
 * GET /api/pay/daily-report/:storeId
 * - Daily summary (success transactions only)
 */
router.get('/daily-report/:storeId', async (req, res) => {
  try {
    const { storeId } = req.params;

    const startOfDay = moment().startOf('day').toDate();
    const endOfDay = moment().endOf('day').toDate();

    const transactions = await Transaction.find({
      storeId,
      paymentStatus: 'success',
      createdAt: { $gte: startOfDay, $lte: endOfDay }
    })
      .populate('storeId', 'name')
      .sort({ createdAt: -1 });

    const totalCollected = transactions.reduce((sum, txn) => sum + (txn.discountedAmount || 0), 0);

    res.status(200).json({
      storeId,
      storeName: transactions[0]?.storeId?.name || '',
      date: moment().format('YYYY-MM-DD'),
      totalTransactions: transactions.length,
      totalCollected,
      transactions: transactions.map(txn => ({
        billAmount: txn.billAmount,
        discountPercent: txn.discountPercent,
        discountedAmount: txn.discountedAmount,
        time: moment(txn.createdAt).format('HH:mm')
      }))
    });

  } catch (err) {
    console.error('DAILY REPORT ERROR:', err);
    res.status(500).json({ error: 'Failed to fetch daily summary' });
  }
});

/**
 * GET /api/pay/daily-report/:storeId/csv
 * - CSV export of today’s successful transactions
 */
router.get('/daily-report/:storeId/csv', async (req, res) => {
  try {
    const { storeId } = req.params;

    const startOfDay = moment().startOf('day').toDate();
    const endOfDay = moment().endOf('day').toDate();

    const transactions = await Transaction.find({
      storeId,
      paymentStatus: 'success',
      createdAt: { $gte: startOfDay, $lte: endOfDay }
    }).sort({ createdAt: -1 });

    if (!transactions.length) {
      return res.status(404).json({ message: 'No transactions found for today' });
    }

    const csvData = transactions.map(txn => ({
      Time: moment(txn.createdAt).format('HH:mm'),
      'Bill Amount': txn.billAmount,
      'Discount %': txn.discountPercent,
      'Discounted Amount': txn.discountedAmount
    }));

    const parser = new Parser();
    const csv = parser.parse(csvData);

    res.header('Content-Type', 'text/csv');
    res.attachment(`daily_report_${moment().format('YYYY-MM-DD')}.csv`);
    return res.send(csv);
  } catch (err) {
    console.error('CSV ERROR:', err);
    res.status(500).json({ error: 'Failed to export CSV' });
  }
});

/**
 * GET /api/pay/transactions
 * - All transactions (latest first)
 */
router.get('/transactions', async (_req, res) => {
  try {
    const transactions = await Transaction.find()
      .populate('storeId', 'name')
      .sort({ createdAt: -1 });

    const formatted = transactions.map(txn => ({
      transactionId: txn._id,
      userId: txn.userId,
      storeName: txn.storeId?.name || '',
      billAmount: txn.billAmount,
      discountPercent: txn.discountPercent,
      discountedAmount: txn.discountedAmount,
      paymentStatus: txn.paymentStatus,
      createdAt: txn.createdAt
    }));

    res.status(200).json(formatted);
  } catch (err) {
    console.error('TXN LIST ERROR:', err);
    res.status(500).json({ error: 'Failed to fetch transactions' });
  }
});

/**
 * GET /api/pay/transactions/store/:storeId
 * - Store-specific transactions
 */
router.get('/transactions/store/:storeId', async (req, res) => {
  try {
    const { storeId } = req.params;
    const transactions = await Transaction.find({ storeId }).sort({ createdAt: -1 });
    res.status(200).json(transactions);
  } catch (err) {
    console.error('STORE TXN ERROR:', err);
    res.status(500).json({ error: 'Failed to fetch store transactions' });
  }
});

/**
 * IMPORTANT:
 * You had a DELETE /:id for Product here but Product is not imported.
 * That endpoint belongs in your products router. Removed to avoid crashes.
 */

module.exports = router;
