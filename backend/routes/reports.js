const express = require('express');
const router = express.Router();
const db = require('../db');
const { getCitySqlCase } = require('../utils/cityNormalizer');

// ─── PNL MODULE: Named Constants (Rule 11 — No Magic Numbers) ───────────────
const EST_COURIER_PER_ORDER = 200;  // Rs per dispatched order (PostEx/Leopards standard est. rate)
const TAX_RATE = 0.04;              // 4% sales tax on delivered sale value
const PAYMENT_DIFF_THRESHOLD = 0.9;  // Min Rs difference to flag as unpaid/overdue payout (captures all + and - variances > 0.9 PKR)
const OVERDUE_REPLACEMENT_DAYS = 7; // Days after order_date before an uncleared 'replacement' tagged order highlights red in PNL
// ─────────────────────────────────────────────────────────────────────────────

router.get('/daily', (req, res) => {
  const { store_id, start_date, end_date } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id is required' });

  try {
    let whereClauses = ['store_id = ?'];
    const params = [Number(store_id)];

    if (start_date) {
      whereClauses.push('date(order_date) >= ?');
      params.push(start_date);
    }
    if (end_date) {
      whereClauses.push('date(order_date) <= ?');
      params.push(end_date);
    }

    const whereString = whereClauses.join(' AND ');

    // 1. Get all orders and their metrics grouped by day
    const ordersQuery = `
      SELECT 
        substr(order_date, 1, 10) as date_string,
        COUNT(id) as landed_orders,
        SUM(price) as total_sale,
        SUM(CASE WHEN LOWER(COALESCE(delivery_status, '')) = 'delivered' THEN price ELSE 0 END) as delivered_sale,
        -- 📊 PURE_CGS: Delivered product cost excluding packaging (COALESCE + MAX(0) prevents NULL/negative drops). Source: cost, packaging_cost, delivery_status
        SUM(CASE WHEN LOWER(COALESCE(delivery_status, '')) = 'delivered' THEN MAX(0, COALESCE(cost, 0) - COALESCE(packaging_cost, 0)) ELSE 0 END) as pure_cgs,
        SUM(CASE WHEN LOWER(COALESCE(delivery_status, '')) NOT IN ('pending', 'cancelled', 'booked') THEN COALESCE(packaging_cost, 0) ELSE 0 END) as total_packaging,
        SUM(CASE WHEN LOWER(COALESCE(delivery_status, '')) = 'delivered' THEN courier_fee ELSE 0 END) as delivered_courier_fee,
        SUM(courier_fee) as total_courier_fee,
        SUM(paid_amount) as payment_paid,
        
        -- Counts (100% Direct Mirror of Command Center ERP Status)
        SUM(CASE WHEN LOWER(COALESCE(delivery_status, '')) = 'cancelled' THEN 1 ELSE 0 END) as cancelations,
        SUM(CASE WHEN LOWER(COALESCE(delivery_status, '')) = 'pending' THEN 1 ELSE 0 END) as pending,
        SUM(CASE WHEN LOWER(COALESCE(delivery_status, '')) = 'booked' THEN 1 ELSE 0 END) as booked,
        SUM(CASE WHEN LOWER(COALESCE(delivery_status, '')) = 'delivered' THEN 1 ELSE 0 END) as delivered,
        SUM(CASE WHEN LOWER(COALESCE(delivery_status, '')) = 'return received' THEN 1 ELSE 0 END) as restock,
        SUM(CASE WHEN LOWER(COALESCE(delivery_status, '')) = 'returned' THEN 1 ELSE 0 END) as missing_parcel,
        SUM(CASE WHEN LOWER(COALESCE(delivery_status, '')) IN ('in transit', 'return in transit', 'return initiated', 'shipper advice', 'attempted', 'out for delivery', 'dispatched', 'shipped', 'refused', 'delivery under review', 'failed', 'rto', 'undelivered', 'reattempt requested') THEN 1 ELSE 0 END) as intransit,
        SUM(CASE WHEN LOWER(COALESCE(delivery_status, '')) IN ('in transit', 'return in transit', 'return initiated', 'shipper advice', 'attempted', 'out for delivery', 'dispatched', 'shipped', 'refused', 'delivery under review', 'failed', 'rto', 'undelivered', 'reattempt requested') THEN price ELSE 0 END) as cash_in_transit,
        SUM(CASE WHEN (tracking_number IS NULL OR TRIM(tracking_number) IN ('', '—')) AND LOWER(COALESCE(delivery_status, '')) != 'cancelled' THEN 1 ELSE 0 END) as without_tracking_id,
        SUM(CASE WHEN LOWER(COALESCE(delivery_status, '')) LIKE '%delivered%' AND ABS(COALESCE(price, 0) - COALESCE(paid_amount, 0)) > ${PAYMENT_DIFF_THRESHOLD} AND (payment_status IS NULL OR (payment_status != 'Payment Posted' AND payment_status != 'Refunded' AND payment_status != 'Returned')) THEN 1 ELSE 0 END) as delivered_payment_pending,
        SUM(CASE WHEN LOWER(COALESCE(delivery_status, '')) NOT IN ('cancelled', 'returned', 'return received', 'rto') AND (cost IS NULL OR cost = 0) AND items_count > 0 THEN 1 ELSE 0 END) as cost_gaps,
        SUM(CASE WHEN LOWER(COALESCE(delivery_status, '')) LIKE '%delivered%' AND ABS(COALESCE(price, 0) - COALESCE(paid_amount, 0)) > ${PAYMENT_DIFF_THRESHOLD} AND (payment_status IS NULL OR (payment_status != 'Payment Posted' AND payment_status != 'Refunded' AND payment_status != 'Returned')) THEN (COALESCE(price, 0) - COALESCE(paid_amount, 0)) ELSE 0 END) as unpaid_amount,
        SUM(CASE WHEN LOWER(COALESCE(delivery_status, '')) LIKE '%delivered%' AND ABS(COALESCE(price, 0) - COALESCE(paid_amount, 0)) > ${PAYMENT_DIFF_THRESHOLD} AND (payment_status IS NULL OR (payment_status != 'Payment Posted' AND payment_status != 'Refunded' AND payment_status != 'Returned')) AND (julianday('now') - julianday(datetime(COALESCE(status_date, order_date)))) > 10 THEN 1 ELSE 0 END) as overdue_payout_count,
        SUM(CASE WHEN (courier_fee IS NULL OR courier_fee < 1) AND LOWER(COALESCE(delivery_status, '')) NOT IN ('pending', 'cancelled') AND (tracking_number IS NOT NULL AND TRIM(tracking_number) NOT IN ('', '—')) THEN 1 ELSE 0 END) as zero_expense_count,
        COALESCE(SUM(CASE WHEN payment_status IN ('Paid', 'Payment Posted') OR (LOWER(COALESCE(delivery_status, '')) IN ('returned', 'return received') AND courier_fee > 0) THEN courier_fee ELSE 0 END), 0) as actual_courier_fees,
        COALESCE(SUM(CASE WHEN payment_status IN ('Paid', 'Payment Posted') OR (LOWER(COALESCE(delivery_status, '')) IN ('returned', 'return received') AND courier_fee > 0) THEN 1 ELSE 0 END), 0) as reconciled_count,
        SUM(CASE WHEN COALESCE(failed_attempts, 0) > 0 THEN 1 ELSE 0 END) as orders_with_failed_attempts,
        SUM(CASE WHEN LOWER(COALESCE(delivery_status, '')) = 'delivered' AND COALESCE(failed_attempts, 0) > 0 THEN 1 ELSE 0 END) as failed_but_delivered,
        -- 📊 SURPLUS_PAYOUT: Excess cash collected from non-delivered orders OR paid_amount > price + 0.9 on delivered orders. Source: paid_amount, price, delivery_status
        SUM(CASE WHEN COALESCE(paid_amount, 0) > ${PAYMENT_DIFF_THRESHOLD} AND (LOWER(COALESCE(delivery_status, '')) != 'delivered' OR (COALESCE(paid_amount, 0) - COALESCE(price, 0)) > ${PAYMENT_DIFF_THRESHOLD}) THEN (COALESCE(paid_amount, 0) - CASE WHEN LOWER(COALESCE(delivery_status, '')) = 'delivered' THEN COALESCE(price, 0) ELSE 0 END) ELSE 0 END) as surplus_payout,
        SUM(CASE WHEN COALESCE(paid_amount, 0) > ${PAYMENT_DIFF_THRESHOLD} AND (LOWER(COALESCE(delivery_status, '')) != 'delivered' OR (COALESCE(paid_amount, 0) - COALESCE(price, 0)) > ${PAYMENT_DIFF_THRESHOLD}) THEN 1 ELSE 0 END) as surplus_payout_count,
        SUM(CASE WHEN LOWER(COALESCE(tags, '')) LIKE '%prepaid%' THEN 1 ELSE 0 END) as prepaid_orders,
        SUM(CASE WHEN LOWER(COALESCE(tags, '')) LIKE '%claim%' THEN 1 ELSE 0 END) as claim_orders,
        SUM(CASE WHEN LOWER(COALESCE(tags, '')) LIKE '%low stock%' OR LOWER(COALESCE(tags, '')) LIKE '%low_stock%' THEN 1 ELSE 0 END) as low_stock_orders,
        -- 📊 REPLACEMENT_ORDERS: Active orders tagged 'replacement' awaiting return inventory verification. Source: tags
        SUM(CASE WHEN LOWER(COALESCE(tags, '')) LIKE '%replacement%' AND LOWER(COALESCE(tags, '')) NOT LIKE '%replacement-cleared%' AND LOWER(COALESCE(tags, '')) NOT LIKE '%replacement_cleared%' THEN 1 ELSE 0 END) as replacement_orders,
        -- 📊 OVERDUE_REPLACEMENT_ORDERS: Active 'replacement' orders older than OVERDUE_REPLACEMENT_DAYS without cleared tag. Source: tags, order_date, delivery_status
        SUM(CASE WHEN LOWER(COALESCE(tags, '')) LIKE '%replacement%' AND LOWER(COALESCE(tags, '')) NOT LIKE '%replacement-cleared%' AND LOWER(COALESCE(tags, '')) NOT LIKE '%replacement_cleared%' AND LOWER(COALESCE(delivery_status, '')) != 'cancelled' AND (julianday('now') - julianday(substr(order_date, 1, 10))) >= ${OVERDUE_REPLACEMENT_DAYS} THEN 1 ELSE 0 END) as overdue_replacement_orders,
        SUM(CASE WHEN LOWER(COALESCE(tags, '')) LIKE '%whatsapp%' AND LOWER(COALESCE(tags, '')) NOT LIKE '%whatsapp%funnel%' THEN 1 ELSE 0 END) as whatsapp_orders,
        SUM(CASE WHEN LOWER(COALESCE(tags, '')) LIKE '%whatsapp%' AND LOWER(COALESCE(tags, '')) NOT LIKE '%whatsapp%funnel%' THEN price ELSE 0 END) as whatsapp_total_sale,
        SUM(CASE WHEN LOWER(COALESCE(tags, '')) LIKE '%whatsapp%' AND LOWER(COALESCE(tags, '')) NOT LIKE '%whatsapp%funnel%' AND LOWER(COALESCE(delivery_status, '')) = 'delivered' THEN 1 ELSE 0 END) as whatsapp_delivered,
        SUM(CASE WHEN LOWER(COALESCE(tags, '')) LIKE '%whatsapp%' AND LOWER(COALESCE(tags, '')) NOT LIKE '%whatsapp%funnel%' AND LOWER(COALESCE(delivery_status, '')) IN ('returned', 'return received') THEN 1 ELSE 0 END) as whatsapp_returned,
        SUM(CASE WHEN LOWER(COALESCE(tags, '')) LIKE '%whatsapp%' AND LOWER(COALESCE(tags, '')) NOT LIKE '%whatsapp%funnel%' AND LOWER(COALESCE(delivery_status, '')) = 'delivered' THEN price ELSE 0 END) as whatsapp_delivered_sale,
        SUM(CASE WHEN LOWER(COALESCE(tags, '')) LIKE '%whatsapp%' AND LOWER(COALESCE(tags, '')) NOT LIKE '%whatsapp%funnel%' AND LOWER(COALESCE(delivery_status, '')) = 'delivered' THEN MAX(0, COALESCE(cost, 0) - COALESCE(packaging_cost, 0)) ELSE 0 END) as whatsapp_pure_cgs,
        SUM(CASE WHEN LOWER(COALESCE(tags, '')) LIKE '%whatsapp%' AND LOWER(COALESCE(tags, '')) NOT LIKE '%whatsapp%funnel%' AND LOWER(COALESCE(delivery_status, '')) NOT IN ('pending', 'cancelled', 'booked') THEN COALESCE(packaging_cost, 0) ELSE 0 END) as whatsapp_packaging,
        SUM(CASE WHEN LOWER(COALESCE(tags, '')) LIKE '%whatsapp%' AND LOWER(COALESCE(tags, '')) NOT LIKE '%whatsapp%funnel%' AND LOWER(COALESCE(delivery_status, '')) NOT IN ('pending', 'cancelled', 'booked') THEN (CASE WHEN COALESCE(courier_fee, 0) > 0 THEN courier_fee ELSE ${EST_COURIER_PER_ORDER} END) ELSE 0 END) as whatsapp_courier
      FROM orders
      WHERE ${whereString}
      GROUP BY substr(order_date, 1, 10)
    `;
    const dailyOrders = db.prepare(ordersQuery).all(...params);

    // 2. Get manual metrics & itemized expenses
    let metricsQuery = `
      SELECT date_string, marketing_spend, tiktok_marketing, actual_exp, diff_correction
      FROM daily_metrics
      WHERE store_id = ?
    `;
    const metricsParams = [Number(store_id)];
    if (start_date) {
      metricsQuery += ' AND date_string >= ?';
      metricsParams.push(start_date);
    }
    if (end_date) {
      metricsQuery += ' AND date_string <= ?';
      metricsParams.push(end_date);
    }
    const metrics = db.prepare(metricsQuery).all(...metricsParams);

    const manualExpRows = db.prepare(`
      SELECT expense_date, amount, frequency
      FROM manual_expenses
      WHERE store_id = ?
    `).all(Number(store_id));

    const manualExpMap = {};
    manualExpRows.forEach(e => {
      const amt = parseFloat(e.amount) || 0;
      if (e.frequency === 'monthly') {
        const yearMonth = (e.expense_date || '').substring(0, 7);
        const [yr, mo] = yearMonth.split('-').map(Number);
        const daysInMonth = (yr && mo) ? new Date(yr, mo, 0).getDate() : 30;
        manualExpMap[`monthly_${yearMonth}`] = (manualExpMap[`monthly_${yearMonth}`] || 0) + (amt / daysInMonth);
      } else {
        manualExpMap[e.expense_date] = (manualExpMap[e.expense_date] || 0) + amt;
      }
    });

    // Map the supplemental data
    const metricsMap = {};
    metrics.forEach(m => metricsMap[m.date_string] = m);

    // Calculate final rows
    const results = dailyOrders.map(day => {
      const dateStr = day.date_string;
      const m = metricsMap[dateStr] || { marketing_spend: 0, tiktok_marketing: 0, actual_exp: 0, diff_correction: 0 };

      const yearMonth = dateStr.substring(0, 7);
      const manualExpBase = m.actual_exp || 0;
      const itemizedExp = (manualExpMap[dateStr] || 0) + (manualExpMap[`monthly_${yearMonth}`] || 0);
      // 📊 ACTUAL_EXP: Combined daily_metrics manual adjustment + itemized/pro-rata manual_expenses. Source: manualExpBase, itemizedExp
      const actualExp = manualExpBase + itemizedExp;

      const landedOrders = day.landed_orders || 0;
      const cancelations = day.cancelations || 0;
      const pending = day.pending || 0;
      const booked = day.booked || 0;
      
      // Calculate true dispatches (exclude pre-transit statuses)
      const totalDispatched = landedOrders - cancelations - pending - booked;

      const deliveredSale = day.delivered_sale || 0;
      const totalSale = day.total_sale || 0;
      const pureCgs = day.pure_cgs || 0;
      const sunkPackaging = day.total_packaging || 0;
      const paymentPaid = day.payment_paid || 0;

      const marketingSpend = m.marketing_spend || 0;
      const tiktokMarketing = m.tiktok_marketing || 0;
      const diffCorrection = m.diff_correction || 0;
      const totalMarketing = marketingSpend + tiktokMarketing;

      // Derived Metrics
      const delivered = day.delivered || 0;
      const aov = delivered > 0 ? (deliveredSale / delivered) : 0;
      const cgsPercent = deliveredSale > 0 ? ((pureCgs + sunkPackaging) / deliveredSale) * 100 : 0;
      // 📊 TAX_PAID: 4% sales tax on delivered sale. Source: deliveredSale
      const taxPaid = deliveredSale * TAX_RATE;
      const netSales = deliveredSale - taxPaid;

      // 📊 GROSS_PROFIT: Revenue after product cost + packaging. Source: deliveredSale, pureCgs, sunkPackaging
      const grossProfit = deliveredSale - pureCgs - sunkPackaging;
      const marPercent = deliveredSale > 0 ? (totalMarketing / deliveredSale) * 100 : 0;

      // 📊 COURIER LOGIC — 3 courier fee variants:
      //   estCourierFee    = totalDispatched * EST_COURIER_PER_ORDER (100% estimated, no reconciliation)
      //   actualCourierFee = Only orders with 'Paid'/'Payment Posted' status (reconciled courier fees)
      //   hybridCourierFee = actualCourierFee + (unreconciledDispatched * EST_COURIER_PER_ORDER)
      //                      Best estimate: uses real fees where available, estimated elsewhere
      const estCourierFee = (totalDispatched || 0) * EST_COURIER_PER_ORDER;
      const actualCourierFee = day.actual_courier_fees || 0;
      const reconciledCount = day.reconciled_count || 0;
      const courierDiff = actualCourierFee - (reconciledCount * EST_COURIER_PER_ORDER);
      const unreconciledDispatched = Math.max(0, totalDispatched - reconciledCount);
      const hybridCourierFee = actualCourierFee + (unreconciledDispatched * EST_COURIER_PER_ORDER);

      // 📊 FINAL_PNL: Estimated net profit using delivered sale + hybrid courier.
      //    Formula: Gross Profit - Ad Spend - Hybrid Courier - Manual Expenses
      //    Source: grossProfit, totalMarketing, hybridCourierFee, actualExp
      const finalPnl = grossProfit - totalMarketing - hybridCourierFee - actualExp;

      // 📊 ACTUAL_PNL (CASH): Real cash profit using bank payouts + actual reconciled courier fees.
      //    Formula: (Payouts Received - CGS) - Ad Spend - Actual Courier - Manual Expenses
      //    Source: paymentPaid, pureCgs, sunkPackaging, totalMarketing, actualCourierFee, actualExp
      //    ⚠️  Uses actualCourierFee (NOT hybridCourierFee) — reflects real cash out only
      const actualGrossProfit = paymentPaid - pureCgs - sunkPackaging;
      const actualPnl = actualGrossProfit - totalMarketing - actualCourierFee - actualExp;
      
      const delPercent = totalDispatched > 0 ? (delivered / totalDispatched) * 100 : 0;
      const roasMeta = totalMarketing > 0 ? (totalSale / totalMarketing) : 0;
      const deliveredRoas = totalMarketing > 0 ? (deliveredSale / totalMarketing) : 0;
      
      const ordersWithFailedAttempts = day.orders_with_failed_attempts || 0;
      const failedButDelivered = day.failed_but_delivered || 0;
      const ndrRecoveryRate = ordersWithFailedAttempts > 0 ? (failedButDelivered / ordersWithFailedAttempts) * 100 : 0;

      const cpaAvg = landedOrders > 0 ? (totalMarketing / landedOrders) : 0;
      
      const netOrders = landedOrders - cancelations;
      const netCpaAvg = netOrders > 0 ? (totalMarketing / netOrders) : 0;
      
      const canPercent = landedOrders > 0 ? (cancelations / landedOrders) * 100 : 0;
      const disPercent = landedOrders > 0 ? (totalDispatched / landedOrders) * 100 : 0;

      return {
        date: dateStr,
        aov,
        totalSale,
        deliveredSale,
        cgs: pureCgs + sunkPackaging,
        pureCgs,
        sunkPackaging,
        cgsPercent,
        netSales,
        taxPaid,
        grossProfit,
        marPercent,
        marketingSpend,
        tiktokMarketing,
        estCourier: hybridCourierFee,
        actualCourier: actualCourierFee,
        reconciledCount,
        courierDiff: courierDiff,
        hybridCourier: hybridCourierFee,
        actualExp,
        manualExpBase,
        itemizedExp,
        pnl: finalPnl,
        actualPnl,
        delPercent,
        roasMeta,
        deliveredRoas,
        ndrRecoveryRate,
        cpaAvg,
        netCpaAvg,
        landedOrders,
        cancelations,
        canPercent,
        pending,
        booked,
        totalDispatched,
        disPercent,
        delivered,
        restock: day.restock || 0,
        missingParcel: day.missing_parcel || 0,
        intransit: day.intransit || 0,
        mathCounter: (landedOrders || 0) - (cancelations + pending + booked + (day.delivered || 0) + (day.restock || 0) + (day.missing_parcel || 0)),
        cashInTransit: day.cash_in_transit || 0,
        withoutTrackingId: day.without_tracking_id || 0,
        paymentPaid,
        diffCorrection,
        deliveredPaymentPending: day.delivered_payment_pending || 0,
        costGaps: day.cost_gaps || 0,
        unpaidAmount: day.unpaid_amount || 0,
        overduePayoutCount: day.overdue_payout_count || 0,
        zeroExpenseCount: day.zero_expense_count || 0,
        ordersWithFailedAttempts: day.orders_with_failed_attempts || 0,
        failedButDelivered: day.failed_but_delivered || 0,
        prepaidOrders: day.prepaid_orders || 0,
        // 📊 PREPAID_PCT: Percentage of dispatched orders that are prepaid. Source: day.prepaid_orders, totalDispatched
        prepaidPercent: totalDispatched > 0 ? ((day.prepaid_orders || 0) / totalDispatched) * 100 : 0,
        claimOrders: day.claim_orders || 0,
        // 📊 LOW_STOCK_ORDERS: Total orders tagged with 'low stock' due to inventory shortage. Source: day.low_stock_orders
        lowStockOrders: day.low_stock_orders || 0,
        // 📊 REPLACEMENT_ORDERS: Active orders tagged 'replacement' awaiting return inventory verification. Source: day.replacement_orders
        replacementOrders: day.replacement_orders || 0,
        // 📊 OVERDUE_REPLACEMENT_ORDERS: Active 'replacement' orders 7+ days old not yet cleared. Source: day.overdue_replacement_orders
        overdueReplacementOrders: day.overdue_replacement_orders || 0,
        whatsappOrders: day.whatsapp_orders || 0,
        whatsappTotalSale: day.whatsapp_total_sale || 0,
        // 📊 WHATSAPP_PCT: Percentage of total dispatched orders that are WhatsApp-tagged. Source: day.whatsapp_orders, totalDispatched
        whatsappPercent: totalDispatched > 0 ? ((day.whatsapp_orders || 0) / totalDispatched) * 100 : 0,
        whatsappDelivered: day.whatsapp_delivered || 0,
        whatsappReturned: day.whatsapp_returned || 0,
        // 📊 WHATSAPP_DEL_PCT: Delivery percentage of WhatsApp-tagged orders. Source: day.whatsapp_delivered, day.whatsapp_orders
        whatsappDelPercent: (day.whatsapp_orders || 0) > 0 ? ((day.whatsapp_delivered || 0) / day.whatsapp_orders) * 100 : 0,
        // 📊 WHATSAPP_RET_PCT: Return percentage of WhatsApp-tagged orders. Source: day.whatsapp_returned, day.whatsapp_orders
        whatsappRetPercent: (day.whatsapp_orders || 0) > 0 ? ((day.whatsapp_returned || 0) / day.whatsapp_orders) * 100 : 0,
        whatsappDeliveredSale: day.whatsapp_delivered_sale || 0,
        // 📊 WHATSAPP_AOV: Average Order Value of delivered WhatsApp orders. Source: day.whatsapp_delivered_sale, day.whatsapp_delivered
        whatsappAov: (day.whatsapp_delivered || 0) > 0 ? ((day.whatsapp_delivered_sale || 0) / day.whatsapp_delivered) : 0,
        whatsappCgs: (day.whatsapp_pure_cgs || 0) + (day.whatsapp_packaging || 0),
        // 📊 WHATSAPP_AVG_CGS: Average CGS per delivered WhatsApp order. Source: whatsappCgs, day.whatsapp_delivered
        whatsappAvgCgs: (day.whatsapp_delivered || 0) > 0 ? (((day.whatsapp_pure_cgs || 0) + (day.whatsapp_packaging || 0)) / day.whatsapp_delivered) : 0,
        whatsappCourier: day.whatsapp_courier || 0,
        // 📊 WHATSAPP_AVG_COURIER: Average courier fee per delivered WhatsApp order (includes return parcel load). Source: day.whatsapp_courier, day.whatsapp_delivered
        whatsappAvgCourier: (day.whatsapp_delivered || 0) > 0 ? ((day.whatsapp_courier || 0) / day.whatsapp_delivered) : 0,
        surplusPayout: day.surplus_payout || 0,
        surplusPayoutCount: day.surplus_payout_count || 0
      };
    });

    // 4. BACKFILL MISSING DATES (spans orders + daily_metrics + daily manual_expenses, UTC-safe against DST drift)
    const backfilledResults = [];
    const candidateDates = new Set(results.map(r => r.date).filter(Boolean));
    metrics.forEach(m => {
      if (m.date_string && ((m.marketing_spend || 0) !== 0 || (m.tiktok_marketing || 0) !== 0 || (m.actual_exp || 0) !== 0 || (m.diff_correction || 0) !== 0)) {
        candidateDates.add(m.date_string);
      }
    });
    manualExpRows.forEach(e => {
      if (e.frequency !== 'monthly' && e.expense_date && (!start_date || e.expense_date >= start_date) && (!end_date || e.expense_date <= end_date)) {
        candidateDates.add(e.expense_date);
      }
    });

    if (candidateDates.size > 0) {
      const sortedDates = Array.from(candidateDates).sort((a, b) => a.localeCompare(b));
      const firstDate = new Date(`${sortedDates[0]}T00:00:00Z`);
      const lastDate = new Date(`${sortedDates[sortedDates.length - 1]}T00:00:00Z`);

      const resultMap = {};
      results.forEach(r => { resultMap[r.date] = r; });

      const curr = new Date(firstDate.getTime());
      while (curr <= lastDate) {
        const dStr = curr.toISOString().split('T')[0];
        if (resultMap[dStr]) {
          backfilledResults.push(resultMap[dStr]);
        } else {
          // Create zeroed backfill row with 100% live-row schema parity (Rule 11) + itemized/pro-rata manual expenses
          const m = metricsMap[dStr] || { marketing_spend: 0, tiktok_marketing: 0, actual_exp: 0, diff_correction: 0 };
          const marketingSpend = m.marketing_spend || 0;
          const tiktokMarketing = m.tiktok_marketing || 0;
          const totalMarketing = marketingSpend + tiktokMarketing;
          const ym = dStr.substring(0, 7);
          const manualExpBase = m.actual_exp || 0;
          const itemizedExp = (manualExpMap[dStr] || 0) + (manualExpMap[`monthly_${ym}`] || 0);
          const actualExp = manualExpBase + itemizedExp;

          backfilledResults.push({
            date: dStr, aov: 0, totalSale: 0, deliveredSale: 0, cgs: 0, pureCgs: 0, sunkPackaging: 0, cgsPercent: 0, netSales: 0, taxPaid: 0, grossProfit: 0,
            marPercent: 0, marketingSpend, tiktokMarketing, estCourier: 0, actualCourier: 0, reconciledCount: 0, courierDiff: 0,
            hybridCourier: 0, actualExp, manualExpBase, itemizedExp, pnl: -(totalMarketing + actualExp),
            actualPnl: -(totalMarketing + actualExp),
            delPercent: 0, roasMeta: 0, deliveredRoas: 0, ndrRecoveryRate: 0, cpaAvg: 0, netCpaAvg: 0,
            landedOrders: 0, cancelations: 0, canPercent: 0,
            pending: 0, booked: 0, totalDispatched: 0, disPercent: 0, delivered: 0, restock: 0, missingParcel: 0,
            intransit: 0, mathCounter: 0, cashInTransit: 0, withoutTrackingId: 0, paymentPaid: 0, diffCorrection: m.diff_correction || 0,
            deliveredPaymentPending: 0, costGaps: 0, unpaidAmount: 0, overduePayoutCount: 0, zeroExpenseCount: 0,
            ordersWithFailedAttempts: 0, failedButDelivered: 0,
            prepaidOrders: 0, prepaidPercent: 0, claimOrders: 0, lowStockOrders: 0, replacementOrders: 0, overdueReplacementOrders: 0,
            whatsappOrders: 0, whatsappTotalSale: 0, whatsappPercent: 0, whatsappDelivered: 0, whatsappReturned: 0, whatsappDelPercent: 0, whatsappRetPercent: 0,
            whatsappDeliveredSale: 0, whatsappAov: 0, whatsappCgs: 0, whatsappAvgCgs: 0, whatsappCourier: 0, whatsappAvgCourier: 0,
            surplusPayout: 0, surplusPayoutCount: 0
          });
        }
        curr.setUTCDate(curr.getUTCDate() + 1);
      }
    }

    backfilledResults.sort((a, b) => b.date.localeCompare(a.date));
    res.json(backfilledResults);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/metrics', (req, res) => {
  const { store_id, date, marketing_spend, tiktok_marketing, actual_exp, diff_correction } = req.body;
  if (!store_id || !date) return res.status(400).json({ error: 'store_id and date required' });

  try {
    const check = db.prepare('SELECT id FROM daily_metrics WHERE store_id = ? AND date_string = ?').get(store_id, date);
    
    if (check) {
      db.prepare(`
        UPDATE daily_metrics 
        SET marketing_spend = ?, tiktok_marketing = ?, actual_exp = ?, diff_correction = ?
        WHERE store_id = ? AND date_string = ?
      `).run(marketing_spend || 0, tiktok_marketing || 0, actual_exp || 0, diff_correction || 0, store_id, date);
    } else {
      db.prepare(`
        INSERT INTO daily_metrics (store_id, date_string, marketing_spend, tiktok_marketing, actual_exp, diff_correction)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(store_id, date, marketing_spend || 0, tiktok_marketing || 0, actual_exp || 0, diff_correction || 0);
    }
    
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/bulk-metrics', (req, res) => {
  const { store_id, metric_field, updates } = req.body;
  if (!store_id || !metric_field || !updates || !Array.isArray(updates)) {
    return res.status(400).json({ error: 'store_id, metric_field, and updates array required' });
  }

  // Validate metric_field to prevent SQL injection
  const allowedFields = ['marketing_spend', 'tiktok_marketing', 'actual_exp', 'diff_correction'];
  if (!allowedFields.includes(metric_field)) {
    return res.status(400).json({ error: 'Invalid metric field' });
  }

  try {
    const updateStmt = db.prepare(`
      UPDATE daily_metrics 
      SET ${metric_field} = ? 
      WHERE store_id = ? AND date_string = ?
    `);
    const insertStmt = db.prepare(`
      INSERT INTO daily_metrics (store_id, date_string, ${metric_field})
      VALUES (?, ?, ?)
    `);
    const checkStmt = db.prepare('SELECT id FROM daily_metrics WHERE store_id = ? AND date_string = ?');

    db.exec('BEGIN TRANSACTION');
    
    for (const update of updates) {
      const { date, value } = update;
      const numValue = parseFloat(value) || 0;
      const check = checkStmt.get(store_id, date);
      
      if (check) {
        updateStmt.run(numValue, store_id, date);
      } else {
        insertStmt.run(store_id, date, numValue);
      }
    }

    db.exec('COMMIT');
    res.json({ success: true, count: updates.length });
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch(e) {}
    res.status(500).json({ error: err.message });
  }
});

router.get('/courier-comparison', (req, res) => {
  const { store_id, startDate, endDate } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });

  let dateFilter = '';
  const queryParams = [Number(store_id)];
  if (startDate && endDate) {
    dateFilter = 'AND date(order_date) BETWEEN ? AND ?';
    queryParams.push(String(startDate), String(endDate));
  }

  try {
    const query = `
      SELECT 
        CASE 
          WHEN UPPER(courier) LIKE '%POSTEX%' OR UPPER(courier) LIKE '%POST EX%' THEN 'PostEx'
          WHEN UPPER(courier) LIKE '%LCS%' OR UPPER(courier) LIKE '%LEOPARD%' THEN 'Leopards'
          WHEN UPPER(courier) LIKE '%TCS%' THEN 'TCS'
          WHEN UPPER(courier) LIKE '%INSTA%' OR UPPER(courier) LIKE '%INSTAWORLD%' OR UPPER(courier) LIKE '%ILOGISTIC%' THEN 'InstaLogistics'
          WHEN courier GLOB '*[0-9]*' AND length(TRIM(courier)) < 6 THEN 'PostEx'
          WHEN courier IS NULL OR TRIM(courier) = '' THEN 'PostEx'
          ELSE TRIM(courier)
        END as courier_name,
        COUNT(id) as total_orders,
        SUM(CASE WHEN delivery_status = 'Delivered' THEN 1 ELSE 0 END) as delivered,
        SUM(CASE WHEN delivery_status = 'Delivered' AND COALESCE(failed_attempts, 0) = 0 THEN 1 ELSE 0 END) as first_attempt_delivered,
        SUM(CASE WHEN delivery_status = 'Delivered' AND COALESCE(failed_attempts, 0) > 0 THEN 1 ELSE 0 END) as multiple_attempt_delivered,
        SUM(CASE WHEN delivery_status IN ('Returned', 'Return Received') THEN 1 ELSE 0 END) as returned,
        SUM(CASE WHEN LOWER(delivery_status) IN ('shipped', 'out for delivery', 'in transit', 'attempted', 'shipper advice', 'return initiated', 'return in transit', 'reattempt requested', 'undelivered', 'dispatched', 'refused', 'delivery under review', 'failed', 'rto') THEN 1 ELSE 0 END) as in_transit,
        AVG(price) as avg_price,
        AVG(courier_fee) as avg_fee,
        AVG(CASE WHEN delivery_status = 'Delivered' AND status_date IS NOT NULL AND order_date IS NOT NULL 
            THEN (julianday(status_date) - julianday(order_date)) ELSE NULL END) as avg_days_to_deliver
      FROM orders
      WHERE store_id = ? AND tracking_number IS NOT NULL AND tracking_number != ''
        ${dateFilter}
      GROUP BY courier_name
    `;
    const results = db.prepare(query).all(...queryParams);

    // City-wise success rate per courier
    const cityCase = getCitySqlCase();
    const cityQuery = `
      SELECT 
        ${cityCase} as city,
        CASE 
          WHEN UPPER(courier) LIKE '%POSTEX%' OR UPPER(courier) LIKE '%POST EX%' THEN 'PostEx'
          WHEN UPPER(courier) LIKE '%LCS%' OR UPPER(courier) LIKE '%LEOPARD%' THEN 'Leopards'
          WHEN UPPER(courier) LIKE '%TCS%' THEN 'TCS'
          WHEN UPPER(courier) LIKE '%INSTA%' OR UPPER(courier) LIKE '%INSTAWORLD%' OR UPPER(courier) LIKE '%ILOGISTIC%' THEN 'InstaLogistics'
          WHEN courier GLOB '*[0-9]*' AND length(TRIM(courier)) < 6 THEN 'PostEx'
          WHEN courier IS NULL OR TRIM(courier) = '' THEN 'PostEx'
          ELSE TRIM(courier)
        END as courier_name,
        COUNT(id) as total,
        SUM(CASE WHEN delivery_status = 'Delivered' THEN 1 ELSE 0 END) as delivered
      FROM orders
      WHERE store_id = ? AND tracking_number IS NOT NULL AND tracking_number != ''
        AND city IS NOT NULL AND city != ''
        ${dateFilter}
      GROUP BY 1, 2
      HAVING total >= 3
    `;
    const cityResults = db.prepare(cityQuery).all(...queryParams);

    res.json({ comparison: results, cities: cityResults });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/reports/logistics-intelligence - Comprehensive offline courier auditing (10 metrics)
router.get('/logistics-intelligence', (req, res) => {
  const { store_id, startDate, endDate } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id required' });

  const courierCase = `
    CASE 
      WHEN (tracking_number IS NULL OR TRIM(tracking_number) = '' OR tracking_number = '—') THEN 'Unassigned'
      WHEN UPPER(courier) LIKE '%POSTEX%' OR UPPER(courier) LIKE '%POST EX%' THEN 'PostEx'
      WHEN UPPER(courier) LIKE '%LCS%' OR UPPER(courier) LIKE '%LEOPARD%' THEN 'Leopards'
      WHEN UPPER(courier) LIKE '%TCS%' THEN 'TCS'
      WHEN UPPER(courier) LIKE '%INSTA%' OR UPPER(courier) LIKE '%INSTAWORLD%' OR UPPER(courier) LIKE '%INSTA WORLD%' OR UPPER(courier) LIKE '%ILOGISTIC%' THEN 'InstaLogistics'
      WHEN courier GLOB '*[0-9]*' AND length(TRIM(courier)) < 6 THEN 'PostEx'
      WHEN courier IS NULL OR TRIM(courier) = '' THEN 'PostEx'
      ELSE TRIM(courier)
    END
  `;
  const cityCase = getCitySqlCase();

  let dateFilter = '';
  const baseParams = [Number(store_id)];
  if (startDate && endDate) {
    dateFilter = `AND date(order_date) BETWEEN ? AND ?`;
    baseParams.push(startDate, endDate);
  }

  try {
    // ── 1. Cost-Per-Delivery by Courier ──────────────────────────────────────
    const costPerDelivery = db.prepare(`
      SELECT 
        ${courierCase} as courier_name,
        COUNT(*) as total_orders,
        SUM(CASE WHEN delivery_status = 'Delivered' THEN 1 ELSE 0 END) as delivered,
        SUM(CASE WHEN delivery_status IN ('Returned', 'Return Received', 'Return Initiated', 'Refused', 'Cancelled') THEN 1 ELSE 0 END) as returned,
        ROUND(AVG(CASE WHEN delivery_status = 'Delivered' THEN courier_fee ELSE NULL END), 0) as avg_fee_delivered,
        ROUND(AVG(courier_fee), 0) as avg_fee_all,
        SUM(courier_fee) as total_fee_paid
      FROM orders
      WHERE store_id = ? AND courier_fee > 0 AND tracking_number IS NOT NULL AND tracking_number != '' ${dateFilter}
      GROUP BY courier_name
      HAVING total_orders >= 3
      ORDER BY total_orders DESC
    `).all(...baseParams);

    // ── 2. Revenue Leaked via Returns ─────────────────────────────────────────
    const returnLoss = db.prepare(`
      SELECT
        ${courierCase} as courier_name,
        SUM(CASE WHEN delivery_status IN ('Returned', 'Return Received', 'Return Initiated', 'Refused', 'Cancelled') THEN 1 ELSE 0 END) as return_count,
        ROUND(SUM(CASE WHEN delivery_status IN ('Returned', 'Return Received', 'Return Initiated', 'Refused', 'Cancelled') THEN price ELSE 0 END), 0) as lost_revenue,
        ROUND(SUM(CASE WHEN delivery_status IN ('Returned', 'Return Received', 'Return Initiated', 'Refused', 'Cancelled') THEN courier_fee ELSE 0 END), 0) as return_shipping_cost,
        ROUND(SUM(CASE WHEN delivery_status IN ('Returned', 'Return Received', 'Return Initiated', 'Refused', 'Cancelled') THEN cost ELSE 0 END), 0) as inventory_cost_at_risk
      FROM orders
      WHERE store_id = ? AND tracking_number IS NOT NULL AND tracking_number != '' ${dateFilter}
      GROUP BY courier_name
      HAVING return_count > 0
      ORDER BY lost_revenue DESC
    `).all(...baseParams);

    const profitByCourier = db.prepare(`
      SELECT
        ${courierCase} as courier_name,
        COUNT(id) as total_landed,
        SUM(CASE WHEN COALESCE(delivery_status, '') IN ('Pending', 'Confirmed', 'Booked', 'Picked Up', 'Unassigned', '') THEN 1 ELSE 0 END) as booked,
        SUM(CASE WHEN delivery_status IN ('Shipped', 'In Transit', 'Out for Delivery', 'Attempted', 'Shipper Advice', 'Undelivered') THEN 1 ELSE 0 END) as intransit,
        SUM(CASE WHEN delivery_status = 'Delivered' THEN 1 ELSE 0 END) as delivered,
        SUM(CASE WHEN delivery_status IN ('Returned', 'Return Received', 'Return Initiated', 'Refused') THEN 1 ELSE 0 END) as returned,
        SUM(CASE WHEN delivery_status = 'Cancelled' THEN 1 ELSE 0 END) as cancelled,
        ROUND(SUM(CASE WHEN delivery_status = 'Delivered' THEN price ELSE 0 END), 0) as revenue,
        ROUND(SUM(CASE WHEN delivery_status = 'Delivered' THEN cost ELSE 0 END), 0) as cogs,
        ROUND(SUM(CASE WHEN delivery_status = 'Delivered' THEN courier_fee ELSE 0 END), 0) as courier_cost,
        ROUND(SUM(CASE WHEN delivery_status = 'Delivered' THEN (price - cost - courier_fee) ELSE 0 END), 0) as net_profit,
        ROUND(AVG(CASE WHEN delivery_status = 'Delivered' THEN (price - cost - courier_fee) ELSE NULL END), 0) as avg_profit_per_order,
        ROUND(AVG(CASE WHEN delivery_status = 'Delivered' THEN courier_fee ELSE NULL END), 0) as avg_delivery_cost,
        ROUND(AVG(CASE WHEN delivery_status IN ('Returned', 'Return Received', 'Return Initiated', 'Refused') THEN courier_fee ELSE NULL END), 0) as avg_return_cost
      FROM orders
      WHERE store_id = ? ${dateFilter}
      GROUP BY courier_name
      ORDER BY net_profit DESC
    `).all(...baseParams);

    // ── 4. Dead Zone Cities (delivery rate < 50%, min 5 orders) ─────────────
    const deadZoneCities = db.prepare(`
      SELECT
        ${cityCase} as city,
        ${courierCase} as courier_name,
        COUNT(*) as total_orders,
        SUM(CASE WHEN delivery_status = 'Delivered' THEN 1 ELSE 0 END) as delivered,
        SUM(CASE WHEN delivery_status IN ('Returned', 'Return Received', 'Return Initiated', 'Refused', 'Cancelled') THEN 1 ELSE 0 END) as returned,
        ROUND(100.0 * SUM(CASE WHEN delivery_status = 'Delivered' THEN 1 ELSE 0 END) / COUNT(*), 1) as delivery_rate
      FROM orders
      WHERE store_id = ? AND city IS NOT NULL AND city != '' 
        AND tracking_number IS NOT NULL AND tracking_number != '' ${dateFilter}
      GROUP BY 1, 2
      HAVING total_orders >= 5 AND delivery_rate < 50
      ORDER BY delivery_rate ASC
      LIMIT 20
    `).all(...baseParams);

    // ── 5. Pending Cost Exposure ──────────────────────────────────────────────
    const pendingExposure = db.prepare(`
      SELECT
        ${courierCase} as courier_name,
        SUM(CASE WHEN delivery_status IN ('Pending', 'Confirmed', 'Booked', 'Picked Up', 'Unassigned', 'Shipped', 'In Transit', 'Out for Delivery', 'Attempted', 'Shipper Advice', 'Undelivered') THEN 1 ELSE 0 END) as in_transit_count,
        ROUND(SUM(CASE WHEN delivery_status IN ('Pending', 'Confirmed', 'Booked', 'Picked Up', 'Unassigned', 'Shipped', 'In Transit', 'Out for Delivery', 'Attempted', 'Shipper Advice', 'Undelivered') THEN COALESCE(courier_fee, 0) ELSE 0 END), 0) as actual_committed_fee,
        ROUND(SUM(CASE WHEN delivery_status IN ('Pending', 'Confirmed', 'Booked', 'Picked Up', 'Unassigned', 'Shipped', 'In Transit', 'Out for Delivery', 'Attempted', 'Shipper Advice', 'Undelivered') THEN price ELSE 0 END), 0) as cod_at_risk
      FROM orders
      WHERE store_id = ? AND tracking_number IS NOT NULL AND tracking_number != ''
      GROUP BY courier_name
      HAVING in_transit_count > 0
      ORDER BY cod_at_risk DESC
    `).all(Number(store_id));

    // ── 6. Weekly Trend: Delivery Rate by Courier (last 12 weeks) ────────────
    const twelveWeeksAgo = new Date();
    twelveWeeksAgo.setDate(twelveWeeksAgo.getDate() - 84);
    const weeklyTrend = db.prepare(`
      SELECT
        ${courierCase} as courier_name,
        CAST((julianday(order_date) - julianday('2024-01-01')) / 7 AS INTEGER) as week_num,
        MIN(order_date) as week_start,
        COUNT(*) as total_orders,
        SUM(CASE WHEN delivery_status = 'Delivered' THEN 1 ELSE 0 END) as delivered,
        ROUND(100.0 * SUM(CASE WHEN delivery_status = 'Delivered' THEN 1 ELSE 0 END) / COUNT(*), 1) as delivery_rate
      FROM orders
      WHERE store_id = ? AND order_date >= ? 
        AND tracking_number IS NOT NULL AND tracking_number != ''
      GROUP BY courier_name, week_num
      HAVING total_orders >= 3
      ORDER BY week_start ASC, courier_name
    `).all(Number(store_id), twelveWeeksAgo.toISOString().split('T')[0]);

    // ── 7. Failed Attempt Cost Calculator ────────────────────────────────────
    const failedAttemptCosts = db.prepare(`
      SELECT
        ${courierCase} as courier_name,
        SUM(CASE WHEN COALESCE(failed_attempts,0) > 0 THEN 1 ELSE 0 END) as orders_with_failed_attempts,
        SUM(COALESCE(failed_attempts, 0)) as total_failed_attempts,
        ROUND(SUM(CASE WHEN COALESCE(failed_attempts,0) > 0 THEN courier_fee ELSE 0 END), 0) as fee_on_multi_attempt,
        ROUND(AVG(CASE WHEN COALESCE(failed_attempts,0) > 0 THEN courier_fee ELSE NULL END), 0) as avg_fee_multi_attempt,
        COUNT(*) as total_orders,
        SUM(CASE WHEN delivery_status = 'Delivered' THEN 1 ELSE 0 END) as total_delivered,
        SUM(CASE WHEN delivery_status = 'Delivered' AND COALESCE(failed_attempts,0) = 0 THEN 1 ELSE 0 END) as first_attempt_delivered,
        SUM(CASE WHEN delivery_status = 'Delivered' AND COALESCE(failed_attempts,0) > 0 THEN 1 ELSE 0 END) as failed_but_delivered,
        SUM(CASE WHEN delivery_status IN ('Returned', 'Return Received', 'Return Initiated', 'Refused', 'Cancelled') AND COALESCE(failed_attempts,0) > 0 THEN 1 ELSE 0 END) as failed_and_returned
      FROM orders
      WHERE store_id = ? AND tracking_number IS NOT NULL AND tracking_number != '' ${dateFilter}
      GROUP BY courier_name
      HAVING total_orders >= 3
      ORDER BY total_failed_attempts DESC
    `).all(...baseParams);

    // ── 8. Shipping Fee Recovery Analysis ────────────────────────────────────
    const shippingRecovery = db.prepare(`
      SELECT
        ${courierCase} as courier_name,
        COUNT(*) as total_orders,
        ROUND(AVG(COALESCE(shipping_fee, 0)), 0) as avg_shipping_charged,
        ROUND(AVG(COALESCE(courier_fee, 0)), 0) as avg_courier_cost,
        ROUND(SUM(COALESCE(shipping_fee, 0)), 0) as total_shipping_collected,
        ROUND(SUM(COALESCE(courier_fee, 0)), 0) as total_courier_paid,
        ROUND(SUM(COALESCE(shipping_fee, 0)) - SUM(COALESCE(courier_fee, 0)), 0) as net_shipping_pnl,
        SUM(CASE WHEN COALESCE(shipping_fee, 0) < COALESCE(courier_fee, 0) THEN 1 ELSE 0 END) as orders_underwater
      FROM orders
      WHERE store_id = ? AND tracking_number IS NOT NULL AND tracking_number != '' ${dateFilter}
      GROUP BY courier_name
      HAVING total_orders >= 3
      ORDER BY net_shipping_pnl ASC
    `).all(...baseParams);

    // ── 9. City-level Avg Delivery Days ──────────────────────────────────────
    const cityDeliveryDays = db.prepare(`
      SELECT
        ${cityCase} as city,
        ${courierCase} as courier_name,
        COUNT(*) as delivered_count,
        ROUND(AVG(julianday(status_date) - julianday(order_date)), 1) as avg_days,
        MIN(CAST(julianday(status_date) - julianday(order_date) AS INTEGER)) as fastest_days,
        MAX(CAST(julianday(status_date) - julianday(order_date) AS INTEGER)) as slowest_days
      FROM orders
      WHERE store_id = ? AND delivery_status = 'Delivered'
        AND status_date IS NOT NULL AND order_date IS NOT NULL
        AND city IS NOT NULL AND city != ''
        AND julianday(status_date) > julianday(order_date)
        AND (julianday(status_date) - julianday(order_date)) <= 30
        ${dateFilter}
      GROUP BY 1, 2
      HAVING delivered_count >= 5
      ORDER BY avg_days ASC
      LIMIT 40
    `).all(...baseParams);

    // ── 10. Courier Mix by Month ──────────────────────────────────────────────
    const courierMix = db.prepare(`
      SELECT
        substr(order_date, 1, 7) as month,
        ${courierCase} as courier_name,
        COUNT(*) as order_count,
        ROUND(SUM(courier_fee), 0) as total_fee,
        SUM(CASE WHEN delivery_status = 'Delivered' THEN 1 ELSE 0 END) as delivered
      FROM orders
      WHERE store_id = ? AND tracking_number IS NOT NULL AND tracking_number != ''
        AND order_date >= date('now', '-6 months')
      GROUP BY month, courier_name
      ORDER BY month ASC, order_count DESC
    `).all(Number(store_id));

    res.json({
      costPerDelivery,
      returnLoss,
      profitByCourier,
      deadZoneCities,
      pendingExposure,
      weeklyTrend,
      failedAttemptCosts,
      shippingRecovery,
      cityDeliveryDays,
      courierMix
    });

  } catch (err) {
    console.error('Logistics Intelligence Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── 24-HOUR / TIMEFRAME DELTA SNAPSHOT SYSTEM (Rule 11 — AI-Friendly Comments) ─────────
// 📊 SNAPSHOT_GET: Fetch baseline PNL metrics per month for store based on selected comparison timeframe
router.get('/snapshots-24h', (req, res) => {
  const { store_id, period = 'yesterday' } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id is required' });

  // If comparison is disabled, return empty snapshots immediately
  if (period === 'off' || period === 'none') {
    return res.json({ success: true, period: 'off', baselineDate: null, snapshots: {} });
  }

  try {
    const numericStoreId = Number(store_id);

    const todayDate = db.prepare(`SELECT date('now', '+5 hours') as d`).get().d;
    const yesterdayDate = db.prepare(`SELECT date('now', '-1 day', '+5 hours') as d`).get().d;
    const sevenDaysDate = db.prepare(`SELECT date('now', '-7 days', '+5 hours') as d`).get().d;
    const thirtyDaysDate = db.prepare(`SELECT date('now', '-30 days', '+5 hours') as d`).get().d;

    let targetDate = yesterdayDate;
    let isRecentMode = false;

    if (period === 'recent') {
      isRecentMode = true;
    } else if (period === 'yesterday' || period === '24h') {
      targetDate = yesterdayDate;
    } else if (period === '7d') {
      targetDate = sevenDaysDate;
    } else if (period === '30d') {
      targetDate = thirtyDaysDate;
    }

    const snapshots = {};
    let resolvedDate = targetDate;

    if (isRecentMode) {
      resolvedDate = 'Recent Change';
      // 1. First check if today's rows have prev_metrics_json (captured earlier today)
      const todayRows = db.prepare(`
        SELECT month_key, metrics_json, prev_metrics_json, snapshot_date 
        FROM pnl_daily_snapshots 
        WHERE store_id = ? AND snapshot_date = ?
      `).all(numericStoreId, todayDate);

      let hasTodayPrev = false;
      todayRows.forEach(r => {
        if (r.prev_metrics_json) {
          try {
            snapshots[r.month_key] = JSON.parse(r.prev_metrics_json);
            hasTodayPrev = true;
          } catch (_) {}
        }
      });

      // 2. If no today changes occurred yet, fallback to yesterday's snapshot or closest prior snapshot
      if (!hasTodayPrev || Object.keys(snapshots).length === 0) {
        resolvedDate = yesterdayDate;
        let yRows = db.prepare(`
          SELECT month_key, metrics_json, snapshot_date 
          FROM pnl_daily_snapshots 
          WHERE store_id = ? AND snapshot_date < ?
          ORDER BY snapshot_date DESC
        `).all(numericStoreId, todayDate);

        yRows.forEach(r => {
          if (!snapshots[r.month_key]) {
            try { snapshots[r.month_key] = JSON.parse(r.metrics_json); } catch (_) {}
          }
        });
      }
    } else {
      // 1. Fetch snapshot for exact targetDate
      let rows = db.prepare(`
        SELECT month_key, metrics_json, snapshot_date 
        FROM pnl_daily_snapshots 
        WHERE store_id = ? AND snapshot_date = ?
      `).all(numericStoreId, targetDate);

      // 2. Fallback: Closest snapshot on or before targetDate
      if (rows.length === 0) {
        const closest = db.prepare(`
          SELECT snapshot_date 
          FROM pnl_daily_snapshots 
          WHERE store_id = ? AND snapshot_date <= ?
          ORDER BY snapshot_date DESC LIMIT 1
        `).get(numericStoreId, targetDate);

        if (closest && closest.snapshot_date) {
          resolvedDate = closest.snapshot_date;
          rows = db.prepare(`
            SELECT month_key, metrics_json, snapshot_date 
            FROM pnl_daily_snapshots 
            WHERE store_id = ? AND snapshot_date = ?
          `).all(numericStoreId, closest.snapshot_date);
        }
      }

      // 3. Fallback: Oldest snapshot in DB prior to today if requested timeframe has no history yet
      if (rows.length === 0) {
        const oldest = db.prepare(`
          SELECT snapshot_date 
          FROM pnl_daily_snapshots 
          WHERE store_id = ? AND snapshot_date < ?
          ORDER BY snapshot_date ASC LIMIT 1
        `).get(numericStoreId, todayDate);

        if (oldest && oldest.snapshot_date) {
          resolvedDate = oldest.snapshot_date;
          rows = db.prepare(`
            SELECT month_key, metrics_json, snapshot_date 
            FROM pnl_daily_snapshots 
            WHERE store_id = ? AND snapshot_date = ?
          `).all(numericStoreId, oldest.snapshot_date);
        }
      }

      // 4. Fallback: If store has only today's data
      if (rows.length === 0) {
        resolvedDate = todayDate;
        rows = db.prepare(`
          SELECT month_key, metrics_json, snapshot_date 
          FROM pnl_daily_snapshots 
          WHERE store_id = ? AND snapshot_date = ?
        `).all(numericStoreId, todayDate);
      }

      rows.forEach(r => {
        if (!snapshots[r.month_key]) {
          try {
            snapshots[r.month_key] = JSON.parse(r.metrics_json);
          } catch (_) {}
        }
      });
    }

    res.json({ success: true, period, baselineDate: resolvedDate, yesterdayDate, snapshots });
  } catch (err) {
    console.error('Snapshot GET Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// 📊 SNAPSHOT_POST: Store today's baseline PNL snapshot per month and track prev_metrics_json
router.post('/snapshots-24h', (req, res) => {
  const { store_id, monthlyData } = req.body;
  if (!store_id || !Array.isArray(monthlyData)) {
    return res.status(400).json({ error: 'store_id and monthlyData array are required' });
  }

  try {
    const numericStoreId = Number(store_id);
    const todayDate = db.prepare(`SELECT date('now', '+5 hours') as d`).get().d;

    const stmt = db.prepare(`
      INSERT INTO pnl_daily_snapshots (store_id, snapshot_date, month_key, metrics_json, prev_metrics_json)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(store_id, snapshot_date, month_key) DO UPDATE SET
        prev_metrics_json = CASE 
          WHEN excluded.metrics_json != pnl_daily_snapshots.metrics_json THEN pnl_daily_snapshots.metrics_json 
          ELSE pnl_daily_snapshots.prev_metrics_json 
        END,
        metrics_json = excluded.metrics_json,
        created_at = datetime('now', '+5 hours')
    `);

    db.transaction(() => {
      for (const item of monthlyData) {
        if (!item.month) continue;
        const itemJson = JSON.stringify(item);
        stmt.run(numericStoreId, todayDate, item.month, itemJson, null);
      }
    })();

    res.json({ success: true, message: `Updated snapshot for ${monthlyData.length} months`, todayDate });
  } catch (err) {
    console.error('Snapshot POST Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/reports/preferences?store_id=1
router.get('/preferences', (req, res) => {
  const { store_id } = req.query;
  if (!store_id) return res.status(400).json({ error: 'store_id is required' });
  const userId = req.user ? req.user.id : 1;

  try {
    const row = db.prepare(`
      SELECT pref_value FROM user_preferences 
      WHERE user_id = ? AND store_id = ? AND pref_key = 'reports_hidden_columns'
    `).get(userId, Number(store_id));

    let hiddenColumns = [];
    if (row && row.pref_value) {
      try { hiddenColumns = JSON.parse(row.pref_value); } catch (_) {}
    }
    res.json({ hiddenColumns });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/reports/preferences
router.post('/preferences', (req, res) => {
  const { store_id, hiddenColumns } = req.body;
  if (!store_id || !Array.isArray(hiddenColumns)) return res.status(400).json({ error: 'store_id and hiddenColumns array required' });
  const userId = req.user ? req.user.id : 1;

  try {
    const jsonVal = JSON.stringify(hiddenColumns);
    const existing = db.prepare(`
      SELECT id FROM user_preferences 
      WHERE user_id = ? AND store_id = ? AND pref_key = 'reports_hidden_columns'
    `).get(userId, Number(store_id));

    if (existing) {
      db.prepare(`
        UPDATE user_preferences 
        SET pref_value = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(jsonVal, existing.id);
    } else {
      db.prepare(`
        INSERT INTO user_preferences (user_id, store_id, pref_key, pref_value)
        VALUES (?, ?, 'reports_hidden_columns', ?)
      `).run(userId, Number(store_id), jsonVal);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;

