import { useState } from 'react'

const GUIDE_TABS = [
  { id: 'exchange', icon: '🔄', label: 'Exchange & Partial Return' },
  { id: 'replacement', icon: '🏷️', label: 'Replacement Tag & 7-Day Rule' },
  { id: 'rto', icon: '📦', label: 'Full RTO Scanner & Queue' },
  { id: 'matrix', icon: '⚖️', label: 'Decision Matrix & Mistakes' }
]

export function ExchangeQuickBanner({ onOpenFullGuide, activeReplCount = 0, overdueReplCount = 0 }) {
  const [collapsed, setCollapsed] = useState(false)

  return (
    <div style={{
      background: 'linear-gradient(135deg, rgba(168, 85, 247, 0.08), rgba(59, 130, 246, 0.05))',
      border: '1px solid rgba(168, 85, 247, 0.25)',
      borderRadius: 12,
      padding: collapsed ? '10px 14px' : '12px 16px',
      display: 'flex',
      flexDirection: 'column',
      gap: 10
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{
            width: 24, height: 24, borderRadius: 7,
            background: 'rgba(168, 85, 247, 0.16)', color: 'var(--brand)',
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.85rem'
          }}>
            💡
          </span>
          <span style={{ fontWeight: 800, fontSize: '0.84rem', color: 'var(--text-primary)' }}>
            Quick SOP: How to Process Exchanges &amp; Replacements Safely
          </span>
          {overdueReplCount > 0 && (
            <span style={{
              fontSize: '0.68rem', fontWeight: 800, padding: '2px 8px', borderRadius: 99,
              background: 'rgba(239, 68, 68, 0.12)', color: '#ef4444', border: '1px solid rgba(239, 68, 68, 0.3)'
            }}>
              🔴 {overdueReplCount} Overdue (&ge;7d)
            </span>
          )}
          {overdueReplCount === 0 && activeReplCount > 0 && (
            <span style={{
              fontSize: '0.68rem', fontWeight: 700, padding: '2px 8px', borderRadius: 99,
              background: 'rgba(245, 158, 11, 0.12)', color: '#d97706', border: '1px solid rgba(245, 158, 11, 0.3)'
            }}>
              🏷️ {activeReplCount} Open Replacement{activeReplCount > 1 ? 's' : ''}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onOpenFullGuide}
            style={{ fontSize: '0.74rem', padding: '4px 10px', fontWeight: 700 }}
          >
            📖 Full Exchange SOP
          </button>
          <button
            type="button"
            onClick={() => setCollapsed(v => !v)}
            style={{
              background: 'none', border: 'none', color: 'var(--text-muted)',
              fontSize: '0.74rem', fontWeight: 700, cursor: 'pointer', padding: '4px 6px'
            }}
          >
            {collapsed ? 'Show Tips ▾' : 'Hide ▴'}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: 10,
          fontSize: '0.75rem',
          lineHeight: 1.45,
          color: 'var(--text-secondary)'
        }}>
          <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 9, padding: '8px 11px' }}>
            <div style={{ fontWeight: 800, color: 'var(--text-primary)', marginBottom: 2 }}>1. Search ORIGINAL Delivered Order</div>
            <div>Hamesha purana <strong>Delivered</strong> order load karein (naya <code>replacement</code> order nahi). Original order Delivered hi rahega — PNL safe!</div>
          </div>
          <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 9, padding: '8px 11px' }}>
            <div style={{ fontWeight: 800, color: 'var(--text-primary)', marginBottom: 2 }}>2. Tick Only Returned Item + QC</div>
            <div>Sellable item par <strong>Good — Restock</strong> chunein (Shopify + ERP FIFO stock +qty). Faulty item par <strong>Damaged</strong> chunein (stock inflate nahi hoga).</div>
          </div>
          <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 9, padding: '8px 11px' }}>
            <div style={{ fontWeight: 800, color: 'var(--text-primary)', marginBottom: 2 }}>3. Keep Shipping &amp; Auto-Clear Tag</div>
            <div>Exchange me <strong>Yes — Keep Delivery Charges</strong> rakhein aur linked order ka <code>replacement</code> tag tick rakh kar 1-click clear karein.</div>
          </div>
        </div>
      )}
    </div>
  )
}

export default function ReturnsGuidePanel({ initialSection = 'exchange', onJumpToTab, onClose, asModal = false }) {
  const [section, setSection] = useState(initialSection)

  const content = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Header */}
      <div style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12,
        paddingBottom: 14, borderBottom: '1px solid var(--border)'
      }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: '1.3rem' }}>📖</span>
            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: 'var(--text-primary)' }}>
              Smart Returns, Exchange &amp; Replacement SOP Guide
            </h2>
          </div>
          <p style={{ margin: '4px 0 0', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
            Step-by-step operational manual for Warehouse, CS &amp; Accounts teams — ensures zero stock leakage, clean Shopify inventory, and accurate PNL.
          </p>
        </div>
        {asModal && onClose && (
          <button
            type="button"
            onClick={onClose}
            className="btn btn-secondary btn-sm"
            style={{ fontWeight: 700, padding: '6px 12px' }}
          >
            ✕ Close
          </button>
        )}
      </div>

      {/* Section Pill Switcher */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {GUIDE_TABS.map(t => {
          const active = section === t.id
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSection(t.id)}
              style={{
                padding: '8px 14px',
                borderRadius: 10,
                fontSize: '0.78rem',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                background: active ? 'var(--brand)' : 'var(--bg-elevated)',
                color: active ? '#ffffff' : 'var(--text-secondary)',
                border: `1px solid ${active ? 'var(--brand)' : 'var(--border)'}`,
                transition: 'all 0.15s ease'
              }}
            >
              <span>{t.icon}</span>
              <span>{t.label}</span>
            </button>
          )
        })}
      </div>

      {/* TAB 1: EXCHANGE & PARTIAL RETURN */}
      {section === 'exchange' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Golden Rule Callout */}
          <div style={{
            padding: '14px 16px',
            borderRadius: 12,
            background: 'rgba(168, 85, 247, 0.08)',
            border: '1px solid rgba(168, 85, 247, 0.3)',
            display: 'flex',
            gap: 12,
            alignItems: 'flex-start'
          }}>
            <div style={{ fontSize: '1.35rem', lineHeight: 1 }}>🛡️</div>
            <div style={{ fontSize: '0.8rem', lineHeight: 1.5, color: 'var(--text-primary)' }}>
              <div style={{ fontWeight: 800, marginBottom: 3 }}>Golden Rule of Exchange &amp; Partial Returns</div>
              <div>
                Jab customer size exchange ya partial return bhejta hai, to <strong>KABHI bhi Barcode Scanner se scan na karein</strong> (Scanner poora order <code>Return Received</code> bana deta hai aur courier payout reconcile kharab hota hai). Hamesha <strong>🔄 Exchange &amp; Replacement</strong> tab use karein aur <strong>ORIGINAL Delivered order</strong> select karein — order ka status <code>Delivered</code> hi rehta hai aur sirf wapas aane wala item restock hota hai!
              </div>
            </div>
          </div>

          {/* 5-Step Visual Playbook */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
            {[
              {
                step: 'STEP 1',
                title: 'Inspect Physical Parcel (QC)',
                color: '#3b82f6',
                body: 'Warehouse me customer ka return parcel khol kar item, size/variant aur condition check karein: kya ye fresh sellable hai (Good) ya damaged/used hai (Damaged)?'
              },
              {
                step: 'STEP 2',
                title: 'Load ORIGINAL Delivered Order',
                color: '#8b5cf6',
                body: 'Active Replacements Watchlist me "🔄 Load Original Order" click karein — ya Order Ref (#TR...), Tracking #, ya Phone number se purana Delivered order search karein.'
              },
              {
                step: 'STEP 3',
                title: 'Pick ONLY Returned Item(s) & QC',
                color: '#10b981',
                body: 'Multi-item order me sirf wapas aane wale item ka checkbox tick karein aur exact Return Qty daalein. QC dropdown me Good-Restock, Log Only, ya Damaged chunein.'
              },
              {
                step: 'STEP 4',
                title: 'Set Delivery Charges Correctly',
                color: '#f59e0b',
                body: 'Customer ne delivery fee di ho ya partial return ho → "✅ Yes — Keep Delivery Charges". Poora order return aur koi shipping nahi mili → "❌ No — Zero Out Shipping".'
              },
              {
                step: 'STEP 5',
                title: 'Clear Linked Replacement Tag & Save',
                color: '#ec4899',
                body: 'Amber box me customer ka naya "replacement" order auto-detect hoga. Checkbox tick rakh kar "Process Partial Return" click karein → Shopify Restock + FIFO + Tag Clear ek sath!'
              }
            ].map(card => (
              <div
                key={card.step}
                style={{
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border)',
                  borderTop: `3px solid ${card.color}`,
                  borderRadius: 11,
                  padding: '13px 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6
                }}
              >
                <span style={{
                  fontSize: '0.66rem', fontWeight: 800, letterSpacing: '0.06em',
                  color: card.color, textTransform: 'uppercase'
                }}>
                  {card.step}
                </span>
                <div style={{ fontWeight: 800, fontSize: '0.86rem', color: 'var(--text-primary)' }}>
                  {card.title}
                </div>
                <div style={{ fontSize: '0.76rem', lineHeight: 1.5, color: 'var(--text-secondary)' }}>
                  {card.body}
                </div>
              </div>
            ))}
          </div>

          {/* QC Dropdown & Delivery Charges Cheat Sheet */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: 12 }}>
            <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 12, padding: 14 }}>
              <div style={{ fontWeight: 800, fontSize: '0.84rem', marginBottom: 10, color: 'var(--text-primary)' }}>
                🧪 QC &amp; Restock Options Explained
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                <div>
                  <strong style={{ color: 'var(--green)' }}>✅ Good — Restock Shopify (+Qty):</strong> Best default. Shopify inventory +qty hoti hai, Shopify order price deduct hoti hai, aur ERP FIFO batch stock restore hota hai.
                </div>
                <div>
                  <strong style={{ color: '#3b82f6' }}>📝 Good — Log Only (No Shopify Restock):</strong> Sirf ERP history me entry save hoti hai. Tab use karein jab aap Shopify admin me manual refund/restock pehlay hi kar chuke hon.
                </div>
                <div>
                  <strong style={{ color: '#ef4444' }}>⚠️ Damaged — Do Not Restock:</strong> Used/torn/faulty piece ke liye. Audit trail save hoga magar Shopify &amp; ERP sellable stock me add NAHI hoga.
                </div>
              </div>
            </div>

            <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 12, padding: 14 }}>
              <div style={{ fontWeight: 800, fontSize: '0.84rem', marginBottom: 10, color: 'var(--text-primary)' }}>
                🚚 Delivery Charges &amp; Leftover Shipping
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                <div>
                  <strong style={{ color: 'var(--green)' }}>✅ Yes — Keep Delivery Charges:</strong> Sirf wapas aane wale item ki qeemat minus hoti hai. Delivery charges (e.g. Rs 200/299) order value me rehte hain — partial exchange ke liye ideal.
                </div>
                <div>
                  <strong style={{ color: '#ef4444' }}>❌ No — Zero Out Shipping:</strong> System auto-select karta hai jab order ke 100% items wapas ho rahe hon. Shipping bhi refund ho kar order Rs 0 ho jata hai.
                </div>
                <div>
                  <strong style={{ color: '#d97706' }}>💸 Zero Out Shipping (Cleanup Button):</strong> Agar pehlay saare items restock ho chuke hon aur order price me sirf Rs 200/299 shipping atki reh gayi ho, to red cleanup banner se 1 click me Rs 0 kar dein.
                </div>
              </div>
            </div>
          </div>

          {onJumpToTab && (
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-brand"
                onClick={() => { onJumpToTab('exchange'); onClose?.() }}
                style={{ fontWeight: 700, padding: '8px 18px' }}
              >
                🔄 Open Exchange &amp; Replacement Workspace →
              </button>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: REPLACEMENT TAG & 7-DAY RULE */}
      {section === 'replacement' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{
            padding: '14px 16px',
            borderRadius: 12,
            background: 'rgba(245, 158, 11, 0.08)',
            border: '1px solid rgba(245, 158, 11, 0.3)',
            fontSize: '0.8rem',
            lineHeight: 1.55,
            color: 'var(--text-primary)'
          }}>
            <div style={{ fontWeight: 800, color: '#d97706', marginBottom: 4 }}>
              🏷️ Why the <code>replacement</code> Tag Matters in TRACE ERP
            </div>
            <div>
              Jab aap customer ko exchange/replacement parcel bhejte hain, to aksar purana parcel abhi raste me hota hai. <code>replacement</code> tag TRACE ERP ko batata hai ke <strong>"Is customer ka purana item abhi warehouse wapas aana baqi hai"</strong> — taake koi free replacement parcel bina purana stock wapas aaye bhool na jaye!
            </div>
          </div>

          {/* 4-Stage Replacement Lifecycle */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
            {[
              {
                badge: 'Stage 1 · CS Team',
                title: 'Tag New Order as "replacement"',
                color: '#6366f1',
                text: 'Jab CS customer ke liye exchange/replacement order create kare (Rs 0 ya exchange difference par), to us naye order par Shopify/ERP tag "replacement" zaroor lagayein.'
              },
              {
                badge: 'Stage 2 · Auto Watchlist',
                title: 'Tracked in Live Watchlist & PNL',
                color: '#f59e0b',
                text: 'Har open "replacement" order automatically Exchange tab ki Live Watchlist me aa jata hai — sath me customer ka purana Delivered order bhi auto-link ho kar nazar aata hai.'
              },
              {
                badge: 'Stage 3 · 7-Day Escalation',
                title: '🔴 OVERDUE Alert After 7 Days',
                color: '#ef4444',
                text: 'Agar 7 din (≥7d) ke andar purana parcel receive & verify na ho, to order par 🔴 OVERDUE badge lag jata hai. CS team ko customer/courier se follow-up karna chahiye.'
              },
              {
                badge: 'Stage 4 · Closing the Loop',
                title: 'Process Return + Clear Tag',
                color: '#22c55e',
                text: 'Purana parcel aate hi Original order par Partial Return process karein aur "Also clear replacement tag" tick rakhein — ERP aur Shopify dono se tag clean ho kar loop close ho jata hai!'
              }
            ].map(st => (
              <div key={st.badge} style={{
                background: 'var(--bg-surface)',
                border: '1px solid var(--border)',
                borderLeft: `4px solid ${st.color}`,
                borderRadius: 10,
                padding: '12px 14px',
                display: 'flex', flexDirection: 'column', gap: 6
              }}>
                <span style={{ fontSize: '0.68rem', fontWeight: 800, color: st.color }}>{st.badge}</span>
                <div style={{ fontWeight: 800, fontSize: '0.84rem', color: 'var(--text-primary)' }}>{st.title}</div>
                <div style={{ fontSize: '0.75rem', lineHeight: 1.5, color: 'var(--text-secondary)' }}>{st.text}</div>
              </div>
            ))}
          </div>

          {/* When to use Clear Tag Only vs Process Return + Clear Tag */}
          <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 12, padding: 14 }}>
            <div style={{ fontWeight: 800, fontSize: '0.84rem', marginBottom: 8, color: 'var(--text-primary)' }}>
              🧹 &ldquo;Clear Tag Only&rdquo; vs &ldquo;Process Partial Return + Clear Tag&rdquo;
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12, fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
              <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 9, padding: 11 }}>
                <div style={{ fontWeight: 800, color: 'var(--green)', marginBottom: 4 }}>✅ Process Partial Return + Auto-Clear Tag (90% Cases)</div>
                <div>Use jab customer ka purana item physically warehouse me wapas aa gaya ho. Is se stock restock + Shopify refund + ERP FIFO + tag removal sab ek sath hota hai.</div>
              </div>
              <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 9, padding: 11 }}>
                <div style={{ fontWeight: 800, color: '#d97706', marginBottom: 4 }}>🧹 Clear Tag Only (Exceptions Only)</div>
                <div>Sirf tab use karein jab customer se purana item wapas nahi mangwaya gaya (e.g. missing item sent free / courtesy replacement) ya purana item pehlay hi restock ho chuka ho.</div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: FULL RTO SCANNER & QUEUE */}
      {section === 'rto' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{
            padding: '14px 16px',
            borderRadius: 12,
            background: 'rgba(59, 130, 246, 0.08)',
            border: '1px solid rgba(59, 130, 246, 0.28)',
            fontSize: '0.8rem',
            lineHeight: 1.5,
            color: 'var(--text-primary)'
          }}>
            <div style={{ fontWeight: 800, color: '#3b82f6', marginBottom: 3 }}>
              📦 When to Use Barcode Scanner &amp; Approval Queue
            </div>
            <div>
              Ye workflow sirf <strong>Full Courier RTO (Return to Origin)</strong> parcels ke liye hai — jahan customer ne poora parcel refuse/unanswered kiya aur courier ne complete parcel warehouse wapas bhej diya.
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: 12 }}>
            <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 11, padding: 14 }}>
              <div style={{ fontWeight: 800, fontSize: '0.85rem', marginBottom: 6, color: 'var(--text-primary)' }}>
                🔫 1. Barcode Scanner Console (Fastest)
              </div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: '0.76rem', lineHeight: 1.6, color: 'var(--text-secondary)' }}>
                <li>USB/Bluetooth barcode gun se parcel slip scan karein — har scan automatically verify &amp; log ho jata hai.</li>
                <li>Multiple tracking IDs copy-paste kar ke <strong>Run Bulk Verification</strong> se ek sath batch process kar sakte hain.</li>
                <li>Live <strong>Session Scan Log</strong> har tracking ka green/amber/red result foran dikhata hai.</li>
              </ul>
            </div>

            <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 11, padding: 14 }}>
              <div style={{ fontWeight: 800, fontSize: '0.85rem', marginBottom: 6, color: 'var(--text-primary)' }}>
                📥 2. Approval Queue (Manual Check)
              </div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: '0.76rem', lineHeight: 1.6, color: 'var(--text-secondary)' }}>
                <li>Courier API jab status <code>Returned</code> mark karti hai, wo orders yahan pending list me show hote hain.</li>
                <li>Physical parcel receive karne ke baad checkbox tick karein aur <strong>Verify Selected</strong> click karein.</li>
                <li>Order status <code>Returned</code> → <code>Return Received</code> update hota hai (Rule 12: manual-only safety!).</li>
              </ul>
            </div>

            <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 11, padding: 14 }}>
              <div style={{ fontWeight: 800, fontSize: '0.85rem', marginBottom: 6, color: 'var(--text-primary)' }}>
                🔁 3. &ldquo;Restock &amp; Refund in Shopify&rdquo; Switch
              </div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: '0.76rem', lineHeight: 1.6, color: 'var(--text-secondary)' }}>
                <li><strong>ON (Recommended):</strong> Shopify me automatically full restock + refund hota hai aur ERP FIFO PO inventory restore hoti hai.</li>
                <li><strong>OFF:</strong> Sirf ERP status <code>Return Received</code> aur FIFO update hota hai, Shopify touch nahi hota.</li>
                <li>Agar kisi purane order ka Shopify restock fail ho gaya ho, to <strong>Returns History</strong> se <strong>Verify Again</strong> click kar ke retry kar sakte hain.</li>
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: QUICK DECISION MATRIX & MISTAKES */}
      {section === 'matrix' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ overflowX: 'auto', border: '1px solid var(--border)', borderRadius: 12 }}>
            <table className="order-table" style={{ width: '100%', fontSize: '0.78rem' }}>
              <thead>
                <tr>
                  <th style={{ padding: '11px 14px' }}>Real-World Scenario</th>
                  <th>Which Tab / Tool?</th>
                  <th>Settings to Choose</th>
                  <th>ERP &amp; Shopify Result</th>
                </tr>
              </thead>
              <tbody>
                {[
                  {
                    scenario: '📦 Poora parcel courier se RTO wapas aaya (customer ne receive nahi kiya)',
                    tool: '🔫 Scanner Console or 📥 Approval Queue',
                    settings: 'Restock & Refund in Shopify = ON',
                    result: 'Status → Return Received, Full Shopify Restock + Refund + FIFO Restore'
                  },
                  {
                    scenario: '🔄 Size / Color Exchange (naya order "replacement" tag ke sath bheja gaya)',
                    tool: '🔄 Exchange & Replacement (Original Order load karein)',
                    settings: 'Tick returned item → Good-Restock → Keep Delivery ✅ → Clear replacement tag ✅',
                    result: 'Original order stays Delivered, ONLY returned item restocked, replacement tag cleared'
                  },
                  {
                    scenario: '🧩 Partial Return (customer ne 2 items mangwaye, 1 rakha, 1 wapas bheja)',
                    tool: '🔄 Exchange & Replacement',
                    settings: 'Tick ONLY the 1 returned item → Good-Restock → Keep Delivery ✅',
                    result: 'Original order stays Delivered, 1 item restocked & deducted from order total'
                  },
                  {
                    scenario: '⚠️ Damaged / Used / Broken item returned by customer',
                    tool: '🔄 Exchange & Replacement',
                    settings: 'Select "⚠️ Damaged — Do Not Restock"',
                    result: 'Logged in audit history & CS notes — Shopify/ERP sellable stock NOT inflated'
                  },
                  {
                    scenario: '💸 Saare items restock ho chuke, magar Rs 200/299 shipping atki hui hai',
                    tool: '🔄 Exchange & Replacement (same order search karein)',
                    settings: 'Click red "💸 Zero Out Shipping" button',
                    result: 'Remaining shipping refunded in Shopify → Order total becomes Rs 0'
                  },
                  {
                    scenario: '🧹 "replacement" tag >7 din se open hai, purana item wapas nahi aana',
                    tool: '🔄 Exchange & Replacement → Active Replacements Watchlist',
                    settings: 'Click "🧹 Clear Tag" on that replacement order',
                    result: 'Tag removed from ERP & Shopify; PNL overdue alert cleared'
                  }
                ].map((row, idx) => (
                  <tr key={idx}>
                    <td style={{ padding: '11px 14px', fontWeight: 700, color: 'var(--text-primary)' }}>{row.scenario}</td>
                    <td style={{ fontWeight: 700, color: 'var(--brand)' }}>{row.tool}</td>
                    <td style={{ color: 'var(--text-secondary)' }}>{row.settings}</td>
                    <td style={{ color: 'var(--text-secondary)' }}>{row.result}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* 3 Common Mistakes */}
          <div style={{
            padding: '14px 16px',
            borderRadius: 12,
            background: 'rgba(239, 68, 68, 0.06)',
            border: '1px solid rgba(239, 68, 68, 0.25)'
          }}>
            <div style={{ fontWeight: 800, fontSize: '0.84rem', color: '#ef4444', marginBottom: 8 }}>
              🚫 3 Common Mistakes to Avoid
            </div>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: '0.77rem', lineHeight: 1.65, color: 'var(--text-secondary)' }}>
              <li><strong>Mistake 1 — Scanning Exchange Parcels in the Left Barcode Scanner:</strong> Scanner full order ko <code>Return Received</code> kar deta hai. Exchange ya partial returns hamesha <strong>🔄 Exchange &amp; Replacement</strong> tab se process karein.</li>
              <li><strong>Mistake 2 — Searching the New <code>replacement</code> Order Instead of Original Order:</strong> Exchange tab me hamesha customer ka <strong>purana Delivered order</strong> select karein jiska item wapas aaya hai. Naye order se sirf <code>replacement</code> tag clear karna hota hai.</li>
              <li><strong>Mistake 3 — Restocking Damaged Items as &ldquo;Good&rdquo;:</strong> Agar customer ne kharab ya used piece bheja ho to kabhi <em>Good — Restock</em> na karein, warna Shopify par kharab piece dobara sale ho jayega.</li>
            </ul>
          </div>
        </div>
      )}
    </div>
  )

  if (!asModal) {
    return <div style={{ padding: 20 }}>{content}</div>
  }

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 9999,
        background: 'rgba(15, 23, 42, 0.62)', backdropFilter: 'blur(4px)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          width: '100%', maxWidth: 960, maxHeight: '88vh', overflowY: 'auto',
          background: 'var(--bg-surface)', border: '1px solid var(--border)',
          borderRadius: 16, padding: 22, boxShadow: '0 24px 64px rgba(0,0,0,0.35)'
        }}
      >
        {content}
      </div>
    </div>
  )
}
