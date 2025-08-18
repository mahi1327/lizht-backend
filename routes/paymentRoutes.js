const express = require('express');
const moment = require('moment');
const { v4: uuidv4 } = require('uuid');

const Store = require('../models/Store');
const Transaction = require('../models/Transaction');

const router = express.Router();

/** ========= Helpers ========= **/

const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// Compute discount server-side (adjust to match your Store schema)
function computeDiscount(store, bill) {
  const amount = Number(bill) || 0;
  if (!store) return { discount: 0, payable: amount };

  const pct = Number(store.discountPercent || 0); // e.g., 10 for 10%
  const flat = Number(store.flatDiscount || 0);   // optional: e.g., 50
  const min  = Number(store.minBillForDiscount || 0);

  let discount = 0;
  if (!min || amount >= min) {
    if (pct)  discount += (amount * pct) / 100;
    if (flat) discount += flat;
  }
  discount = Math.min(discount, amount);
  const payable = round2(amount - discount);
  return { discount: round2(discount), payable };
}

// Parse "key=value&key2=value2" from UPI response
function parseUpiResponse(str) {
  if (!str) return {};
  return str.split('&').reduce((acc, pair) => {
    const i = pair.indexOf('=');
    if (i > 0) {
      const k = pair.substring(0, i).trim().toLowerCase();
      const v = decodeURIComponent(pair.substring(i + 1) || '');
      acc[k] = v;
    }
    return acc;
  }, {});
}

/** ========= UPI Intent Flow ========= **/

/**
 * POST /api/pay/initiate
 * UPI-Intent MODE (no Razorpay):
 * - Calculates discounted amount server-side
 * - Creates a Transaction with paymentStatus "pending"
 * - Returns orderId + UPI params for the client to open UPI chooser
 *
 * Body: { storeId: string, billAmount: number, userId?: string, note?: string }
 */
router.post('/initiate', async (req, res) => {
  try {
    const { storeId, billAmount, userId = 'test_user', note } = req.body;

    if (!storeId || !billAmount || isNaN(billAmount) || billAmount <= 0) {
      return res.status(400).json({ error: 'Invalid storeId or billAmount' });
    }

    const store = await Store.findById(storeId);
    if (!store) return res.status(404).json({ error: 'Store not found' });

    // Adjust field name if your Store keeps VPA differently (e.g., store.upiVpa)
    const storeVpa = store.vpa || store.upiVpa;
    if (!storeVpa) {
      return res.status(400).json({ error: 'Store VPA not configured' });
    }

    const { discount, payable } = computeDiscount(store, billAmount);
    if (payable <= 0) {
      return res.status(400).json({ error: 'Invalid payable amount after discount' });
    }

    const orderId = uuidv4(); // use as txnRef (tr)
    const upiNote = note || `Lizht order ${orderId}`;

    // Record transaction as pending (reuse your existing model)
    const txn = await Transaction.create({
      storeId,
      userId,
      billAmount: round2(billAmount),
      discountPercent: Number(store.discountPercent || 0),
      discountedAmount: payable,
      paymentStatus: 'pending', // keep your existing states: pending/success/failed
      // Keep UPI-specific details inside a nested object (won't break strict schemas)
      upi: {
        orderId,
        vpa: storeVpa,
        note: upiNote,
        currency: 'INR'
      }
    });

    // Return what the client needs to build the UPI URI
    return res.status(200).json({
      message: 'UPI txn initiated',
      orderId,                             // use as txnRef (tr)
      originalAmount: round2(billAmount),
      discountedAmount: payable,
      currency: 'INR',
      store: store.name,
      transactionId: txn._id,
      upi: {
        pa: storeVpa,                      // payee VPA
        pn: store.name || 'Merchant',      // payee name
        am: payable.toFixed(2),            // amount (string with 2 decimals)
        tr: orderId,                       // txnRef
        tn: upiNote,                       // note
        cu: 'INR'                          // currency
      }
    });
  } catch (err) {
    console.error('UPI INITIATE ERROR:', err);
    return res.status(500).json({ error: 'Payment initiation failed' });
  }
});

/**
 * POST /api/pay/verify
 * Reused path to CAPTURE UPI RESULT (so you don’t have to change frontend route name)
 *
 * Body: {
 *   orderId,            // the orderId we returned in /initiate (also used as tr)
 *   transactionId,      // your DB txn id (optional but preferred)
 *   response,           // raw string from UPI intent (e.g., "Status=SUCCESS&txnId=...&txnRef=...")
 *   resultCode          // Android activity resultCode (int). Non-OK often means user cancelled.
 * }
 */
router.post('/verify', async (req, res) => {
  try {
    const { orderId, transactionId, response, resultCode } = req.body;
    if (!orderId && !transactionId) {
      return res.status(400).json({ error: 'orderId or transactionId required' });
    }

    // Find the transaction
    const findQuery = transactionId ? { _id: transactionId } : { 'upi.orderId': orderId };
    const txn = await Transaction.findOne(findQuery);
    if (!txn) return res.status(404).json({ error: 'Transaction not found' });

    // If already finalized, be idempotent
    if (['success', 'failed'].includes((txn.paymentStatus || '').toLowerCase())) {
      return res.status(200).json({ message: 'Already finalized', transaction: txn });
    }

    // Interpret the UPI response
    let status = 'pending';
    let upiTxnId, upiApprovalRefNo, upiTxnRef;

    if (Number(resultCode) && Number(resultCode) !== 0 && !response) {
      // Many apps set non-OK resultCode when user cancels & send no response
      status = 'failed'; // treat as cancelled/failed for your schema
    } else {
      const map = parseUpiResponse(response);
      const s = (map['status'] || '').toLowerCase();

      if (s === 'success') status = 'success';
      else if (s === 'submitted') status = 'pending'; // bank pending; keep pending
      else if (s === 'failure' || s === 'failed') status = 'failed';
      else status = 'pending'; // unknown => pending

      upiTxnId = map['txnid'] || map['txn_id'] || map['txnId'];
      upiApprovalRefNo = map['approvalrefno'] || map['approval_ref_no'];
      upiTxnRef = map['txnref'] || map['tr'] || orderId;
    }

    // Update transaction
    txn.paymentStatus = status;
    txn.upi = {
      ...(txn.upi || {}),
      orderId: txn?.upi?.orderId || orderId,
      rawResponse: response || txn?.upi?.rawResponse,
      txnId: upiTxnId || txn?.upi?.txnId,
      approvalRefNo: upiApprovalRefNo || txn?.upi?.approvalRefNo,
      txnRef: upiTxnRef || txn?.upi?.txnRef
    };
    await txn.save();

    const payload = {
      message: status === 'success' ? 'Payment success' :
               status === 'failed'  ? 'Payment failed'  :
                                      'Payment pending',
      transaction: txn
    };
    return res.status(status === 'failed' ? 400 : 200).json(payload);
  } catch (err) {
    console.error('UPI VERIFY ERROR:', err);
    return res.status(500).json({ error: 'Payment verification failed' });
  }
});

/** ========= Reporting (unchanged logic) ========= **/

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

    // Lazy CSV (no external lib): simple header + rows
    const rows = [
      ['Time', 'Bill Amount', 'Discount %', 'Discounted Amount'],
      ...transactions.map(txn => ([
        moment(txn.createdAt).format('HH:mm'),
        txn.billAmount,
        txn.discountPercent,
        txn.discountedAmount
      ]))
    ];
    const csv = rows.map(r => r.map(x => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\n');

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
      upi: txn.upi ? {
        orderId: txn.upi.orderId,
        txnId: txn.upi.txnId,
        approvalRefNo: txn.upi.approvalRefNo,
        txnRef: txn.upi.txnRef
      } : undefined,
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

module.exports = router;
