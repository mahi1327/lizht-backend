// routes/paymentRoutes.js
const express = require('express');
const moment = require('moment');
const { v4: uuidv4 } = require('uuid');

const Store = require('../models/Store');
const Transaction = require('../models/Transaction');

const router = express.Router();

/* ======================= Helpers ======================= */

const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// keep to 2dp string
const twoDpStr = n => round2(n).toFixed(2);

// ASCII-only sanitizers (UPI guidelines)
const asciiClean = (s, max = 35) =>
  (String(s ?? '')
    .replace(/[^A-Za-z0-9 ._\-]/g, '')
    .slice(0, max)) || '';

const cleanPn = s => asciiClean(s, 50);  // Payee Name max ~50
const cleanTn = s => asciiClean(s, 35);  // Note (tn) ~35

// UPI transaction reference (<= 35, alnum/_ only)
const cleanTr = s =>
  (String(s ?? '')
    .replace(/[^A-Za-z0-9_]/g, '')
    .slice(0, 35)) || uuidv4().replace(/-/g, '').slice(0, 16);

// basic VPA validation (not perfect, but helpful)
const isValidVpa = vpa => /^[a-z0-9](?:[a-z0-9._-]{1,63})@[a-z]{2,64}$/i.test(String(vpa || '').trim());

// Compute discount server-side
function computeDiscount(store, bill) {
  const amount = Number(bill) || 0;
  if (!store) return { discount: 0, payable: amount };

  const pct = Number(store.discountPercent || 0);
  const flat = Number(store.flatDiscount || 0);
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

// Parse "k=v&k2=v2" → lowercased keys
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

/* ================== UPI Intent Flow ================== */

/**
 * POST /api/pay/initiate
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

    // Adjust if your model uses a different field name
    const storeVpaRaw = (store.vpa || store.upiVpa || '').trim().toLowerCase();
    if (!isValidVpa(storeVpaRaw)) {
      return res.status(400).json({ error: 'Store VPA not configured or invalid' });
    }

    const { discount, payable } = computeDiscount(store, billAmount);
    if (payable <= 0) {
      return res.status(400).json({ error: 'Invalid payable amount after discount' });
    }

    // Generate orderId and sanitize UPI params
    const orderId = cleanTr(uuidv4().replace(/-/g, '')); // use as tr
    const upiNote = cleanTn(note || `Lizht order ${orderId}`);
    const pn = cleanPn(store.name || 'Merchant');        // Payee name
    const pa = storeVpaRaw;                              // Payee VPA
    const am = twoDpStr(payable);                        // Amount string
    const tr = cleanTr(orderId);                         // txnRef
    const cu = 'INR';

    // Record transaction as pending
    const txn = await Transaction.create({
      storeId,
      userId,
      billAmount: round2(billAmount),
      discountPercent: Number(store.discountPercent || 0),
      discountedAmount: round2(payable),
      paymentStatus: 'pending',
      upi: {
        orderId: tr,      // keep same as tr
        vpa: pa,
        note: upiNote,
        currency: cu
      }
    });

    return res.status(200).json({
      message: 'UPI txn initiated',
      orderId: tr,                           // echo tr as orderId
      originalAmount: round2(billAmount),
      discountedAmount: round2(payable),
      currency: cu,
      store: store.name,
      transactionId: txn._id,
      upi: { pa, pn, am, tr, tn: upiNote, cu }
    });
  } catch (err) {
    console.error('UPI INITIATE ERROR:', err);
    return res.status(500).json({ error: 'Payment initiation failed' });
  }
});

/**
 * POST /api/pay/verify
 * Body: { orderId, transactionId, response, resultCode }
 * - resultCode: Android Activity result (RESULT_OK = -1, RESULT_CANCELED = 0)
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

    // Idempotent final states
    const current = String(txn.paymentStatus || '').toLowerCase();
    if (current === 'success' || current === 'failed') {
      return res.status(200).json({ message: 'Already finalized', transaction: txn });
    }

    // Interpret the UPI result
    let status = 'pending';
    let upiTxnId, upiApprovalRefNo, upiTxnRef;

    const rc = Number(resultCode);
    if (Number.isFinite(rc)) {
      if (rc === 0 && !response) {
        // RESULT_CANCELED and no payload → treat as failed/cancelled
        status = 'failed';
      }
      // RESULT_OK (-1) without response → treat as pending (some apps do this)
    }

    if (response) {
      const map = parseUpiResponse(response);
      const s = (map['status'] || '').toLowerCase();
      if (s === 'success') status = 'success';
      else if (s === 'submitted') status = 'pending';
      else if (s === 'failure' || s === 'failed') status = 'failed';
      else status = status; // keep previous decision

      upiTxnId = map['txnid'] || map['txn_id'] || map['txnid'] || map['txnId'];
      upiApprovalRefNo = map['approvalrefno'] || map['approval_ref_no'];
      upiTxnRef = map['txnref'] || map['tr'] || orderId;
    }

    // Update & save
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

/* ================== Reporting & Lists ================== */

/** GET /api/pay/daily-report/:storeId */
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
      totalCollected: round2(totalCollected),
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

/** GET /api/pay/daily-report/:storeId/csv */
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

    const rows = [
      ['Time', 'Bill Amount', 'Discount %', 'Discounted Amount'],
      ...transactions.map(txn => ([
        moment(txn.createdAt).format('HH:mm'),
        round2(txn.billAmount),
        Number(txn.discountPercent || 0),
        round2(txn.discountedAmount || 0)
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

/** GET /api/pay/transactions */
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

/** GET /api/pay/transactions/store/:storeId */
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
