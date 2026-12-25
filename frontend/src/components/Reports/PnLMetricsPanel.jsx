import React, { useState } from 'react';
import { formatCurrency, formatPercent, formatNumber, getColMinWidth } from '../../hooks/useReportsData';
import useIsMobile from '../../hooks/useIsMobile';

const COLUMN_INFO = {
  date: {
    description: "The reporting period group (daily dates or monthly segments).",
    formula: "COALESCE(order_date, status_date)",
    example: "Each row = one day (or one month in monthly view). It groups all your orders by when they were placed."
  },
  aov: {
    description: "Average Order Value. The average sale price collected per successfully delivered shipment.",
    formula: "Delivered Sale / Delivered Count",
    example: "If you delivered 100 orders worth Rs 300,000 total → AOV = Rs 3,000. Higher AOV means each customer spends more per order."
  },
  deliveredSale: {
    description: "Gross revenue collected from all successfully delivered shipments. This represents actual cash sales.",
    formula: "SUM(price) WHERE status = 'Delivered'",
    example: "Only counts orders that physically reached the customer. Returns, cancellations, and in-transit orders are NOT included. This is your real earned revenue."
  },
  cgs: {
    description: "Cost of Goods Sold. Represents the total product purchasing cost plus packaging material costs of all delivered and returned orders.",
    formula: "Pure CGS + Sunk Packaging",
    example: "If a shirt costs Rs 500 to buy from supplier and Rs 50 for packaging → CGS per order = Rs 550. This is your direct cost of the product itself."
  },
  cgsPercent: {
    description: "CGS Percentage. Shows what portion of the delivered revenue is spent on product costs.",
    formula: "(CGS / Delivered Sale) * 100",
    example: "If CGS = Rs 1,00,000 and Delivered Sale = Rs 3,00,000 → CGS% = 33%. Ideally keep this below 40% for healthy margins."
  },
  taxPaid: {
    description: "Sales Tax. Estimated tax liability calculated as 4% of delivered sale revenue.",
    formula: "Delivered Sale * 0.04",
    example: "This is an automated estimate only. If Delivered Sale = Rs 5,00,000 → Tax estimate = Rs 20,000. Consult your accountant for exact tax obligations."
  },
  grossProfit: {
    description: "Gross Profit. Earnings remaining after deducting product costs (CGS) and packaging waste.",
    formula: "Delivered Sale - CGS",
    example: "Delivered Rs 3,00,000 in sales, product cost was Rs 1,00,000 → Gross Profit = Rs 2,00,000. This is before marketing and overhead costs."
  },
  marPercent: {
    description: "Marketing Cost Ratio. The percentage of delivered sales revenue spent on Meta/TikTok advertising.",
    formula: "(Total Ad Spend / Delivered Sale) * 100",
    example: "Spent Rs 30,000 on ads, made Rs 3,00,000 in delivered sales → Marketing% = 10%. Lower is better. Target below 15%."
  },
  marketingSpend: {
    description: "Meta Ads Spend. Total marketing expenditure spent on Facebook and Instagram ads.",
    formula: "Synced via Meta API or manually entered",
    example: "The total rupees spent on Meta (Facebook/Instagram) campaigns that day. You can manually edit this field directly in the table."
  },
  tiktokMarketing: {
    description: "TikTok Ads Spend. Total marketing expenditure spent on TikTok ads.",
    formula: "Synced via TikTok API or manually entered",
    example: "The total rupees spent on TikTok campaigns that day. You can manually edit this field directly in the table."
  },
  estCourier: {
    description: "Hybrid Courier Cost. Combination of actual courier bills for reconciled orders plus Rs 200 estimate for active unreconciled orders.",
    formula: "Actual Courier Bills + (Unreconciled Dispatched × 200)",
    example: "Uses true billed charges from courier payouts where available, and Rs 200 per parcel for active dispatches."
  },
  actualCourier: {
    description: "Actual Courier Cost. True courier bills reconciled from courier payouts.",
    formula: "Sum of courier charges from payouts data",
    example: "What couriers actually charged you (from their payout sheets). Compare with Estimated Courier to spot discrepancies or overcharging."
  },
  courierDiff: {
    description: "Courier billing discrepancy correction adjustment.",
    formula: "Actual Courier Cost - (Reconciled Count * 200)",
    example: "If actual courier bills are Rs 5,000 more than estimate → Diff = +Rs 5,000 (you're being overbilled). Negative means you paid less than expected."
  },
  actualExp: {
    description: "Manual Operational Expenses. Custom overhead costs (rent, salaries, office, etc.) entered manually.",
    formula: "Manually entered daily/monthly expenses",
    example: "Monthly rent Rs 50,000, salaries Rs 2,00,000 → Total manual expense = Rs 2,50,000. Enter these to get an accurate final PNL."
  },
  pnl: {
    description: "Final Profit & Loss. Net profit estimate after subtracting marketing, hybrid shipping fees, and overheads from Gross Profit.",
    formula: "Gross Profit - Ad Spend - Hybrid Courier Cost - Manual Expenses",
    example: "Gross Profit Rs 2,00,000 − Ads Rs 30,000 − Courier Rs 50,000 − Rent Rs 20,000 = PNL Rs 1,00,000. This is your estimated monthly take-home profit."
  },
  actualPnl: {
    description: "Actual Cash Profit. Profit based on actual payout cash deposited in bank minus product costs, marketing, actual courier fees, and manual expenses.",
    formula: "(Payouts Received - CGS) - Ad Spend - Actual Courier Cost - Manual Expenses",
    example: "Unlike Final PNL (which uses delivered sale + hybrid courier), this uses bank deposits + actual courier fees only. More conservative and accurate for real cash-flow decisions."
  },
  delPercent: {
    description: "Delivery Rate. The percentage of dispatched orders that have been successfully delivered.",
    formula: "(Delivered / Dispatched) * 100",
    example: "Dispatched 1,000 orders, 750 delivered → Del% = 75%. For COD e-commerce in Pakistan, 70–80% is typical. Below 65% is a red flag."
  },
  ndrRecoveryRate: {
    description: "NDR Recovery Rate. The percentage of orders that failed delivery initially (reattempted) but were successfully delivered afterwards by customer success actions.",
    formula: "(Reattempts Delivered / Total Orders with Failed Attempts) * 100",
    example: "100 orders got 'Attempted/Not Available', your support team called and 60 were eventually delivered → NDR Recovery = 60%. Higher = better support team performance."
  },
  roasMeta: {
    description: "Landed ROAS (Traditional ROAS). Gross sales value of all landed orders divided by total marketing spend. Includes all orders regardless of delivery outcome.",
    formula: "Landed Shopify Sales / Total Ad Spend",
    example: "Spent Rs 50,000 on ads, total orders worth Rs 2,00,000 placed → Landed ROAS = 4x. Caution: this counts returns/cancellations too. Use Delivered ROAS for real ROI."
  },
  deliveredRoas: {
    description: "Delivered ROAS (Cash ROAS). Only counts revenue from physically delivered orders. This is your true marketing ROI.",
    formula: "Delivered Sale / Total Ad Spend",
    example: "Spent Rs 50,000 on ads, delivered Rs 1,50,000 in actual cash → Delivered ROAS = 3x. This is the real number — what you actually earned per ad rupee spent."
  },
  cpaAvg: {
    description: "Average Cost Per Acquisition. Total marketing spend divided by total landed orders.",
    formula: "Total Ad Spend / Landed Orders",
    example: "Spent Rs 50,000 on ads, got 200 orders → CPA = Rs 250 per order. This includes cancelled orders. Lower CPA = more efficient campaigns."
  },
  netCpaAvg: {
    description: "Net Cost Per Acquisition. Marketing spend divided by orders minus cancellations. More accurate than CPA.",
    formula: "Total Ad Spend / (Landed - Cancelled)",
    example: "Spent Rs 50,000, got 200 orders, 50 cancelled → Net CPA = Rs 50,000 / 150 = Rs 333. This is the true cost to acquire a real dispatched customer."
  },
  landedOrders: {
    description: "Total orders created and synced.",
    formula: "COUNT(id) of all orders",
    example: "All orders that came in that day, regardless of status. 300 Landed = 300 people placed an order. Includes all pending, cancelled, shipped, delivered."
  },
  prepaidOrders: {
    description: "Total prepaid orders containing the prepaid tag from Shopify.",
    formula: "COUNT(id) WHERE tags LIKE '%prepaid%'",
    example: "Total count of orders synced with the prepaid tag."
  },
  prepaidPercent: {
    description: "Prepaid Orders Percentage. Ratio of prepaid orders sent relative to total dispatches.",
    formula: "(Prepaid Orders / Total Dispatched) * 100",
    example: "If 50 prepaid orders were sent out of 500 total dispatches → Prepaid% = 10%."
  },
  claimOrders: {
    description: "Total claim orders containing the claim tag or note.",
    formula: "COUNT(id) WHERE tags LIKE '%claim%' OR notes LIKE '%claim%'",
    example: "Total count of orders tagged or noted with claim."
  },
  lowStockOrders: {
    description: "Total orders containing the 'low stock' tag due to stock shortage.",
    formula: "COUNT(id) WHERE tags LIKE '%low stock%'",
    example: "Shows orders on hold or delayed due to low stock. Click to view matching orders in Command Center."
  },
  replacementOrders: {
    description: "Active orders tagged with 'replacement' awaiting return inventory verification against the original order.",
    formula: "COUNT(id) WHERE tags LIKE '%replacement%' AND NOT cleared",
    example: "Click to open all active replacement orders in Command Center and clear the tag once original inventory is restocked."
  },
  overdueReplacementOrders: {
    description: "Active 'replacement' tagged orders older than 7 days whose tag has not yet been cleared. Highlights red as an alert.",
    formula: "COUNT(id) WHERE tags LIKE '%replacement%' AND NOT cleared AND status != 'Cancelled' AND age >= 7 days",
    example: "If 3 replacements are 7+ days old and still uncleared, check whether the original return parcel arrived at warehouse or needs a courier claim."
  },
  whatsappOrders: {
    description: "Total WhatsApp orders containing the whatsapp tag or note (strictly excluding WhatsApp-In-Funnel).",
    formula: "COUNT(id) WHERE (tags LIKE '%whatsapp%' OR notes LIKE '%whatsapp%') AND tags NOT LIKE '%whatsapp%funnel%'",
    example: "Total count of orders tagged or noted with whatsapp (excluding WhatsApp-In-Funnel)."
  },
  whatsappPercent: {
    description: "WhatsApp Share Percentage. Percentage of total dispatched orders that originated from WhatsApp.",
    formula: "(WhatsApp Orders / Total Dispatched) * 100",
    example: "If 100 WhatsApp orders were placed out of 1,000 total dispatches → WA% = 10%."
  },
  whatsappDelPercent: {
    description: "WhatsApp Delivery Rate. The percentage of WhatsApp-tagged orders that were successfully delivered.",
    formula: "(WhatsApp Delivered / WhatsApp Total Orders) * 100",
    example: "If 100 orders were tagged with WhatsApp and 80 were delivered → WA DEL% = 80%."
  },
  whatsappRetPercent: {
    description: "WhatsApp Return Rate. The percentage of WhatsApp-tagged orders that were returned or restocked.",
    formula: "(WhatsApp Returned / WhatsApp Total Orders) * 100",
    example: "If 100 orders were tagged with WhatsApp and 15 were returned/restocked → WA RET% = 15%."
  },
  whatsappTotalSale: {
    description: "WhatsApp Total Sales (Landed Sales). Gross revenue value of all landed WhatsApp-tagged orders.",
    formula: "SUM(price) WHERE tags LIKE '%whatsapp%'",
    example: "Total gross sales value of all WhatsApp orders placed, regardless of current delivery status."
  },
  whatsappDeliveredSale: {
    description: "WhatsApp Delivered Sales. Total revenue collected from delivered WhatsApp-tagged orders.",
    formula: "SUM(price) WHERE tags LIKE '%whatsapp%' AND status = 'Delivered'",
    example: "Gross sales value from all WhatsApp customers whose parcels were delivered."
  },
  whatsappAov: {
    description: "WhatsApp Average Order Value. Average sale amount per delivered WhatsApp order.",
    formula: "WhatsApp Delivered Sale / WhatsApp Delivered Count",
    example: "If Delivered Sales from WhatsApp = Rs 100,000 across 20 orders → WA AOV = Rs 5,000."
  },
  whatsappCgs: {
    description: "WhatsApp Cost of Goods Sold. Product purchasing and packaging costs for WhatsApp orders.",
    formula: "Pure CGS + Packaging Cost for WhatsApp orders",
    example: "Total direct product cost associated with all WhatsApp orders."
  },
  whatsappAvgCgs: {
    description: "WhatsApp Average CGS. Average product cost per delivered WhatsApp order.",
    formula: "WhatsApp CGS / WhatsApp Delivered Count",
    example: "If total WhatsApp CGS = Rs 30,000 across 20 orders → WA Avg CGS = Rs 1,500."
  },
  whatsappCourier: {
    description: "WhatsApp Courier Fee. Total shipping and return costs incurred on WhatsApp orders.",
    formula: "SUM(courier_fee) for WhatsApp dispatched orders",
    example: "Total shipping fees charged by PostEx / Leopards for WhatsApp parcels."
  },
  whatsappAvgCourier: {
    description: "WhatsApp Average Courier. Absorbed shipping fee per delivered WhatsApp order.",
    formula: "WhatsApp Courier Fee / WhatsApp Delivered Count",
    example: "If WA Courier = Rs 10,000 across 20 delivered orders → WA Avg Courier = Rs 500."
  },
  cancelations: {
    description: "Total cancellations before dispatch.",
    formula: "COUNT(id) WHERE status = 'Cancelled'",
    example: "50 out of 300 orders got cancelled → 50 cancellations. These orders never shipped. High cancellations waste marketing budget and hurt CPA."
  },
  canPercent: {
    description: "Cancellation Rate. Percentage of landed orders that got cancelled.",
    formula: "(Cancellations / Landed Orders) * 100",
    example: "50 cancelled out of 300 landed → Cancel% = 16.7%. In Pakistan COD, 15–25% is common. Above 30% means serious product/ad targeting issues."
  },
  pending: {
    description: "Pending orders awaiting verification/dispatch.",
    formula: "COUNT(id) WHERE status = 'Pending'",
    example: "Orders that arrived today but haven't been confirmed or dispatched yet. High pending count could mean your operations team is slow or there are confirmation hold-ups."
  },
  booked: {
    description: "Booked orders registered with couriers but not yet picked up.",
    formula: "COUNT(id) WHERE status IN ('Booked', 'Picked Up', 'Unassigned')",
    example: "Orders that are ready and handed to courier but still awaiting movement. If this stays high for days, couriers may have a pickup delay issue."
  },
  totalDispatched: {
    description: "Dispatched orders shipped out.",
    formula: "Landed Orders - Cancelled - Pending - Booked",
    example: "300 Landed − 50 Cancelled − 20 Pending − 30 Booked = 200 Dispatched. These are orders actively moving through the courier network."
  },
  delivered: {
    description: "Successfully delivered shipments.",
    formula: "COUNT(id) WHERE status = 'Delivered'",
    example: "Orders confirmed delivered to the customer's door. This is your real revenue-generating count. Cash for these orders should be received from couriers."
  },
  restock: {
    description: "Restocked parcels successfully returned to warehouse.",
    formula: "COUNT(id) WHERE status = 'Return Received'",
    example: "Returned parcels that physically arrived back at your warehouse and were restocked. You can resell these items. Track this to measure inventory recovery."
  },
  missingParcel: {
    description: "Parcels marked returned by courier but not yet physically received back at warehouse.",
    formula: "COUNT(id) WHERE status = 'Returned'",
    example: "Courier says 'Return' but you haven't received the parcel yet. If this number stays high for weeks, couriers may have lost your stock. Chase them immediately."
  },
  intransit: {
    description: "Shipments currently in transit with couriers (including Shipper Advice, Return Initiated, Return In Transit & Reattempts).",
    formula: "COUNT(id) WHERE status IN ('Shipped', 'In Transit', 'Out for Delivery', 'Attempted', 'Shipper Advice', 'Return Initiated', 'Return In Transit', 'Reattempt Requested')",
    example: "Orders that left your warehouse and are on their way to customers or under advice/return transit. Excludes delivered, restocked, and returned parcels."
  },
  mathCounter: {
    description: "Pure mathematical calculation of transit orders (Landed minus all terminal/pending stages). Does NOT rely on status mappings.",
    formula: "Landed - (Cancel + Pending + Booked + Delivered + Restock + Missing)",
    example: "If Math Counter matches Transit count, status mappings are 100% accurate. If they differ (Red Alert), an order has an unmapped status in the DB!"
  },
  cashInTransit: {
    description: "Floating cash value of orders currently in transit — money not yet collected.",
    formula: "SUM(price) WHERE status IN ('Shipped', 'In Transit', 'Out for Delivery', 'Attempted', 'Shipper Advice', 'Return Initiated', 'Return In Transit', 'Reattempt Requested')",
    example: "Floating COD value of all active in-transit shipments locked with couriers until delivered."
  },
  withoutTrackingId: {
    description: "Dispatched orders missing tracking numbers.",
    formula: "COUNT(id) WHERE status != 'Cancelled' AND (tracking_number IS NULL OR tracking_number = '')",
    example: "Orders that were dispatched but no courier tracking ID was attached. Without this, you can't track delivery progress. Fix these immediately in courier booking."
  },
  paymentPaid: {
    description: "Total payouts paid into bank account by couriers.",
    formula: "SUM(paid_amount)",
    example: "Total COD cash deposited by PostEx, Leopards, etc. into your bank account. This is your real incoming cash. Use this for Actual PNL calculations."
  },
  diffCorrection: {
    description: "Adjustments synced from custom operations spreadsheet.",
    formula: "Manually synced adjustment values",
    example: "Any manual corrections, reconciliation differences, or one-off adjustments you want reflected in the PNL. Useful for end-of-month true-up entries."
  },
  deliveredPaymentPending: {
    description: "Delivered shipments with pending ERP balance (regardless of Shopify status or tracking ID).",
    formula: "COUNT(id) WHERE status = 'Delivered' AND ABS(price - paid_amount) > 0.9",
    example: "Delivered orders where ERP received cash balance is pending (with >0.9 PKR variance). As soon as ERP balance is cleared, it auto-removes from Unpaid Delivered."
  },
  costGaps: {
    description: "Active/dispatched orders missing product cost registry mapping.",
    formula: "COUNT(id) WHERE status NOT IN ('Cancelled', 'Returned', 'Return Received', 'RTO') AND cost = 0",
    example: "Orders where product cost = Rs 0 in the system. This means PNL/margin cannot be calculated accurately. Go to Cost Manager to fix these missing costs."
  },
  zeroExpenseCount: {
    description: "Dispatched shipments showing zero courier fees.",
    formula: "COUNT(id) WHERE status != 'Cancelled' AND courier_fee = 0",
    example: "Orders that shipped but show Rs 0 courier charges. Usually means payout reconciliation is incomplete. High count = your courier expense figures are understated."
  },
  unpaidAmount: {
    description: "Total cash amount of delivered shipments pending payout.",
    formula: "SUM(price) WHERE status = 'Delivered' AND (paid_amount IS NULL OR paid_amount < 1)",
    example: "If 200 delivered orders are unpaid at avg Rs 2,500 = Rs 5 lakh owed to you. This is money sitting with the courier. High value = chase your courier payout immediately."
  },
  overduePayoutCount: {
    description: "Delivered orders unpaid for more than 10 days since status update date.",
    formula: "COUNT(id) WHERE status = 'Delivered' AND unpaid AND days_since_status > 10",
    example: "Couriers typically pay within 7–10 days of delivery. Any delivered order still unpaid after 10 days is overdue. Contact courier account manager with this list."
  },
  surplusPayout: {
    description: "Excess payout cash received above order COD price (overpaid delivered orders > 0.9 PKR OR cash received on non-delivered/returned orders).",
    formula: "SUM(paid_amount - (price if Delivered else 0)) WHERE surplus > 0.9",
    example: "If an order price was Rs 2,000 but courier deposited Rs 2,500 (or paid on a cancelled/returned order) → Surplus Payout = Rs 500. Click to audit in Command Center."
  }
};

// ─── Group Styles ────────────────────────────────────────────────────────────
const GROUP_STYLES = {
  income:  { bg: 'rgba(161,98,7,0.10)',   border: 'rgba(161,98,7,0.3)',    accent: '#f59e0b', badge: 'linear-gradient(135deg,#92400e,#b45309)',  label: '💸 INCOME'   },
  expense: { bg: 'rgba(109,40,217,0.10)', border: 'rgba(109,40,217,0.28)', accent: '#a855f7', badge: 'linear-gradient(135deg,#5b21b6,#7c3aed)',  label: '📉 EXPENSES' },
  profit:  { bg: 'rgba(6,95,70,0.12)',    border: 'rgba(6,95,70,0.32)',    accent: '#10b981', badge: 'linear-gradient(135deg,#065f46,#047857)',  label: '💰 PROFIT'   },
  kpi:     { bg: 'rgba(30,41,59,0.5)',    border: 'rgba(71,85,105,0.25)',  accent: '#94a3b8', badge: 'linear-gradient(135deg,#1e293b,#334155)',  label: '🛡️ KPIs'     },
};

const CLICKABLE_IDS = new Set(['landedOrders','prepaidOrders','prepaidPercent','claimOrders','lowStockOrders','replacementOrders','overdueReplacementOrders','whatsappOrders','whatsappPercent','whatsappDelPercent','whatsappRetPercent','whatsappTotalSale','whatsappDeliveredSale','whatsappAov','whatsappCgs','whatsappAvgCgs','whatsappCourier','whatsappAvgCourier','cancelations','pending','booked','totalDispatched','delivered','restock','missingParcel','intransit','mathCounter','cashInTransit','withoutTrackingId','deliveredPaymentPending','unpaidAmount','paymentPaid','surplusPayout','surplusPayoutCount','costGaps','overduePayoutCount','zeroExpenseCount']);
const CURRENCY_IDS = new Set(['aov','deliveredSale','cgs','taxPaid','grossProfit','estCourier','actualCourier','courierDiff','actualExp','pnl','actualPnl','paymentPaid','surplusPayout','marketingSpend','tiktokMarketing','cpaAvg','netCpaAvg','unpaidAmount','diffCorrection','cashInTransit','whatsappTotalSale','whatsappDeliveredSale','whatsappAov','whatsappCgs','whatsappAvgCgs','whatsappCourier','whatsappAvgCourier']);
const PERCENT_IDS  = new Set(['cgsPercent','marPercent','delPercent','canPercent','ndrRecoveryRate','prepaidPercent','whatsappPercent','whatsappDelPercent','whatsappRetPercent']);
const NUMBER_IDS   = new Set(['roasMeta','deliveredRoas']);
const EDITABLE_IDS = new Set(['marketingSpend','tiktokMarketing','actualExp','diffCorrection']);

export default function PnLMetricsPanel({
  loading,
  view,
  filteredDaily,
  monthlyData,
  summaryRow,
  visibleCols,
  sortConfig,
  requestSort,
  handleMetricChange,
  handlePaste,
  handleDrilldown,
  tableContainerRef,
  hiddenColumns,
  columns,
  tableLayout,
  compareMode = 'yesterday',
  compareBaseline = ''
}) {
  const isMobile = useIsMobile(820);
  const [mobileDisplayMode, setMobileDisplayMode] = useState('cards'); // 'cards' | 'table'
  const [expandedCards, setExpandedCards] = useState({});
  const [draftInputs, setDraftInputs] = useState({});

  const renderEditable = (row, field) => {
    const cellKey = `${row.date}:${field}`;
    const allowNegative = field === 'diffCorrection';
    const rawVal = row[field];
    const fallbackVal = (rawVal === 0 || rawVal === null || rawVal === undefined) ? '' : String(Math.round(rawVal * 100) / 100);
    const displayVal = draftInputs[cellKey] !== undefined ? draftInputs[cellKey] : fallbackVal;
    return (
      <input
        type="text" inputMode={allowNegative ? 'text' : 'decimal'}
        value={displayVal}
        onChange={(e) => {
          const cleaned = allowNegative
            ? e.target.value.replace(/[^0-9.-]/g, '').replace(/(?!^)-/g, '')
            : e.target.value.replace(/[^0-9.]/g, '');
          setDraftInputs(prev => ({ ...prev, [cellKey]: cleaned }));
          if (cleaned === '' || cleaned === '-' || cleaned === '.' || cleaned === '-.') {
            handleMetricChange(row.date, field, '0');
          } else {
            handleMetricChange(row.date, field, cleaned);
          }
        }}
        onBlur={() => {
          setDraftInputs(prev => {
            if (prev[cellKey] === undefined) return prev;
            const next = { ...prev };
            delete next[cellKey];
            return next;
          });
        }}
        onPaste={(e) => handlePaste(e, row.date, field)}
        placeholder="0" className="editable-input"
      />
    );
  };

  const [activeColumnInfo, setActiveColumnInfo] = useState(null);

  const render24hBadge = (colId, row) => {
    if (view !== 'monthly' || compareMode === 'off' || !row.deltas24h || !row.deltas24h[colId]) return null;
    const { diff, prevVal, curVal } = row.deltas24h[colId];
    if (!diff || Math.abs(diff) < 0.01) return null;

    // Rule 26: All expense, cost, cancel, unpaid, return & loss metrics show RED on increase and GREEN on decrease
    const isCostOrNegativeMetric = [
      'cancelations', 'canPercent', 'actualExp', 'estCourier', 'hybridCourier', 'actualCourier', 'courierDiff',
      'cgs', 'cgsPercent', 'marketingSpend', 'tiktokMarketing', 'marPercent', 'cpaAvg', 'netCpaAvg',
      'costGaps', 'unpaidAmount', 'deliveredPaymentPending', 'overduePayoutCount', 'overdueReplacementOrders',
      'zeroExpenseCount', 'missingParcel', 'restock', 'withoutTrackingId',
      'whatsappRetPercent', 'whatsappCgs', 'whatsappAvgCgs', 'whatsappCourier', 'whatsappAvgCourier'
    ].includes(colId);

    const isGood = isCostOrNegativeMetric ? diff < 0 : diff > 0;
    const color = isGood ? '#22c55e' : '#ef4444';
    const bg = isGood ? 'rgba(34, 197, 94, 0.12)' : 'rgba(239, 68, 68, 0.12)';
    const icon = isGood ? (diff > 0 ? '⚡' : '▼') : (diff > 0 ? '▲' : '🔻');

    let formattedDiff = '';
    if (PERCENT_IDS.has(colId)) {
      formattedDiff = `${diff > 0 ? '+' : ''}${diff.toFixed(1)}%`;
    } else if (NUMBER_IDS.has(colId)) {
      formattedDiff = `${diff > 0 ? '+' : ''}${diff.toFixed(2)}`;
    } else if (CURRENCY_IDS.has(colId)) {
      const absVal = Math.abs(diff);
      const sign = diff > 0 ? '+' : '-';
      if (absVal >= 1000) {
        formattedDiff = `${sign}${(absVal / 1000).toFixed(1)}k`;
      } else {
        formattedDiff = `${sign}${Math.round(absVal)}`;
      }
    } else {
      formattedDiff = `${diff > 0 ? '+' : ''}${Math.round(diff)}`;
    }

    const modeLabels = {
      yesterday: 'Yesterday',
      '7d': 'Last 7-Day',
      '30d': 'Last 30-Day'
    };
    const activeLabel = modeLabels[compareMode] || 'Change';
    const baselineInfo = compareBaseline ? ` (Baseline: ${compareBaseline})` : '';

    const tooltipText = `⚡ ${activeLabel} Change: ${diff > 0 ? '+' : ''}${typeof diff === 'number' ? diff.toLocaleString() : diff}\n(${activeLabel}${baselineInfo}: ${prevVal?.toLocaleString() || 0} → Current: ${curVal?.toLocaleString() || 0})`;

    return (
      <span
        title={tooltipText}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 2,
          marginLeft: 5,
          padding: '1px 5px',
          borderRadius: 4,
          background: bg,
          color: color,
          fontSize: '0.70rem',
          fontWeight: 800,
          letterSpacing: '0.2px',
          verticalAlign: 'middle',
          boxShadow: '0 1px 2px rgba(0,0,0,0.1)'
        }}
      >
        <span>{icon}</span>
        <span>{formattedDiff}</span>
      </span>
    );
  };

  const renderInfoModal = () => activeColumnInfo && (
    <div onClick={() => setActiveColumnInfo(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.72)', zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12, backdropFilter: 'blur(5px)' }}>
      <div onClick={e => e.stopPropagation()} style={{ width: '100%', maxWidth: 460, padding: isMobile ? 18 : 28, background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 14, boxShadow: '0 12px 40px rgba(0,0,0,0.6)', maxHeight: '88dvh', overflowY: 'auto' }}>
        <h3 style={{ color: 'var(--brand)', margin: '0 0 12px', fontSize: '1.1rem', fontWeight: 800 }}>ℹ️ {activeColumnInfo.label}</h3>
        <p style={{ fontSize: '0.86rem', lineHeight: 1.65, margin: '0 0 12px', color: 'var(--text-primary)' }}>{activeColumnInfo.description}</p>
        {activeColumnInfo.example && (
          <div style={{ padding: '11px 13px', borderRadius: 8, background: 'rgba(34,197,94,0.08)', border: '1px solid rgba(34,197,94,0.25)', marginBottom: 12 }}>
            <strong style={{ display: 'block', fontSize: '0.7rem', color: '#22c55e', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 5 }}>💡 Simple Explanation</strong>
            <span style={{ fontSize: '0.82rem', lineHeight: 1.6 }}>{activeColumnInfo.example}</span>
          </div>
        )}
        <div style={{ padding: '11px 13px', borderRadius: 8, background: 'var(--bg-elevated)', border: '1px solid var(--border)', fontFamily: 'monospace', fontSize: '0.78rem', color: 'var(--brand)', wordBreak: 'break-all', marginBottom: 14 }}>
          <strong style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 5 }}>Formula / Logic</strong>
          {activeColumnInfo.formula}
        </div>
        <button className="btn btn-primary" style={{ width: '100%', padding: 10 }} onClick={() => setActiveColumnInfo(null)}>Dismiss</button>
      </div>
    </div>
  );

  if (loading) {
    return (
      <div style={{ padding: 100, textAlign: 'center', opacity: 0.5, color: 'var(--text-muted)' }}>
        ⏳ Crunching numbers...
      </div>
    );
  }

  const dataset = view === 'daily' ? filteredDaily : monthlyData;

  // ─── 📱 Native Mobile Executive P&L Cards (with 1-tap toggle to full table) ───
  if (isMobile && mobileDisplayMode === 'cards') {
    const formatColValue = (colId, val) => {
      if (CURRENCY_IDS.has(colId)) return formatCurrency(val);
      if (PERCENT_IDS.has(colId)) return formatPercent(val);
      if (NUMBER_IDS.has(colId)) return formatNumber(val);
      return val;
    };
    const metricGroups = [
      { id: 'income', title: '💸 INCOME', color: '#f59e0b' },
      { id: 'expense', title: '📉 EXPENSES', color: '#a855f7' },
      { id: 'profit', title: '💰 PROFIT', color: '#10b981' },
      { id: 'kpi', title: '🛡️ KPIs & AUDIT', color: '#60a5fa' }
    ];
    return (
      <>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8 }}>
          <span style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--text-muted)' }}>
            {dataset.length} {view === 'daily' ? 'days' : 'months'} · Tap metric to drill into orders
          </span>
          <div style={{ display: 'inline-flex', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border-bright)' }}>
            <button
              type="button"
              onClick={() => setMobileDisplayMode('cards')}
              style={{ padding: '4px 9px', border: 'none', fontSize: '0.7rem', fontWeight: 800, background: 'var(--brand)', color: '#fff', cursor: 'pointer' }}
            >
              📱 Cards
            </button>
            <button
              type="button"
              onClick={() => setMobileDisplayMode('table')}
              style={{ padding: '4px 9px', border: 'none', fontSize: '0.7rem', fontWeight: 800, background: 'var(--bg-surface)', color: 'var(--text-secondary)', cursor: 'pointer' }}
            >
              📋 Table
            </button>
          </div>
        </div>

        {/* Period Total / Average Hero Summary Card */}
        {summaryRow && (
          <div style={{
            background: 'var(--bg-surface)',
            border: '1.5px solid var(--brand)',
            borderRadius: 14,
            padding: '12px 13px',
            marginBottom: 12,
            boxShadow: '0 4px 16px rgba(124, 58, 237, 0.14)',
            display: 'flex',
            flexDirection: 'column',
            gap: 9
          }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 900, color: 'var(--brand)', letterSpacing: '0.04em' }}>
              📊 PERIOD TOTAL / AVERAGE
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div style={{ padding: '9px 10px', borderRadius: 10, background: 'var(--bg-elevated)', borderLeft: `3px solid ${summaryRow.pnl >= 0 ? 'var(--green)' : 'var(--red)'}` }}>
                <div style={{ fontSize: '0.64rem', fontWeight: 800, color: 'var(--text-muted)' }}>FINAL PNL</div>
                <div className="tabular-nums" style={{ fontSize: '1.08rem', fontWeight: 900, color: summaryRow.pnl >= 0 ? 'var(--green)' : 'var(--red)' }}>
                  {formatCurrency(summaryRow.pnl)}
                </div>
              </div>
              <div style={{ padding: '9px 10px', borderRadius: 10, background: 'var(--bg-elevated)', borderLeft: `3px solid ${summaryRow.actualPnl >= 0 ? 'var(--green)' : 'var(--red)'}` }}>
                <div style={{ fontSize: '0.64rem', fontWeight: 800, color: 'var(--text-muted)' }}>ACTUAL PNL (CASH)</div>
                <div className="tabular-nums" style={{ fontSize: '1.08rem', fontWeight: 900, color: summaryRow.actualPnl >= 0 ? 'var(--green)' : 'var(--red)' }}>
                  {formatCurrency(summaryRow.actualPnl)}
                </div>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
              {[
                { l: 'Del Sale', v: formatCurrency(summaryRow.deliveredSale), c: 'var(--text-primary)' },
                { l: 'Gross Profit', v: formatCurrency(summaryRow.grossProfit), c: 'var(--green)' },
                { l: 'Del %', v: formatPercent(summaryRow.delPercent), c: '#3b82f6' },
                { l: 'Meta + TT Ads', v: formatCurrency((Number(summaryRow.marketingSpend) || 0) + (Number(summaryRow.tiktokMarketing) || 0)), c: '#a855f7' },
                { l: 'Est Courier', v: formatCurrency(summaryRow.estCourier), c: '#f59e0b' },
                { l: 'Del ROAS', v: formatNumber(summaryRow.deliveredRoas), c: 'var(--brand)' }
              ].map((s) => (
                <div key={s.l} style={{ padding: '6px 7px', borderRadius: 8, background: 'var(--bg-elevated)', textAlign: 'center' }}>
                  <div className="tabular-nums" style={{ fontSize: '0.82rem', fontWeight: 800, color: s.c }}>{s.v}</div>
                  <div style={{ fontSize: '0.6rem', fontWeight: 700, color: 'var(--text-muted)' }}>{s.l}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Day / Month Individual Cards */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {dataset.map((row) => {
            const rowKey = row.date || row.month;
            const isOpen = Boolean(expandedCards[rowKey]);
            const isMathMismatch = row.mathCounter !== row.intransit;
            return (
              <div
                key={rowKey}
                style={{
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border-bright)',
                  borderLeft: `4px solid ${row.pnl >= 0 ? 'var(--green)' : 'var(--red)'}`,
                  borderRadius: 13,
                  padding: '11px 12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 9
                }}
              >
                {/* Header: Date + Final PNL + Actual PNL */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div>
                    <div style={{ fontWeight: 900, fontSize: '0.94rem', color: 'var(--text-primary)' }}>
                      {view === 'daily' ? '📅' : '📊'} {rowKey}
                    </div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: 1 }}>
                      Del: <strong style={{ color: 'var(--text-primary)' }}>{formatPercent(row.delPercent)}</strong> · ROAS: <strong style={{ color: 'var(--brand)' }}>{formatNumber(row.deliveredRoas)}</strong>
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div className="tabular-nums" style={{ fontSize: '0.94rem', fontWeight: 900, color: row.pnl >= 0 ? 'var(--green)' : 'var(--red)' }}>
                      {formatCurrency(row.pnl)}
                      {render24hBadge('pnl', row)}
                    </div>
                    <div className="tabular-nums" style={{ fontSize: '0.72rem', fontWeight: 700, color: row.actualPnl >= 0 ? 'var(--green)' : 'var(--red)', opacity: 0.9 }}>
                      Cash: {formatCurrency(row.actualPnl)}
                      {render24hBadge('actualPnl', row)}
                    </div>
                  </div>
                </div>

                {/* Quick 4-Tile Strip (Drillable!) */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 5 }}>
                  {[
                    { id: 'deliveredSale', l: 'Del Sale', v: formatCurrency(row.deliveredSale) },
                    { id: 'landedOrders', l: 'Landed', v: row.landedOrders },
                    { id: 'delivered', l: 'Delivered', v: row.delivered },
                    { id: 'intransit', l: 'Transit', v: row.intransit }
                  ].map((q) => {
                    const clickable = CLICKABLE_IDS.has(q.id);
                    return (
                      <button
                        key={q.id}
                        type="button"
                        onClick={() => clickable && handleDrilldown(row, q.id)}
                        style={{
                          padding: '6px 4px', borderRadius: 8, background: 'var(--bg-elevated)',
                          border: '1px solid var(--border)', textAlign: 'center',
                          cursor: clickable ? 'pointer' : 'default'
                        }}
                      >
                        <div className="tabular-nums" style={{ fontSize: '0.8rem', fontWeight: 800, color: 'var(--text-primary)' }}>{q.v}</div>
                        <div style={{ fontSize: '0.6rem', fontWeight: 700, color: 'var(--text-muted)' }}>{q.l}</div>
                      </button>
                    );
                  })}
                </div>

                {/* Alert Pills (Cost Gaps / Overdue Payouts / Unpaid / Math Mismatch) */}
                {(row.costGaps > 0 || row.overduePayoutCount > 0 || row.overdueReplacementOrders > 0 || row.unpaidAmount > 0 || isMathMismatch) && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    {row.costGaps > 0 && (
                      <button type="button" onClick={() => handleDrilldown(row, 'costGaps')} style={{ padding: '2px 7px', borderRadius: 6, border: '1px solid rgba(239,68,68,0.4)', background: 'rgba(239,68,68,0.12)', color: 'var(--red)', fontSize: '0.67rem', fontWeight: 800, cursor: 'pointer' }}>
                        🛑 {row.costGaps} Cost Gaps →
                      </button>
                    )}
                    {row.overduePayoutCount > 0 && (
                      <button type="button" onClick={() => handleDrilldown(row, 'overduePayoutCount')} style={{ padding: '2px 7px', borderRadius: 6, border: '1px solid rgba(239,68,68,0.4)', background: 'rgba(239,68,68,0.12)', color: 'var(--red)', fontSize: '0.67rem', fontWeight: 800, cursor: 'pointer' }}>
                        ⏰ {row.overduePayoutCount} Overdue 10+ →
                      </button>
                    )}
                    {row.unpaidAmount > 0 && (
                      <button type="button" onClick={() => handleDrilldown(row, 'unpaidAmount')} style={{ padding: '2px 7px', borderRadius: 6, border: '1px solid rgba(245,158,11,0.45)', background: 'rgba(245,158,11,0.12)', color: '#d97706', fontSize: '0.67rem', fontWeight: 800, cursor: 'pointer' }}>
                        💸 Unpaid {formatCurrency(row.unpaidAmount)} →
                      </button>
                    )}
                    {row.overdueReplacementOrders > 0 && (
                      <button type="button" onClick={() => handleDrilldown(row, 'overdueReplacementOrders')} style={{ padding: '2px 7px', borderRadius: 6, border: '1px solid rgba(239,68,68,0.4)', background: 'rgba(239,68,68,0.12)', color: 'var(--red)', fontSize: '0.67rem', fontWeight: 800, cursor: 'pointer' }}>
                        🔄 {row.overdueReplacementOrders} Overdue Repl →
                      </button>
                    )}
                    {isMathMismatch && (
                      <button type="button" onClick={() => handleDrilldown(row, 'mathCounter')} style={{ padding: '2px 7px', borderRadius: 6, border: '1px solid rgba(239,68,68,0.4)', background: 'rgba(239,68,68,0.12)', color: 'var(--red)', fontSize: '0.67rem', fontWeight: 800, cursor: 'pointer' }}>
                        ⚠️ Math {row.mathCounter} ≠ {row.intransit}
                      </button>
                    )}
                  </div>
                )}

                {/* Expand / Collapse All Metrics & Daily Editable Spend */}
                <button
                  type="button"
                  onClick={() => setExpandedCards(prev => ({ ...prev, [rowKey]: !prev[rowKey] }))}
                  style={{
                    width: '100%', padding: '7px 10px', borderRadius: 8,
                    background: 'var(--bg-elevated)', border: '1px solid var(--border)',
                    color: 'var(--text-secondary)', fontSize: '0.73rem', fontWeight: 800, cursor: 'pointer',
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center'
                  }}
                >
                  <span>{isOpen ? '▲ Hide Detailed Metrics' : (view === 'daily' ? '▼ All Metrics & Edit Ad Spend / Expenses' : '▼ View All Metrics & 24h Deltas')}</span>
                  <span>{visibleCols.length - 1}</span>
                </button>

                {isOpen && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 4 }}>
                    {metricGroups.map((grp) => {
                      const grpCols = visibleCols.filter(c => c.group === grp.id);
                      if (grpCols.length === 0) return null;
                      return (
                        <div key={grp.id} style={{ background: 'var(--bg-elevated)', borderRadius: 10, padding: '8px 10px', border: '1px solid var(--border)' }}>
                          <div style={{ fontSize: '0.67rem', fontWeight: 900, color: grp.color, marginBottom: 6, letterSpacing: '0.04em' }}>
                            {grp.title}
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            {grpCols.map((col) => {
                              const isEditable = view === 'daily' && EDITABLE_IDS.has(col.id);
                              const clickable = CLICKABLE_IDS.has(col.id);
                              const info = COLUMN_INFO[col.id];
                              const isPnlCol = col.id === 'pnl' || col.id === 'actualPnl';
                              return (
                                <div key={col.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: '0.78rem', paddingBottom: 4, borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--text-secondary)', fontWeight: 600 }}>
                                    <span>{col.label}</span>
                                    {info && (
                                      <button
                                        type="button"
                                        onClick={() => setActiveColumnInfo({ label: col.label, ...info })}
                                        style={{ width: 16, height: 16, borderRadius: '50%', border: '1px solid var(--border-bright)', background: 'var(--bg-surface)', color: 'var(--text-muted)', fontSize: '0.62rem', fontWeight: 800, cursor: 'pointer', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                                      >
                                        i
                                      </button>
                                    )}
                                  </div>
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                    {isEditable ? (
                                      renderEditable(row, col.id)
                                    ) : clickable ? (
                                      <button
                                        type="button"
                                        onClick={() => handleDrilldown(row, col.id)}
                                        className="tabular-nums"
                                        style={{ background: 'none', border: 'none', padding: '1px 4px', borderBottom: '1px dashed var(--text-muted)', color: 'var(--brand)', fontWeight: 800, fontSize: '0.8rem', cursor: 'pointer' }}
                                      >
                                        {formatColValue(col.id, row[col.id])}
                                      </button>
                                    ) : (
                                      <span
                                        className="tabular-nums"
                                        style={{ fontWeight: isPnlCol ? 900 : 700, color: isPnlCol ? (row[col.id] >= 0 ? 'var(--green)' : 'var(--red)') : 'var(--text-primary)' }}
                                      >
                                        {formatColValue(col.id, row[col.id])}
                                      </span>
                                    )}
                                    {render24hBadge(col.id, row)}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          {dataset.length === 0 && (
            <div style={{ textAlign: 'center', padding: 36, color: 'var(--text-muted)', fontSize: '0.84rem' }}>
              Is date range mein koi P&amp;L data nahi mila.
            </div>
          )}
        </div>

        {renderInfoModal()}
      </>
    );
  }

  // ─── Vertical Layout ────────────────────────────────────────────────────────
  if (tableLayout === 'vertical' && dataset.length > 0) {
    const metricCols = visibleCols.filter(c => c.id !== 'date');
    const vtDataset = summaryRow ? [summaryRow, ...dataset] : dataset;
    const periods = vtDataset.map(r => r.date || r.month);

    const getCellContent = (col, row) => {
      if (view === 'daily' && EDITABLE_IDS.has(col.id) && !row.isSummaryRow) return renderEditable(row, col.id);
      let content = row[col.id];
      if (CURRENCY_IDS.has(col.id)) content = formatCurrency(row[col.id]);
      if (PERCENT_IDS.has(col.id))  content = formatPercent(row[col.id]);
      if (NUMBER_IDS.has(col.id))   content = formatNumber(row[col.id]);
      return content;
    };

    // Inject separator rows before each new group
    const rowsWithSeparators = [];
    let lastGroup = null;
    for (const col of metricCols) {
      if (col.group !== lastGroup) {
        rowsWithSeparators.push({ type: 'separator', group: col.group });
        lastGroup = col.group;
      }
      rowsWithSeparators.push({ type: 'metric', col });
    }

    return (
      <>
        {isMobile && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setMobileDisplayMode('cards')}
              style={{ fontWeight: 800, fontSize: '0.72rem' }}
            >
              📱 Switch Back to Mobile Cards
            </button>
          </div>
        )}
        <style>{`
          .vt-wrap { border-radius: 12px; overflow: hidden; border: 1px solid var(--border); background: var(--bg-surface); }
          .vt-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13px; }

          /* Header */
          .vt-corner { position: sticky; left: 0; z-index: 21; background: var(--bg-elevated); padding: 11px 18px;
            font-size: 0.68rem; font-weight: 700; letter-spacing: 0.08em; color: var(--text-muted);
            text-transform: uppercase; border-bottom: 2px solid var(--border); border-right: 2px solid var(--border); white-space: nowrap; }
          .vt-period { padding: 11px 18px; font-size: 0.72rem; font-weight: 700; letter-spacing: 0.05em;
            text-align: right; text-transform: uppercase; background: var(--bg-elevated);
            color: var(--text-secondary); border-bottom: 2px solid var(--border); white-space: nowrap; }

          /* Separator rows */
          .vt-sep td { padding: 0 !important; border: none !important; height: 36px; }
          .vt-sep-inner { display: flex; align-items: center; gap: 10px; padding: 8px 16px 4px; }
          .vt-badge { display: inline-flex; align-items: center; gap: 6px; padding: 3px 13px 3px 10px;
            border-radius: 20px; font-size: 0.68rem; font-weight: 800; letter-spacing: 0.07em;
            color: #fff; white-space: nowrap; box-shadow: 0 2px 8px rgba(0,0,0,0.3); }
          .vt-sep-line { flex: 1; height: 1px; opacity: 0.5; }

          /* Metric rows */
          .vt-row td { border-bottom: 1px solid rgba(255,255,255,0.035); transition: background 0.1s; }
          .vt-row:hover td { background: rgba(255,255,255,0.035) !important; }

          /* Label sticky cell */
          .vt-label-cell { position: sticky; left: 0; z-index: 18; background: var(--bg-surface);
            border-right: 2px solid var(--border); padding: 0; min-width: 230px; max-width: 280px; }
          .vt-label-inner { display: flex; align-items: center; gap: 7px; padding: 10px 16px;
            font-weight: 600; font-size: 0.8rem; color: var(--text-primary); white-space: nowrap; }
          .vt-info-btn { opacity: 0; transition: opacity 0.15s; cursor: pointer; display: inline-flex;
            align-items: center; justify-content: center; flex-shrink: 0;
            width: 16px; height: 16px; border-radius: 50%; background: var(--bg-elevated);
            border: 1px solid var(--border); font-size: 9px; color: var(--text-secondary); font-weight: bold; }
          .vt-row:hover .vt-info-btn { opacity: 1; }

          /* Data cells */
          .vt-cell { padding: 10px 18px !important; text-align: right !important;
            font-size: 0.82rem; font-weight: 500; white-space: nowrap; }
          .vt-cell.clickable { cursor: pointer; }
          .vt-cell.clickable:hover { background: rgba(255,255,255,0.05) !important; }

          /* PNL highlight rows */
          .vt-pnl-row .vt-label-cell { background: var(--bg-elevated) !important; }
          .vt-pnl-row .vt-label-inner { font-size: 0.85rem; font-weight: 800; }
          .vt-pnl-row .vt-cell { font-size: 0.88rem !important; font-weight: 800 !important; }
        `}</style>

        <div ref={tableContainerRef} className="vt-wrap stat-card" style={{ padding: 0, overflowX: 'auto', overflowY: 'auto', maxHeight: 'calc(100vh - 200px)' }}>
          <table className="vt-table">
            <thead>
              <tr>
                <th className="vt-corner">METRIC</th>
                {periods.map(p => (
                  <th key={p} className="vt-period" style={p === '📊 TOTAL / AVERAGE' ? { background: 'var(--brand-glow)', color: 'var(--brand)', fontWeight: 900, borderLeft: '2px solid var(--brand)', borderRight: '2px solid var(--brand)' } : undefined}>{p}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rowsWithSeparators.map((item, idx) => {
                if (item.type === 'separator') {
                  const gs = GROUP_STYLES[item.group] || GROUP_STYLES.kpi;
                  return (
                    <tr key={`sep-${item.group}`} className="vt-sep">
                      <td colSpan={periods.length + 1}>
                        <div className="vt-sep-inner">
                          <span className="vt-badge" style={{ background: gs.badge }}>{gs.label}</span>
                          <span className="vt-sep-line" style={{ background: gs.border }} />
                        </div>
                      </td>
                    </tr>
                  );
                }

                const { col } = item;
                const info = COLUMN_INFO[col.id];
                const gs = GROUP_STYLES[col.group] || GROUP_STYLES.kpi;
                const isPnl = col.id === 'pnl' || col.id === 'actualPnl';

                return (
                  <tr key={col.id} className={`vt-row${isPnl ? ' vt-pnl-row' : ''}`}>
                    {/* Sticky label */}
                    <td className="vt-label-cell" style={{ background: isPnl ? 'var(--bg-elevated)' : undefined }}>
                      <div className="vt-label-inner">
                        <span style={{ flex: 1, color: isPnl ? gs.accent : undefined }}>{col.label}</span>
                        {info && (
                          <span className="vt-info-btn" onClick={() => setActiveColumnInfo({ label: col.label, ...info })}>i</span>
                        )}
                      </div>
                    </td>

                    {/* Data cells */}
                    {vtDataset.map(row => {
                      const content = getCellContent(col, row);
                      const clickable = CLICKABLE_IDS.has(col.id) && !row.isSummaryRow;
                      const isMathCounter = col.id === 'mathCounter';
                      const isMathMismatch = isMathCounter && (row.mathCounter !== row.intransit);
                      const isAlert = !row.isSummaryRow && (
                        (col.id === 'costGaps'          && row.costGaps > 0) ||
                        (col.id === 'overduePayoutCount' && row.overduePayoutCount > 0) ||
                        (col.id === 'overdueReplacementOrders' && row.overdueReplacementOrders > 0) ||
                        (col.id === 'zeroExpenseCount'  && row.zeroExpenseCount > 0) ||
                        isMathMismatch
                      );
                      const pnlColor = isPnl ? (row[col.id] >= 0 ? '#10b981' : '#ef4444') : (isMathCounter ? (isMathMismatch ? '#ef4444' : '#10b981') : undefined);
                      const isSummary = row.isSummaryRow;

                      return (
                        <td
                          key={row.date || row.month}
                          className={`vt-cell${clickable ? ' clickable' : ''}`}
                          style={{
                            color:      pnlColor || (isAlert ? '#ef4444' : (isSummary ? 'var(--brand)' : undefined)),
                            fontWeight: (isPnl || isMathMismatch || isSummary) ? 800 : isAlert ? 700 : undefined,
                            borderLeft: isSummary ? '2px solid var(--brand)' : `2px solid ${gs.border}`,
                            borderRight: isSummary ? '2px solid var(--brand)' : undefined,
                            background: isSummary ? 'var(--brand-glow)' : undefined
                          }}
                          onClick={() => clickable && handleDrilldown(row, col.id)}
                        >
                          {clickable
                            ? <span style={{ borderBottom: isMathMismatch ? '2px dashed #ef4444' : '1px dashed var(--text-muted)' }}>{isMathMismatch ? `⚠️ ${content}` : content}</span>
                            : content
                          }
                          {!isSummary && render24hBadge(col.id, row)}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {renderInfoModal()}
      </>
    );
  }
  // ─── End Vertical Layout ─────────────────────────────────────────────────────

  return (
    <>
      {isMobile && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => setMobileDisplayMode('cards')}
            style={{ fontWeight: 800, fontSize: '0.72rem' }}
          >
            📱 Switch Back to Mobile Cards
          </button>
        </div>
      )}
      <div ref={tableContainerRef} className="stat-card" style={{ padding: 0, overflowX: 'auto', maxHeight: 'calc(100vh - 220px)', overflowY: 'auto', background: 'var(--bg-surface)', border: '1px solid var(--border)' }}>
      <table className="reports-table">
        <thead>
          <tr style={{ height: 40 }}>
            {columns.find(c => c.id === 'date' && !hiddenColumns.includes('date')) && <th className="sticky-col"></th>}
            {visibleCols.filter(c => c.group === 'income').length > 0 && <th colSpan={visibleCols.filter(c => c.group === 'income').length} className="head-sales" style={{ textAlign: 'center' }}>💸 INCOME</th>}
            {visibleCols.filter(c => c.group === 'expense').length > 0 && <th colSpan={visibleCols.filter(c => c.group === 'expense').length} className="head-out" style={{ textAlign: 'center' }}>📉 EXPENSES</th>}
            {visibleCols.filter(c => c.group === 'profit').length > 0 && <th colSpan={visibleCols.filter(c => c.group === 'profit').length} className="head-pnl" style={{ textAlign: 'center' }}>💰 PROFIT</th>}
            {visibleCols.filter(c => c.group === 'kpi').length > 0 && <th colSpan={visibleCols.filter(c => c.group === 'kpi').length} className="head-kpi" style={{ textAlign: 'center' }}>🛡️ KPIs</th>}
          </tr>
          <tr>
            {visibleCols.map(col => {
              const info = COLUMN_INFO[col.id];
              return (
                <th
                  key={col.id}
                  className={col.id === 'date' ? 'sticky-col' : ''}
                  onClick={() => requestSort(col.id)}
                  style={{ minWidth: getColMinWidth(col) }}
                  title={info ? `${info.description}\nFormula: ${info.formula}` : undefined}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: col.id === 'date' ? 'flex-start' : 'flex-end', gap: 4, width: '100%' }}>
                    <span style={{ flexGrow: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: col.id === 'date' ? 'left' : 'right' }}>
                      {col.label}
                    </span>
                    {info && (
                      <span
                        style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '14px', height: '14px', borderRadius: '50%', background: 'var(--bg-elevated)', border: '1px solid var(--border)', fontSize: '9px', color: 'var(--text-secondary)', marginLeft: '2px', fontWeight: 'bold', flexShrink: 0 }}
                        onClick={(e) => { e.stopPropagation(); setActiveColumnInfo({ label: col.label, ...info }); }}
                      >i</span>
                    )}
                    {sortConfig.key === col.id && (
                      <span style={{ flexShrink: 0, marginLeft: 2 }}>{sortConfig.direction === 'asc' ? '↑' : '↓'}</span>
                    )}
                  </div>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {dataset.map(row => (
            <tr key={row.date || row.month}>
              {visibleCols.map(col => {
                let content = row[col.id];
                let style = {};
                if (col.id === 'date') return <td key={col.id} className="sticky-col">{row.date || row.month}</td>;
                if (CURRENCY_IDS.has(col.id)) content = formatCurrency(row[col.id]);
                if (PERCENT_IDS.has(col.id))  content = formatPercent(row[col.id]);
                if (NUMBER_IDS.has(col.id))   content = formatNumber(row[col.id]);
                if (view === 'daily' && EDITABLE_IDS.has(col.id)) content = renderEditable(row, col.id);

                const isMathCounter = col.id === 'mathCounter';
                const isMathMismatch = isMathCounter && (row.mathCounter !== row.intransit);

                if (col.id === 'pnl')      style = { color: row.pnl >= 0 ? 'var(--green)' : 'var(--red)', fontWeight: 800 };
                if (col.id === 'actualPnl') style = { color: row.actualPnl >= 0 ? 'var(--green)' : 'var(--red)', fontWeight: 800 };
                if (isMathCounter)          style = { color: isMathMismatch ? 'var(--red)' : 'var(--green)', fontWeight: isMathMismatch ? 800 : 700 };

                const isClickable = CLICKABLE_IDS.has(col.id);
                const isAlert = (
                  (col.id === 'costGaps'          && row.costGaps > 0) ||
                  (col.id === 'overduePayoutCount' && row.overduePayoutCount > 0) ||
                  (col.id === 'overdueReplacementOrders' && row.overdueReplacementOrders > 0) ||
                  (col.id === 'zeroExpenseCount'  && row.zeroExpenseCount > 0) ||
                  isMathMismatch
                );

                return (
                  <td
                    key={col.id}
                    style={{
                      ...style,
                      cursor: isClickable ? 'pointer' : 'default',
                      color: isAlert ? 'var(--red)' : style.color,
                      fontWeight: isAlert ? 'bold' : style.fontWeight
                    }}
                    onClick={() => isClickable && handleDrilldown(row, col.id)}
                  >
                    {isClickable ? <span style={{ borderBottom: isMathMismatch ? '2px dashed var(--red)' : '1px dashed var(--text-muted)' }}>{isMathMismatch ? `⚠️ ${content}` : content}</span> : content}
                    {render24hBadge(col.id, row)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
        {summaryRow && (
          <tfoot style={{ position: 'sticky', bottom: 0, zIndex: 25, borderTop: '2px solid var(--brand)', boxShadow: '0 -4px 12px rgba(0,0,0,0.12)' }}>
            <tr style={{ height: 42, background: 'var(--brand-glow)' }}>
              {visibleCols.map(col => {
                let content = summaryRow[col.id];
                let style = { fontWeight: 800, padding: '10px 14px', textAlign: col.id === 'date' ? 'left' : 'right', background: 'var(--brand-glow)' };
                if (col.id === 'date') return (
                  <td
                    key={col.id}
                    className="sticky-col"
                    style={{
                      fontWeight: 900,
                      color: 'var(--brand)',
                      background: 'var(--bg-elevated)',
                      fontSize: '0.85rem',
                      whiteSpace: 'nowrap',
                      position: 'sticky',
                      left: 0,
                      zIndex: 30,
                      boxShadow: '2px 0 4px rgba(0,0,0,0.06)'
                    }}
                  >
                    📊 TOTAL / AVERAGE
                  </td>
                );
                if (CURRENCY_IDS.has(col.id)) content = formatCurrency(summaryRow[col.id]);
                if (PERCENT_IDS.has(col.id))  content = formatPercent(summaryRow[col.id]);
                if (NUMBER_IDS.has(col.id))   content = formatNumber(summaryRow[col.id]);

                const isMathCounter = col.id === 'mathCounter';
                const isMathMismatch = isMathCounter && (summaryRow.mathCounter !== summaryRow.intransit);

                if (col.id === 'pnl')      style = { ...style, color: summaryRow.pnl >= 0 ? 'var(--green)' : 'var(--red)', fontSize: '0.9rem' };
                if (col.id === 'actualPnl') style = { ...style, color: summaryRow.actualPnl >= 0 ? 'var(--green)' : 'var(--red)', fontSize: '0.9rem' };
                if (isMathCounter)          style = { ...style, color: isMathMismatch ? 'var(--red)' : 'var(--green)' };

                return (
                  <td key={col.id} style={style}>
                    {content}
                  </td>
                );
              })}
            </tr>
          </tfoot>
        )}
      </table>
    </div>

    {renderInfoModal()}
  </>
  );
}
