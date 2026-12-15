const NOT_PENDING_OR_CANCELLED_SQL = "LOWER(COALESCE(NULLIF(TRIM(o.delivery_status), ''), 'pending')) NOT IN ('pending', 'cancelled', 'void', 'voided')";
const CONFIRM_SQL = {
  NOT_PENDING_OR_CANCELLED: NOT_PENDING_OR_CANCELLED_SQL,
  INBOUND_EMAIL: `${NOT_PENDING_OR_CANCELLED_SQL} AND LOWER(COALESCE(o.confirm_source, '')) = 'inbound_email'`,
  INBOUND_WA: `${NOT_PENDING_OR_CANCELLED_SQL} AND LOWER(COALESCE(o.confirm_source, '')) IN ('inbound_wa', 'thankyou_inbound')`,
  INBOUND_ALL: `${NOT_PENDING_OR_CANCELLED_SQL} AND LOWER(COALESCE(o.confirm_source, '')) IN ('inbound_email', 'inbound_wa', 'thankyou_inbound')`,
  CS_CONFIRMED: `${NOT_PENDING_OR_CANCELLED_SQL} AND LOWER(COALESCE(o.confirm_source, '')) NOT IN ('inbound_email', 'inbound_wa', 'thankyou_inbound') AND (LOWER(COALESCE(o.confirm_source, '')) = 'cs_call' OR o.id IN (SELECT order_id FROM cs_call_logs WHERE store_id = o.store_id AND outcome = 'confirmed'))`,
  MANUAL_CONFIRMED: `${NOT_PENDING_OR_CANCELLED_SQL} AND LOWER(COALESCE(o.confirm_source, '')) NOT IN ('inbound_email', 'inbound_wa', 'thankyou_inbound', 'cs_call') AND o.id NOT IN (SELECT order_id FROM cs_call_logs WHERE store_id = o.store_id AND outcome = 'confirmed')`,
  ALL_CONFIRMED: NOT_PENDING_OR_CANCELLED_SQL,
};

function getOrderFilters(req) {
  const query = (req && req.query) ? req.query : {};
  const { store_id, status, search, courier, start_date, end_date, global_search } = query;
  let queryParams = [];
  let whereClauses = [];

  if (global_search === 'true') {
    // Cross-store lookup enabled: do not restrict to o.store_id = ?
  } else {
    queryParams.push(Number(store_id) || 1);
    whereClauses.push('o.store_id = ?');
  }

  if (status && status !== 'All Statuses' && status !== '') {
    const s = status.toUpperCase().trim();
    if (s.includes('ACTIVE PIPELINE')) {
      whereClauses.push("o.tracking_number IS NOT NULL AND TRIM(o.tracking_number) NOT IN ('', '—') AND LOWER(COALESCE(o.delivery_status, '')) NOT IN ('delivered', 'return received', 'cancelled', 'returned', 'void', 'voided')");
    } else if (s.includes('UNBOOKED')) {
      whereClauses.push("(o.tracking_number IS NULL OR TRIM(o.tracking_number) IN ('', '—')) AND LOWER(COALESCE(o.delivery_status, 'pending')) NOT IN ('delivered', 'return received', 'cancelled', 'returned', 'void', 'voided')");
    } else if (s.includes('[MISSING PARCEL 7D]')) {
      whereClauses.push("LOWER(COALESCE(o.delivery_status, '')) = 'returned' AND (julianday('now') - julianday(datetime(COALESCE(NULLIF(o.status_date,''), o.order_date)))) >= 7");
    } else if (s.includes('[CONFIRMED TODAY]')) {
      whereClauses.push("(LOWER(COALESCE(o.delivery_status,'')) = 'confirmed' OR (LOWER(COALESCE(o.tags,'')) LIKE '%ready to book%' AND LOWER(COALESCE(o.delivery_status,'pending')) IN ('pending',''))) AND substr(COALESCE(NULLIF(o.status_date,''), NULLIF(o.order_date,''), o.created_timestamp), 1, 10) = date('now', '+5 hours')");
    } else if (s.includes('[BOOKED TODAY]')) {
      whereClauses.push("LOWER(COALESCE(o.delivery_status,'')) = 'booked' AND substr(COALESCE(NULLIF(o.status_date,''), NULLIF(o.order_date,''), o.created_timestamp), 1, 10) = date('now', '+5 hours')");
    } else if (s.includes('[DELIVERED TODAY]')) {
      whereClauses.push("LOWER(COALESCE(o.delivery_status,'')) = 'delivered' AND substr(COALESCE(NULLIF(o.status_date,''), NULLIF(o.order_date,''), o.created_timestamp), 1, 10) = date('now', '+5 hours')");
    } else if (s.includes('[RESTOCKED TODAY]')) {
      whereClauses.push("((LOWER(COALESCE(o.delivery_status,'')) = 'return received' AND substr(COALESCE(NULLIF(o.status_date,''), NULLIF(o.order_date,''), o.created_timestamp), 1, 10) = date('now', '+5 hours')) OR o.id IN (SELECT order_id FROM returns_log WHERE store_id = o.store_id AND substr(created_at, 1, 10) = date('now', '+5 hours')))");
    } else if (s.includes('[CANCELLED TODAY]')) {
      whereClauses.push("LOWER(COALESCE(o.delivery_status,'')) IN ('cancelled','void','voided') AND substr(COALESCE(NULLIF(o.status_date,''), NULLIF(o.order_date,''), o.created_timestamp), 1, 10) = date('now', '+5 hours')");
    } else if (s.includes('[CANCELLED ALL]')) {
      whereClauses.push("LOWER(COALESCE(o.delivery_status,'')) IN ('cancelled','void','voided')");
    } else if (s.includes('[COURIER DISPATCHED]')) {
      whereClauses.push("o.tracking_number IS NOT NULL AND TRIM(o.tracking_number) NOT IN ('', '—') AND LOWER(COALESCE(o.delivery_status, '')) NOT IN ('cancelled', 'void', 'voided')");
    } else if (s.includes('[COURIER DELIVERED]')) {
      whereClauses.push("o.tracking_number IS NOT NULL AND TRIM(o.tracking_number) NOT IN ('', '—') AND LOWER(COALESCE(o.delivery_status, '')) = 'delivered'");
    } else if (s.includes('[COURIER RETURNED]')) {
      whereClauses.push("o.tracking_number IS NOT NULL AND TRIM(o.tracking_number) NOT IN ('', '—') AND LOWER(COALESCE(o.delivery_status, '')) IN ('returned', 'return received')");
    } else if (s.includes('[COURIER MISSING]')) {
      whereClauses.push("o.tracking_number IS NOT NULL AND TRIM(o.tracking_number) NOT IN ('', '—') AND LOWER(COALESCE(o.delivery_status, '')) = 'returned'");
    } else if (s.includes('[COURIER UNPAID]')) {
      whereClauses.push("o.tracking_number IS NOT NULL AND TRIM(o.tracking_number) NOT IN ('', '—') AND LOWER(COALESCE(o.delivery_status, '')) LIKE '%delivered%' AND ABS(COALESCE(o.price, 0) - COALESCE(o.paid_amount, 0)) > 0.9 AND (o.payment_status IS NULL OR o.payment_status NOT IN ('Payment Posted', 'Refunded', 'Returned'))");
    } else if (s.includes('[CS CALLED TODAY]')) {
      whereClauses.push("o.id IN (SELECT order_id FROM cs_call_logs WHERE store_id = o.store_id AND substr(created_at, 1, 10) = date('now', '+5 hours'))");
    } else if (s.includes('[CS CONFIRMED TODAY]')) {
      whereClauses.push("o.id IN (SELECT order_id FROM cs_call_logs WHERE store_id = o.store_id AND substr(created_at, 1, 10) = date('now', '+5 hours') AND outcome = 'confirmed')");
    } else if (s.includes('[CS NO ANSWER TODAY]')) {
      whereClauses.push("o.id IN (SELECT order_id FROM cs_call_logs WHERE store_id = o.store_id AND substr(created_at, 1, 10) = date('now', '+5 hours') AND outcome = 'no_answer')");
    } else if (s.includes('[CS CALLBACK TODAY]')) {
      whereClauses.push("o.id IN (SELECT order_id FROM cs_call_logs WHERE store_id = o.store_id AND substr(created_at, 1, 10) = date('now', '+5 hours') AND outcome = 'callback')");
    } else if (s.includes('[CS CANCELLED TODAY]')) {
      whereClauses.push("o.id IN (SELECT order_id FROM cs_call_logs WHERE store_id = o.store_id AND substr(created_at, 1, 10) = date('now', '+5 hours') AND outcome = 'cancelled')");
    } else if (s.includes('[INBOUND CONFIRMED]')) {
      whereClauses.push(CONFIRM_SQL.INBOUND_ALL);
    } else if (s.includes('[EMAIL CONFIRMED]')) {
      whereClauses.push(CONFIRM_SQL.INBOUND_EMAIL);
    } else if (s.includes('[WA INBOUND CONFIRMED]')) {
      whereClauses.push(CONFIRM_SQL.INBOUND_WA);
    } else if (s.includes('[CS CONFIRMED]')) {
      whereClauses.push(CONFIRM_SQL.CS_CONFIRMED);
    } else if (s.includes('[MANUAL CONFIRMED]')) {
      whereClauses.push(CONFIRM_SQL.MANUAL_CONFIRMED);
    } else if (s.includes('[ALL CONFIRMED]')) {
      whereClauses.push(CONFIRM_SQL.ALL_CONFIRMED);
    } else if (s.includes('[RETURNED]')) {
      whereClauses.push("LOWER(COALESCE(o.delivery_status, '')) IN ('return received', 'returned')");
    } else if (s.includes('[STUCK PIPELINE]')) {
      whereClauses.push(`
        o.tracking_number IS NOT NULL AND TRIM(o.tracking_number) NOT IN ('', '—')
        AND LOWER(COALESCE(o.delivery_status, '')) NOT IN ('delivered','return received','paid','pending','cancelled','returned','void','voided')
        AND datetime(COALESCE(o.status_date, o.order_date)) < datetime('now', '-48 hours')
        AND o.tracking_number NOT IN (SELECT tracking_number FROM blacklist WHERE store_id = o.store_id)
      `);
    } else if (s.includes('[WATCHDOG FRAUD]')) {
      whereClauses.push(`
        o.tracking_number IN (
          SELECT tracking_number 
          FROM watchdog_results 
          WHERE store_id = o.store_id AND verdict LIKE '%FAKE%'
        )
        AND LOWER(COALESCE(o.delivery_status, '')) NOT IN ('delivered', 'returned', 'return received', 'cancelled')
      `);
    } else if (s.includes('[PAID]')) {
      whereClauses.push("o.paid_amount > 0 AND (o.payment_status IN ('Paid', 'Payment Posted') OR LOWER(o.delivery_status) = 'delivered')");
    } else if (s.includes('SURPLUS PAYOUT')) {
      whereClauses.push("o.paid_amount > 0.9 AND ((LOWER(o.delivery_status) = 'delivered' AND (COALESCE(o.paid_amount, 0) - COALESCE(o.price, 0)) > 0.9) OR (LOWER(o.delivery_status) != 'delivered'))");
    } else if (s.includes('[WHATSAPP DELIVERED]')) {
      whereClauses.push("LOWER(COALESCE(o.tags, '')) LIKE '%whatsapp%' AND LOWER(COALESCE(o.tags, '')) NOT LIKE '%whatsapp%funnel%' AND LOWER(COALESCE(o.delivery_status, '')) = 'delivered'");
    } else if (s.includes('[WHATSAPP RETURNED]')) {
      whereClauses.push("LOWER(COALESCE(o.tags, '')) LIKE '%whatsapp%' AND LOWER(COALESCE(o.tags, '')) NOT LIKE '%whatsapp%funnel%' AND LOWER(COALESCE(o.delivery_status, '')) IN ('returned', 'return received')");
    } else if (s.includes('[WHATSAPP ONLY]')) {
      whereClauses.push("LOWER(COALESCE(o.tags, '')) LIKE '%whatsapp%' AND LOWER(COALESCE(o.tags, '')) NOT LIKE '%whatsapp%funnel%'");
    } else if (s.includes('[TAG:PREPAID]')) {
      whereClauses.push("LOWER(COALESCE(o.tags, '')) LIKE '%prepaid%'");
    } else if (s.includes('[TAG:CLAIM]')) {
      whereClauses.push("LOWER(COALESCE(o.tags, '')) LIKE '%claim%'");
    } else if (s.includes('[TAG:LOW_STOCK]')) {
      whereClauses.push("(LOWER(COALESCE(o.tags, '')) LIKE '%low stock%' OR LOWER(COALESCE(o.tags, '')) LIKE '%low_stock%')");
    } else if (s.includes('[DISPATCHED]')) {
      whereClauses.push("LOWER(COALESCE(o.delivery_status, '')) NOT IN ('pending', 'cancelled', 'booked')");
    } else if (s.includes('[REPLACEMENT ONLY]')) {
      whereClauses.push("LOWER(COALESCE(o.tags, '')) LIKE '%replacement%' AND LOWER(COALESCE(o.tags, '')) NOT LIKE '%replacement-cleared%' AND LOWER(COALESCE(o.tags, '')) NOT LIKE '%replacement_cleared%' AND LOWER(COALESCE(o.delivery_status, '')) != 'cancelled'");
    } else if (s.includes('[OVERDUE REPLACEMENT]')) {
      whereClauses.push("LOWER(COALESCE(o.tags, '')) LIKE '%replacement%' AND LOWER(COALESCE(o.tags, '')) NOT LIKE '%replacement-cleared%' AND LOWER(COALESCE(o.tags, '')) NOT LIKE '%replacement_cleared%' AND LOWER(COALESCE(o.delivery_status, '')) != 'cancelled' AND (julianday('now') - julianday(substr(COALESCE(NULLIF(o.order_date,''), o.created_timestamp), 1, 10))) >= 7");
    } else if (s.includes('READY TO BOOK')) {
      whereClauses.push("(LOWER(COALESCE(o.delivery_status, '')) = 'confirmed' OR (LOWER(COALESCE(o.tags, '')) LIKE '%ready to book%' AND LOWER(COALESCE(o.delivery_status, 'pending')) IN ('pending', ''))) AND (o.tracking_number IS NULL OR TRIM(o.tracking_number) IN ('', '—'))");
    } else if (s.includes('NO TRACKING')) {
      whereClauses.push("(o.tracking_number IS NULL OR TRIM(o.tracking_number) IN ('', '—')) AND LOWER(COALESCE(o.delivery_status, '')) != 'cancelled'");
    } else if (s.includes('UNPAID DELIVERED')) {
      whereClauses.push("LOWER(COALESCE(o.delivery_status, '')) LIKE '%delivered%' AND ABS(COALESCE(o.price, 0) - COALESCE(o.paid_amount, 0)) > 0.9 AND (o.payment_status IS NULL OR (o.payment_status != 'Payment Posted' AND o.payment_status != 'Refunded' AND o.payment_status != 'Returned'))");
    } else if (s.includes('ADVANCE VERIFY')) {
      whereClauses.push("o.booked_cod_amount IS NOT NULL AND ABS(COALESCE(o.price, 0) - COALESCE(o.booked_cod_amount, 0)) > 0.9 AND ABS(COALESCE(o.price, 0) - COALESCE(o.paid_amount, 0)) > 0.9 AND LOWER(COALESCE(o.delivery_status, '')) NOT IN ('cancelled', 'returned', 'return received')");
    } else if (s.includes('UNFULFILLED TRACKED')) {
      whereClauses.push("o.tracking_number IS NOT NULL AND TRIM(o.tracking_number) NOT IN ('', '—') AND LOWER(COALESCE(o.delivery_status, '')) != 'cancelled' AND LOWER(COALESCE(o.fulfillment_status, 'unfulfilled')) IN ('', 'unfulfilled', 'partial')");
    } else if (s.includes('MISSING COST')) {
      whereClauses.push("LOWER(COALESCE(o.delivery_status, '')) NOT IN ('cancelled', 'returned', 'return received', 'rto') AND (o.cost IS NULL OR o.cost <= 0) AND COALESCE(o.items_count, 0) > 0");
    } else if (s.includes('OVERDUE PAYOUT')) {
      whereClauses.push("LOWER(COALESCE(o.delivery_status, '')) LIKE '%delivered%' AND ABS(COALESCE(o.price, 0) - COALESCE(o.paid_amount, 0)) > 0.9 AND (o.payment_status IS NULL OR (o.payment_status != 'Payment Posted' AND o.payment_status != 'Refunded' AND o.payment_status != 'Returned')) AND (julianday('now') - julianday(datetime(COALESCE(o.status_date, o.order_date)))) > 10");
    } else if (s.includes('MISSING CHARGES')) {
      whereClauses.push("(o.courier_fee IS NULL OR o.courier_fee < 1) AND LOWER(COALESCE(o.delivery_status, '')) NOT IN ('pending', 'cancelled') AND o.tracking_number IS NOT NULL AND TRIM(o.tracking_number) NOT IN ('', '—')");
    } else if (s.includes('[IN TRANSIT]') || s === 'TRANSIT' || s.includes('IN TRANSIT')) {
      whereClauses.push("LOWER(COALESCE(o.delivery_status, '')) IN ('shipped', 'out for delivery', 'in transit', 'attempted', 'shipper advice', 'return initiated', 'return in transit', 'reattempt requested', 'undelivered', 'dispatched', 'refused', 'delivery under review', 'failed', 'rto')");
    } else {
      const statuses = status.split(',').map(st => st.trim().toLowerCase());
      if (statuses.length > 1) {
        whereClauses.push(`LOWER(COALESCE(o.delivery_status, 'pending')) IN (${statuses.map(() => '?').join(',')})`);
        statuses.forEach(st => queryParams.push(st));
      } else if (statuses[0] === 'pending') {
        whereClauses.push("LOWER(COALESCE(NULLIF(TRIM(o.delivery_status), ''), 'pending')) = 'pending'");
      } else {
        whereClauses.push("LOWER(COALESCE(o.delivery_status, '')) = ?");
        queryParams.push(statuses[0]);
      }
    }
  }

  if (courier) {
    const cLow = courier.toLowerCase().trim();
    if (cLow === 'unassigned') {
      whereClauses.push("(o.courier IS NULL OR TRIM(o.courier) = '')");
    } else {
      whereClauses.push('LOWER(TRIM(o.courier)) = ?');
      queryParams.push(cLow);
    }
  }
  if (start_date) { whereClauses.push("date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) >= ?"); queryParams.push(start_date); }
  if (end_date) { whereClauses.push("date(COALESCE(NULLIF(o.order_date,''), o.created_timestamp)) <= ?"); queryParams.push(end_date); }
  
  if (search && search.trim()) {
    const rawSearch = search.trim();

    // 1. Unify field prefix spacing (e.g. "phone: 0333..." -> "phone:0333...")
    let cleanKw = rawSearch.replace(/\b(phone|city|email|ref|status|note|tag|tags|courier):\s+/gi, '$1:');

    // 2. Normalize phone numbers: if the entire query is digits & phone punctuation (e.g. "+92 333 5149718", "0333 514 9718", "0333-514-9718")
    // Skip phone normalization when comma-separated (bulk order ID search like "1041, 1042")
    const allDigits = cleanKw.replace(/\D/g, '');
    const isPurePhoneOrNumeric = !cleanKw.includes(',') && /^[\d\s+\-().]+$/.test(cleanKw) && allDigits.length >= 7;

    if (isPurePhoneOrNumeric) {
      // Standardize 10+ digit phone numbers to standard 11-digit "03xxxxxxxxx" representation so spaces don't shatter tokens
      if (allDigits.length >= 10) {
        cleanKw = '0' + allDigits.slice(-10);
      } else {
        cleanKw = allDigits;
      }
    } else {
      // 3. For mixed queries (e.g. "Rubab +92 333 5149718"), collapse spaces/hyphens in any embedded phone numbers
      const pakPhoneRegex = /(?:(?:\+|00)?92[\s\-.]*|0)?3\d{2}[\s\-.]*\d{3}[\s\-.]*\d{4}/gi;
      cleanKw = cleanKw.replace(pakPhoneRegex, (m) => {
        const d = m.replace(/\D/g, '');
        return d.length >= 10 ? '0' + d.slice(-10) : d;
      });
    }

    const kw = cleanKw.toLowerCase().replace(/^#/, '');
    if (!kw) return { where: whereClauses.join(' AND '), queryParams };
    
    // Detect Bulk ID Search (Multiple space/comma/newline separated IDs like "#1041, #1042")
    const spaceTokens = kw.split(/[\s,\n\t]+/).map(t => t.replace(/^#/, '').trim()).filter(Boolean);
    const isBulkIDSearch = spaceTokens.length > 1 && spaceTokens.every(t => /^[a-z0-9#-]{3,}$/.test(t) && /\d/.test(t));

    if (isBulkIDSearch) {
      const orClauses = spaceTokens.map(() => "(LOWER(o.tracking_number) = ? OR LTRIM(LOWER(o.ref_number), '#') = ? OR LOWER(o.shopify_order_id) = ?)").join(' OR ');
      whereClauses.push(`(${orClauses})`);
      spaceTokens.forEach(t => queryParams.push(t, t, t));
    } else {
      const tokens = kw.match(/[^\s"']+|"([^"]*)"|'([^']*)'/g) || [];
      tokens.forEach(token => {
        token = token.replace(/['"]/g, '');
        const isNegated = token.startsWith('-');
        const actualToken = isNegated ? token.slice(1) : token;
        if (!actualToken) return;

        let clause = '';
        if (actualToken.includes(':')) {
          const [field, value] = actualToken.split(':');
          const target = ['city','phone','email','courier','ref','status','note','tag','tags'].includes(field) ? field : null;
          if (target === 'city') clause = 'o.city LIKE ?';
          else if (target === 'phone') clause = '(o.phone LIKE ? OR REPLACE(REPLACE(REPLACE(REPLACE(o.phone, \' \', \'\'), \'-\', \'\'), \'+\', \'\'), \'(\', \'\') LIKE ?)';
          else if (target === 'email') clause = 'o.email LIKE ?';
          else if (target === 'courier') clause = 'o.courier LIKE ?';
          else if (target === 'status') clause = 'o.delivery_status LIKE ?';
          else if (target === 'note') clause = 'o.notes LIKE ?';
          else if (target === 'tag' || target === 'tags') clause = 'o.tags LIKE ?';
          else if (target === 'ref') clause = '(o.ref_number LIKE ? OR o.shopify_order_id LIKE ?)';
          
          if (clause) {
            whereClauses.push(isNegated ? `NOT (${clause})` : clause);
            if (target === 'phone') {
              const digits = value.replace(/\D/g, '');
              const cleanVal = digits.length >= 10 ? digits.slice(-10) : digits;
              queryParams.push(`%${cleanVal}%`, `%${cleanVal}%`);
            } else if (target === 'ref') {
              queryParams.push(`%${value}%`, `%${value}%`);
            } else {
              queryParams.push(`%${value}%`);
            }
          }
        } else {
          clause = '(o.tracking_number LIKE ? OR o.customer_name LIKE ? OR o.ref_number LIKE ? OR o.shopify_order_id LIKE ? OR o.phone LIKE ? OR REPLACE(REPLACE(REPLACE(REPLACE(o.phone, \' \', \'\'), \'-\', \'\'), \'+\', \'\'), \'(\', \'\') LIKE ? OR o.email LIKE ? OR o.product_titles LIKE ? OR o.tags LIKE ?)';
          whereClauses.push(isNegated ? `NOT (${clause})` : clause);
          const searchVal = `%${actualToken}%`;
          
          let phoneSearchVal = searchVal;
          let cleanPhoneDigits = searchVal;
          const rawDigits = actualToken.replace(/\D/g, '');
          if (rawDigits.length >= 7 || /^\+?\d+$/.test(actualToken) || (actualToken.startsWith('+') && /^\d+$/.test(actualToken.slice(1)))) {
            const last10 = rawDigits.length >= 10 ? rawDigits.slice(-10) : rawDigits;
            phoneSearchVal = `%${last10}%`;
            cleanPhoneDigits = `%${last10}%`;
          }
          queryParams.push(searchVal, searchVal, searchVal, searchVal, phoneSearchVal, cleanPhoneDigits, searchVal, searchVal, searchVal);
        }
      });
    }
  }

  if (query.tag && query.tag.trim()) {
    whereClauses.push("LOWER(o.tags) LIKE ?");
    queryParams.push(`%${query.tag.trim().toLowerCase()}%`);
  }

  if (query.cs_agent && query.cs_agent.trim()) {
    whereClauses.push("o.id IN (SELECT order_id FROM cs_call_logs WHERE store_id = o.store_id AND substr(created_at, 1, 10) = date('now', '+5 hours') AND LOWER(TRIM(agent_name)) = ?)");
    queryParams.push(query.cs_agent.trim().toLowerCase());
  }

  // Column-specific filters (courier is already handled accurately above including 'Unassigned')
  ['ref_number', 'customer_name', 'city', 'phone', 'email', 'tracking_number', 'notes', 'tags'].forEach(field => {
    if (query[field]) {
      const val = String(query[field]).toLowerCase().trim();
      const terms = (field === 'phone')
        ? val.split(',').map(t => t.trim()).filter(Boolean)
        : val.split(/[\s,]+/).filter(Boolean);

      if (terms.length > 0) {
        if (field === 'phone') {
          const phoneClauses = [];
          terms.forEach(t => {
            const digits = t.replace(/\D/g, '');
            const cleanVal = digits.length >= 10 ? digits.slice(-10) : digits;
            phoneClauses.push('(LOWER(o.phone) LIKE ? OR REPLACE(REPLACE(REPLACE(REPLACE(o.phone, " ", ""), "-", ""), "+", ""), "(", "") LIKE ?)');
            queryParams.push(`%${cleanVal}%`, `%${cleanVal}%`);
          });
          whereClauses.push(`(${phoneClauses.join(' OR ')})`);
        } else {
          const orClauses = terms.map(() => `LOWER(o.${field}) LIKE ?`).join(' OR ');
          whereClauses.push(`(${orClauses})`);
          terms.forEach(t => {
            queryParams.push(`%${t}%`);
          });
        }
      }
    }
  });

  return { where: whereClauses.join(' AND '), queryParams };
}

module.exports = {
  getOrderFilters,
  CONFIRM_SQL,
};
