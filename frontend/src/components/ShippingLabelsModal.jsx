import React, { useEffect, useMemo, useState } from 'react';
import { renderCode128Svg } from '../utils/barcode128';

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getShipperStorageKey(storeId) {
  return `trace_label_shipper_v1_${storeId || 'default'}`;
}

function loadSavedShipperOverride(storeId) {
  try {
    const raw = localStorage.getItem(getShipperStorageKey(storeId));
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function saveShipperOverride(storeId, data) {
  try {
    localStorage.setItem(getShipperStorageKey(storeId), JSON.stringify(data));
  } catch (_) {}
}

function renderCourierWordmark(courierKey, courierLabel) {
  if (courierKey === 'instaworld') {
    return `
      <div class="courier-logo insta-logo">
        <span class="logo-text">InstaWorld</span><span class="logo-dot insta-dot"></span>
      </div>
    `;
  }
  if (courierKey === 'postex') {
    return `
      <div class="courier-logo postex-logo">
        <span class="logo-text">PostEx</span><span class="logo-dot postex-dot"></span>
      </div>
    `;
  }
  return `
    <div class="courier-logo other-logo">
      <span class="logo-text">${escapeHtml(courierLabel || 'COURIER')}</span><span class="logo-dot other-dot"></span>
    </div>
  `;
}

function renderSingleLabelHtml(label, shipperOverride = null) {
  const refCode = String(label.order_ref || '').trim();
  const trackCode = String(label.tracking_number || '').trim();
  const refBarcodeSvg = refCode ? renderCode128Svg(refCode, { height: 22, quietModules: 4 }) : '';
  const trackBarcodeSvg = trackCode ? renderCode128Svg(trackCode, { height: 22, quietModules: 4 }) : '';

  const shipperName = (shipperOverride?.shipper_name || '').trim() || label.shipper_name || 'TRACE.PK';
  const shipperContact = (shipperOverride?.shipper_contact || '').trim() || label.shipper_contact || '—';
  const pickupAddress = (shipperOverride?.pickup_address || '').trim() || label.pickup_address || '—';
  const returnAddress = (shipperOverride?.return_address || '').trim() || label.return_address || pickupAddress || '—';
  const originCity = (shipperOverride?.origin || '').trim() || label.origin || 'Lahore';

  const detailsStr = String(label.order_details || 'General Items').trim();
  const detailsClass = detailsStr.length > 135 ? 'details-val xs' : detailsStr.length > 85 ? 'details-val sm' : 'details-val';
  const addrStr = String(label.delivery_address || '—').trim();
  const addrClass = addrStr.length > 85 ? 'val-bold addr-xs' : 'val-bold addr-sm';

  return `
    <div class="shipping-label">
      <!-- Top Barcode & Logo Strip -->
      <div class="label-header">
        <div class="hdr-logo">
          ${renderCourierWordmark(label.courier_key, label.courier)}
        </div>
        <div class="hdr-bc hdr-bc-ref">
          ${refBarcodeSvg ? `<div class="bc-wrap">${refBarcodeSvg}</div>` : '<div class="bc-missing">NO REF</div>'}
          <div class="bc-caption">${escapeHtml(refCode || '—')}</div>
        </div>
        <div class="hdr-bc hdr-bc-track">
          ${trackBarcodeSvg ? `<div class="bc-wrap">${trackBarcodeSvg}</div>` : '<div class="bc-missing">NOT BOOKED</div>'}
          <div class="bc-caption">${escapeHtml(trackCode || 'UNTRACKED')}</div>
        </div>
        <div class="hdr-hub">
          ${escapeHtml(label.hub_code || 'PAK')}
        </div>
      </div>

      <!-- Exact 3-Section PostEx Table Structure -->
      <table class="label-table">
        <colgroup>
          <col style="width: 11.5%" />
          <col style="width: 27.5%" />
          <col style="width: 12.5%" />
          <col style="width: 23.5%" />
          <col style="width: 10.5%" />
          <col style="width: 14.5%" />
        </colgroup>
        <thead>
          <tr class="sec-hdr">
            <th colspan="2">Consignee Information</th>
            <th colspan="2">Shipment Information</th>
            <th colspan="2">Order Information</th>
          </tr>
        </thead>
        <tbody>
          <!-- Row 1 -->
          <tr>
            <td class="lbl">Name:</td>
            <td class="val-bold">${escapeHtml(label.consignee_name || '—')}</td>
            <td class="lbl">Pieces:</td>
            <td class="val-bold">${escapeHtml(label.pieces || 1)}</td>
            <td colspan="2" rowspan="5" class="qr-cell">
              ${label.qr_svg ? `<div class="qr-box">${label.qr_svg}</div>` : '<div class="qr-placeholder">QR</div>'}
            </td>
          </tr>
          <!-- Row 2 -->
          <tr>
            <td class="lbl">Contact:</td>
            <td class="val-bold">${escapeHtml(label.consignee_phone || '—')}</td>
            <td class="lbl">Order Ref:</td>
            <td class="val-bold">${escapeHtml(refCode || '—')}</td>
          </tr>
          <!-- Row 3 -->
          <tr>
            <td class="lbl" rowspan="2">Delivery<br/>Address:</td>
            <td class="${addrClass}" rowspan="2">${escapeHtml(addrStr)}</td>
            <td class="lbl">Tracking No:</td>
            <td class="val-bold mono">${escapeHtml(trackCode || '—')}</td>
          </tr>
          <!-- Row 4 -->
          <tr>
            <td class="lbl">Origin:</td>
            <td class="val-bold">${escapeHtml(originCity)}</td>
          </tr>
          <!-- Row 5 -->
          <tr>
            <th colspan="2" class="sub-hdr">Shipper Information</th>
            <td class="lbl">Destination:</td>
            <td class="val-bold">${escapeHtml(label.destination || '—')}</td>
          </tr>
          <!-- Row 6 -->
          <tr>
            <td class="lbl">Name:</td>
            <td class="val-bold">${escapeHtml(shipperName)}</td>
            <td class="lbl">Return City:</td>
            <td class="val-bold">${escapeHtml(label.return_city || '')}</td>
            <td class="lbl">Amount:</td>
            <td class="val-bold amt-val">${escapeHtml(label.amount_formatted || '0.00/-')}</td>
          </tr>
          <!-- Row 7 -->
          <tr>
            <td class="lbl">Contact:</td>
            <td class="val-bold">${escapeHtml(shipperContact)}</td>
            <td class="lbl" rowspan="3" style="vertical-align:top;">Remarks:</td>
            <td class="val-bold remarks-val" rowspan="3" style="vertical-align:top;">${escapeHtml(label.remarks || '')}</td>
            <td class="lbl">Date:</td>
            <td class="val-bold">${escapeHtml(label.date_formatted || '')}</td>
          </tr>
          <!-- Row 8 -->
          <tr>
            <td class="lbl">Pickup<br/>Address:</td>
            <td class="val-bold addr-sm">${escapeHtml(pickupAddress)}</td>
            <td class="lbl" rowspan="2">Order Type:</td>
            <td class="val-bold" rowspan="2">${escapeHtml(label.order_type || 'Normal')}</td>
          </tr>
          <!-- Row 9 -->
          <tr>
            <td class="lbl">Return<br/>Address:</td>
            <td class="val-bold addr-sm">${escapeHtml(returnAddress)}</td>
          </tr>
          <!-- Row 10: Order Details Full-Width -->
          <tr class="details-row">
            <td class="lbl">Order Details:</td>
            <td colspan="5" class="${detailsClass}">${escapeHtml(detailsStr)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  `;
}

/**
 * Shared single-source A4 3-Up Shipping Labels HTML builder (identical for Preview & Printer!)
 */
export function buildShippingLabelsHtml(labels, { showCutLines = true, shipperOverride = null, forPrint = false } = {}) {
  const pages = [];
  for (let i = 0; i < labels.length; i += 3) {
    pages.push(labels.slice(i, i + 3));
  }

  const pagesHtml = pages.map((pageLabels, pIdx) => {
    const slotsHtml = pageLabels.map((lbl, sIdx) => {
      const cutDivider = showCutLines && sIdx < pageLabels.length - 1
        ? '<div class="cut-line"><span>✂</span></div>'
        : '<div class="label-gap"></div>';
      return `${renderSingleLabelHtml(lbl, shipperOverride)}${sIdx < pageLabels.length - 1 ? cutDivider : ''}`;
    }).join('');

    return `
      <div class="a4-sheet ${pIdx < pages.length - 1 ? 'page-break' : ''}">
        ${!forPrint ? `<div class="sheet-badge">A4 Page ${pIdx + 1} of ${pages.length} · ${pageLabels.length} Label${pageLabels.length > 1 ? 's' : ''}</div>` : ''}
        <div class="sheet-inner">
          ${slotsHtml}
        </div>
      </div>
    `;
  }).join('');

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Shipping Labels (${labels.length}) — A4 3-Up</title>
  <style>
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    @page { size: A4 portrait; margin: 5mm 6mm; }
    html, body {
      margin: 0;
      padding: 0;
      font-family: Arial, Helvetica, 'Inter', sans-serif;
      color: #000;
      background: ${forPrint ? '#ffffff' : '#1e293b'};
    }
    body {
      padding: ${forPrint ? '0' : '18px 14px 36px'};
      display: ${forPrint ? 'block' : 'flex'};
      flex-direction: column;
      align-items: center;
      gap: ${forPrint ? '0' : '22px'};
    }
    .a4-sheet {
      width: ${forPrint ? '100%' : '210mm'};
      min-height: ${forPrint ? 'auto' : '297mm'};
      background: #ffffff;
      position: relative;
      ${forPrint ? 'padding: 0;' : 'padding: 6mm 7mm; box-shadow: 0 14px 38px rgba(0,0,0,0.45); border-radius: 3px;'}
    }
    .sheet-badge {
      position: absolute;
      top: -22px;
      left: 0;
      font-size: 11px;
      font-weight: 700;
      color: #cbd5e1;
      letter-spacing: 0.03em;
    }
    .sheet-inner {
      display: flex;
      flex-direction: column;
      width: 100%;
    }
    .shipping-label {
      width: 100%;
      height: 91mm;
      max-height: 91mm;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      background: #fff;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .label-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0.8mm 1.5mm 1.2mm;
      height: 11.8mm;
      flex-shrink: 0;
      gap: 2.5mm;
    }
    .hdr-logo {
      width: 19%;
      display: flex;
      align-items: center;
    }
    .courier-logo {
      display: inline-flex;
      align-items: baseline;
      line-height: 1;
    }
    .logo-text {
      font-family: 'Arial Black', Arial, sans-serif;
      font-weight: 900;
      font-size: 25px;
      letter-spacing: -0.04em;
      color: #000;
    }
    .insta-logo .logo-text {
      font-size: 18px;
      letter-spacing: -0.03em;
    }
    .other-logo .logo-text {
      font-size: 17px;
    }
    .logo-dot {
      display: inline-block;
      width: 6px;
      height: 6px;
      margin-left: 1.5px;
      border-radius: 0.5px;
    }
    .postex-dot { background: #a3e635; }
    .insta-dot { background: #0ea5e9; }
    .other-dot { background: #6366f1; }

    .hdr-bc {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
    }
    .hdr-bc-ref { width: 20%; }
    .hdr-bc-track { width: 30%; }
    .hdr-bc-ref .bc-wrap { width: 26mm; max-width: 100%; margin: 0 auto; }
    .hdr-bc-track .bc-wrap { width: 37mm; max-width: 100%; margin: 0 auto; }
    .bc-caption {
      font-size: 10px;
      font-weight: 700;
      color: #000;
      letter-spacing: 0.02em;
      margin-top: 1.5px;
      line-height: 1;
    }
    .bc-missing {
      font-size: 9px;
      font-weight: 800;
      color: #dc2626;
      border: 1px dashed #dc2626;
      padding: 3px 8px;
    }
    .hdr-hub {
      width: 22%;
      text-align: center;
      font-size: 12.5px;
      font-weight: 800;
      color: #000;
      letter-spacing: 0.02em;
    }

    .label-table {
      width: 100%;
      flex: 1;
      border-collapse: collapse;
      table-layout: fixed;
      border: 1px solid #b5b5b5;
      font-size: 10.8px;
      line-height: 1.16;
    }
    .label-table th, .label-table td {
      border: 1px solid #c2c2c2;
      padding: 1.8px 4px;
      vertical-align: middle;
      overflow: hidden;
      word-wrap: break-word;
    }
    .sec-hdr th, .sub-hdr {
      background: #d9d9d9 !important;
      color: #000 !important;
      font-weight: 700;
      text-align: center;
      font-size: 11px;
      padding: 2.2px 4px;
    }
    .lbl {
      color: #111;
      font-weight: 400;
      font-size: 10px;
      line-height: 1.12;
    }
    .val-bold {
      color: #000;
      font-weight: 700;
      font-size: 11px;
      line-height: 1.15;
    }
    .mono { font-family: Arial, Helvetica, sans-serif; letter-spacing: 0.01em; }
    .amt-val { font-size: 11.2px; }
    .addr-sm { font-size: 9.8px; line-height: 1.14; }
    .addr-xs { font-size: 8.8px; line-height: 1.10; }
    .remarks-val { font-size: 10.2px; line-height: 1.15; }
    .qr-cell {
      text-align: center;
      vertical-align: middle !important;
      padding: 2.5px !important;
      background: #fff;
    }
    .qr-box {
      width: 19.5mm;
      height: 19.5mm;
      margin: 0 auto;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .qr-box svg {
      width: 100%;
      height: 100%;
      display: block;
    }
    .qr-placeholder {
      width: 19mm;
      height: 19mm;
      border: 1px dashed #999;
      margin: 0 auto;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 10px;
      color: #666;
    }
    .details-row td {
      padding: 2.2px 4px;
      vertical-align: middle;
      min-height: 7.5mm;
    }
    .details-val {
      font-weight: 700;
      font-size: 10.5px;
      line-height: 1.16;
      color: #000;
    }
    .details-val.sm { font-size: 9.5px; line-height: 1.14; }
    .details-val.xs { font-size: 8.6px; line-height: 1.10; }

    .cut-line {
      height: 3.8mm;
      display: flex;
      align-items: center;
      position: relative;
    }
    .cut-line::before {
      content: '';
      position: absolute;
      left: 0;
      right: 0;
      top: 50%;
      border-top: 1px dashed #9ca3af;
    }
    .cut-line span {
      position: relative;
      background: #fff;
      padding: 0 3px;
      font-size: 8.5px;
      color: #6b7280;
      margin-left: 2px;
    }
    .label-gap { height: 3.8mm; }
    .page-break { page-break-after: always; break-after: page; }

    @media print {
      html, body { background: #fff !important; padding: 0 !important; display: block !important; }
      .a4-sheet { width: 100% !important; min-height: auto !important; padding: 0 !important; box-shadow: none !important; margin: 0 !important; }
      .sheet-badge { display: none !important; }
    }
  </style>
</head>
<body>
  ${pagesHtml}
  ${forPrint ? '<script>window.onload = function() { setTimeout(function() { window.focus(); window.print(); }, 180); };</script>' : ''}
</body>
</html>`;
}

export default function ShippingLabelsModal({
  show,
  onClose,
  orderIds = [],
  todayOnly = false,
  activeStore = null,
  addToast,
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [allLabels, setAllLabels] = useState([]);
  const [courierTab, setCourierTab] = useState('all'); // 'all' | 'postex' | 'instaworld'
  const [skipUntracked, setSkipUntracked] = useState(true);
  const [showCutLines, setShowCutLines] = useState(true);
  const [showShipperEditor, setShowShipperEditor] = useState(false);
  const [shipperOverride, setShipperOverride] = useState(() => loadSavedShipperOverride(activeStore?.id) || {
    shipper_name: '',
    shipper_contact: '',
    pickup_address: '',
    return_address: '',
    origin: '',
  });

  useEffect(() => {
    setShipperOverride(loadSavedShipperOverride(activeStore?.id) || {
      shipper_name: '',
      shipper_contact: '',
      pickup_address: '',
      return_address: '',
      origin: '',
    });
  }, [activeStore?.id]);

  useEffect(() => {
    if (!show) return;
    const hasIds = Array.isArray(orderIds) && orderIds.length > 0;
    if (!hasIds && !todayOnly) return;

    let cancelled = false;
    setLoading(true);
    setError('');
    setCourierTab('all');

    const apiUrl = import.meta.env.VITE_API_URL || '';
    const token = localStorage.getItem('trace_token') || localStorage.getItem('token') || '';
    fetch(`${apiUrl}/api/orders/shipping-labels`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(hasIds ? { ids: orderIds } : { store_id: activeStore?.id || 1, today_only: true }),
    })
      .then(async (r) => {
        const json = await r.json().catch(() => ({}));
        if (!r.ok || !json.success) throw new Error(json.error || 'Failed to load shipping labels');
        return json;
      })
      .then((json) => {
        if (cancelled) return;
        const list = Array.isArray(json.labels) ? json.labels : [];
        setAllLabels(list);
        // Auto-uncheck skipUntracked if NONE of the selected orders have tracking so user can still inspect
        const hasAnyTracked = list.some((l) => l.has_tracking);
        setSkipUntracked(hasAnyTracked);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => { cancelled = true; };
  }, [show, orderIds, todayOnly, activeStore?.id]);

  useEffect(() => {
    if (!show) return;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [show, onClose]);

  const counts = useMemo(() => {
    const base = skipUntracked ? allLabels.filter((l) => l.has_tracking) : allLabels;
    return {
      all: base.length,
      postex: base.filter((l) => l.courier_key === 'postex').length,
      instaworld: base.filter((l) => l.courier_key === 'instaworld').length,
      untracked: allLabels.filter((l) => !l.has_tracking).length,
    };
  }, [allLabels, skipUntracked]);

  const visibleLabels = useMemo(() => {
    const base = skipUntracked ? allLabels.filter((l) => l.has_tracking) : allLabels;
    if (courierTab === 'all') return base;
    return base.filter((l) => l.courier_key === courierTab);
  }, [allLabels, skipUntracked, courierTab]);

  const totalPages = Math.ceil(visibleLabels.length / 3);

  const previewHtml = useMemo(() => {
    if (visibleLabels.length === 0) return '';
    return buildShippingLabelsHtml(visibleLabels, {
      showCutLines,
      shipperOverride,
      forPrint: false,
    });
  }, [visibleLabels, showCutLines, shipperOverride]);

  const handlePrintNow = () => {
    if (visibleLabels.length === 0) {
      addToast?.('Print karne ke liye koi booked order label maujood nahi hai', 'warning');
      return;
    }
    const win = window.open('', '_blank', 'width=960,height=1040');
    if (!win) {
      addToast?.('Popup blocked! Browser me popups allow karein taake printer khul sake.', 'error');
      return;
    }
    const printHtml = buildShippingLabelsHtml(visibleLabels, {
      showCutLines,
      shipperOverride,
      forPrint: true,
    });
    win.document.open();
    win.document.write(printHtml);
    win.document.close();
  };

  const updateShipperField = (field, val) => {
    setShipperOverride((prev) => {
      const next = { ...prev, [field]: val };
      saveShipperOverride(activeStore?.id, next);
      return next;
    });
  };

  if (!show) return null;

  const firstLbl = allLabels[0] || {};

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 3400,
        background: 'rgba(15, 23, 42, 0.78)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 14,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 1120,
          height: '92dvh',
          maxHeight: '92dvh',
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-bright)',
          borderRadius: 16,
          boxShadow: '0 24px 64px rgba(0,0,0,0.45)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Top Studio Toolbar */}
        <div
          style={{
            padding: '12px 18px',
            background: 'var(--bg-elevated)',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h3 style={{ margin: 0, fontSize: '1.02rem', fontWeight: 900, color: 'var(--text-primary)' }}>
                🏷️ Shipping Labels Preview (A4 · 3 Labels / Page)
              </h3>
              {!loading && visibleLabels.length > 0 && (
                <span
                  style={{
                    fontSize: '0.74rem',
                    fontWeight: 800,
                    padding: '3px 10px',
                    borderRadius: 99,
                    background: 'rgba(16,185,129,0.14)',
                    color: '#10b981',
                    border: '1px solid rgba(16,185,129,0.4)',
                  }}
                >
                  {visibleLabels.length} Label{visibleLabels.length > 1 ? 's' : ''} · {totalPages} A4 Page{totalPages > 1 ? 's' : ''}
                </span>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setShowShipperEditor((v) => !v)}
                style={{ fontWeight: 700 }}
                title="Shipper Name, Contact, Pickup & Return Address customize karein"
              >
                ⚙️ {showShipperEditor ? 'Hide Shipper' : 'Shipper Info'}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={loading || visibleLabels.length === 0}
                onClick={handlePrintNow}
                style={{
                  background: '#16a34a',
                  borderColor: '#16a34a',
                  fontWeight: 800,
                  padding: '7px 16px',
                  fontSize: '0.82rem',
                }}
              >
                🖨️ Print Labels ({visibleLabels.length})
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
                ✕ Close
              </button>
            </div>
          </div>

          {/* Courier Tabs + Options Row */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {[
                { id: 'all', label: `All (${counts.all})` },
                ...(counts.postex > 0 ? [{ id: 'postex', label: `⚡ PostEx (${counts.postex})` }] : []),
                ...(counts.instaworld > 0 ? [{ id: 'instaworld', label: `🌐 Instaworld (${counts.instaworld})` }] : []),
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setCourierTab(t.id)}
                  style={{
                    padding: '4px 11px',
                    borderRadius: 99,
                    fontSize: '0.74rem',
                    fontWeight: 800,
                    cursor: 'pointer',
                    border: `1px solid ${courierTab === t.id ? 'var(--brand)' : 'var(--border-bright)'}`,
                    background: courierTab === t.id ? 'var(--brand)' : 'var(--bg-surface)',
                    color: courierTab === t.id ? '#fff' : 'var(--text-primary)',
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', fontSize: '0.74rem', color: 'var(--text-secondary)', fontWeight: 700 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                <input type="checkbox" checked={showCutLines} onChange={(e) => setShowCutLines(e.target.checked)} />
                <span>✂️ Cut Guides</span>
              </label>
              {counts.untracked > 0 && (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', color: '#d97706' }}>
                  <input type="checkbox" checked={skipUntracked} onChange={(e) => setSkipUntracked(e.target.checked)} />
                  <span>Skip {counts.untracked} Unbooked Order{counts.untracked > 1 ? 's' : ''}</span>
                </label>
              )}
            </div>
          </div>

          {/* Optional Shipper Info Override Drawer (auto-remembered per store) */}
          {showShipperEditor && (
            <div
              style={{
                background: 'var(--bg-surface)',
                border: '1px solid var(--border)',
                borderRadius: 10,
                padding: 10,
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                gap: 8,
              }}
            >
              <div>
                <label className="form-label" style={{ fontSize: '0.67rem' }}>Shipper Name</label>
                <input
                  className="form-input"
                  style={{ padding: '5px 8px', fontSize: '0.78rem' }}
                  placeholder={firstLbl.shipper_name || 'TRACE.PK'}
                  value={shipperOverride.shipper_name || ''}
                  onChange={(e) => updateShipperField('shipper_name', e.target.value)}
                />
              </div>
              <div>
                <label className="form-label" style={{ fontSize: '0.67rem' }}>Shipper Contact</label>
                <input
                  className="form-input"
                  style={{ padding: '5px 8px', fontSize: '0.78rem' }}
                  placeholder={firstLbl.shipper_contact || '03034070779'}
                  value={shipperOverride.shipper_contact || ''}
                  onChange={(e) => updateShipperField('shipper_contact', e.target.value)}
                />
              </div>
              <div>
                <label className="form-label" style={{ fontSize: '0.67rem' }}>Origin City</label>
                <input
                  className="form-input"
                  style={{ padding: '5px 8px', fontSize: '0.78rem' }}
                  placeholder={firstLbl.origin || 'Lahore'}
                  value={shipperOverride.origin || ''}
                  onChange={(e) => updateShipperField('origin', e.target.value)}
                />
              </div>
              <div>
                <label className="form-label" style={{ fontSize: '0.67rem' }}>Pickup Address</label>
                <input
                  className="form-input"
                  style={{ padding: '5px 8px', fontSize: '0.78rem' }}
                  placeholder={firstLbl.pickup_address || 'Sohail Tower, New Anarkali Bazaar, Lahore'}
                  value={shipperOverride.pickup_address || ''}
                  onChange={(e) => updateShipperField('pickup_address', e.target.value)}
                />
              </div>
              <div>
                <label className="form-label" style={{ fontSize: '0.67rem' }}>Return Address</label>
                <input
                  className="form-input"
                  style={{ padding: '5px 8px', fontSize: '0.78rem' }}
                  placeholder={firstLbl.return_address || 'Sohail Tower, New Anarkali Bazaar, Lahore'}
                  value={shipperOverride.return_address || ''}
                  onChange={(e) => updateShipperField('return_address', e.target.value)}
                />
              </div>
            </div>
          )}
        </div>

        {/* Live WYSIWYG A4 Print Preview Pane */}
        <div style={{ flex: 1, minHeight: 0, background: '#1e293b', position: 'relative' }}>
          {loading ? (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#cbd5e1', fontSize: '0.94rem', fontWeight: 700 }}>
              ⏳ Generating A4 Shipping Labels + Barcodes & QR Codes...
            </div>
          ) : error ? (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fca5a5', padding: 24, textAlign: 'center', fontWeight: 700 }}>
              ❌ {error}
            </div>
          ) : visibleLabels.length === 0 ? (
            <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: '#cbd5e1', padding: 28, textAlign: 'center', gap: 10 }}>
              <div style={{ fontSize: '2rem' }}>🏷️</div>
              <div style={{ fontSize: '0.96rem', fontWeight: 800 }}>
                {todayOnly ? 'Aaj koi booked order nahi mila.' : 'Selected orders me koi booked/tracked order nahi hai.'}
              </div>
              <div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                Pehle orders ko PostEx ya Instaworld par book karein, phir yahin se 1-click A4 labels preview & print karein.
              </div>
            </div>
          ) : (
            <iframe
              title="A4 Shipping Labels Preview"
              srcDoc={previewHtml}
              style={{
                width: '100%',
                height: '100%',
                border: 'none',
                display: 'block',
                background: '#1e293b',
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
