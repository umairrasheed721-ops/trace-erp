import { useState, useEffect, useCallback, useMemo } from 'react'

const GROUP_META = [
  { id: 'bundle', icon: '🎁', title: 'Bundle Engine & CRO Funnel', desc: 'Addon combos, multi-tier discounts, Pack-of-1 guard & native sub-product pickers' },
  { id: 'payment', icon: '💳', title: 'Checkout & Payment Rules', desc: 'Per-product COD Only, 100% Advance Only & Hide Bundles controls' },
  { id: 'media', icon: '🎬', title: 'Media, Swatches & Redirects', desc: 'Size Chart image, MP4 Product Video, Linked Color Swatches & redirect targets' },
  { id: 'collection', icon: '🎨', title: 'Collection & Variant Display', desc: 'Hide sold-out variants/images & show color variants as individual collection cards' }
]

export default function ThemeMetafieldsPanel({ store, isFrozen, onSyncComplete, addToast }) {
  const [audit, setAudit] = useState(null)
  const [loading, setLoading] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [pinOnSync, setPinOnSync] = useState(true)
  const [lastSyncResult, setLastSyncResult] = useState(null)

  const fetchAudit = useCallback(async (silent = true) => {
    if (!store?.id) return
    setLoading(true)
    try {
      const res = await fetch(`/api/stores/${store.id}/metafields`)
      const data = await res.json()
      if (res.ok && data.success) {
        setAudit(data)
        if (!silent) addToast(`🏷️ Metafields audited: ${data.installed_count}/${data.total} registered`, 'info', 2500)
      } else if (!silent) {
        addToast(data.error || 'Failed to audit metafields', 'error')
      }
    } catch (err) {
      if (!silent) addToast('Network error auditing metafields', 'error')
    } finally {
      setLoading(false)
    }
  }, [store?.id, addToast])

  useEffect(() => {
    setAudit(null)
    setLastSyncResult(null)
    fetchAudit(true)
  }, [fetchAudit])

  const handleSyncMetafields = async () => {
    if (isFrozen || syncing) return
    setSyncing(true)
    try {
      const res = await fetch(`/api/stores/${store.id}/sync-metafields`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: pinOnSync })
      })
      const data = await res.json()
      if (!res.ok) {
        addToast(`❌ ${data.error || 'Metafields sync failed'}`, 'error')
        return
      }
      setLastSyncResult(data)
      if (data.audit) setAudit(data.audit)
      else await fetchAudit(true)

      const createdCount = data.registered?.length || 0
      const errCount = data.errors?.length || 0
      if (errCount > 0) {
        addToast(`⚠️ Created ${createdCount} metafields, ${errCount} issue(s) — check details below`, 'warning', 4500)
      } else if (createdCount > 0) {
        addToast(`✅ Registered ${createdCount} missing theme metafield(s) on ${store.store_name || store.shop_domain}!`, 'success', 4000)
      } else {
        addToast(`✅ All ${data.total} theme metafields are already registered on ${store.store_name || store.shop_domain}!`, 'success', 3000)
      }
      onSyncComplete?.()
    } catch (err) {
      addToast('Network error syncing metafields', 'error')
    } finally {
      setSyncing(false)
    }
  }

  const groupedItems = useMemo(() => {
    const map = {}
    for (const g of GROUP_META) map[g.id] = []
    for (const item of (audit?.items || [])) {
      const key = map[item.group] ? item.group : 'bundle'
      map[key].push(item)
    }
    return map
  }, [audit])

  const total = audit?.total || 23
  const installed = audit?.installed_count || 0
  const missing = audit?.missing_count ?? total
  const pinned = audit?.pinned_count || 0

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Info Banner: Theme ZIP + Auto-Metafields Flow */}
      <div style={{
        padding: '13px 16px',
        borderRadius: 12,
        background: 'linear-gradient(135deg, rgba(99,102,241,0.08), rgba(168,85,247,0.06))',
        border: '1px solid rgba(99,102,241,0.26)',
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12
      }}>
        <div style={{ flex: '1 1 320px' }}>
          <div style={{ fontWeight: 800, fontSize: '0.86rem', color: 'var(--text-primary)' }}>
            🏷️ Master Theme Metafield Definitions ({installed}/{total} Active)
          </div>
          <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginTop: 3, lineHeight: 1.45 }}>
            Shopify Theme ZIP upload sirf code files bhejta hai — metafield definitions alag register hoti hain.
            Naya store connect hote hi ye saari <strong>{total} definitions</strong> automatically register ho jati hain, aur kisi bhi waqt neeche <strong>1-Click Sync</strong> se missing fields safely create ki ja sakti hain (existing product values ya theme settings bilkul touch nahi hoti!).
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <a
            href="/downloads/trace-dynamic-theme.zip"
            download
            style={{
              padding: '8px 13px', borderRadius: 9, textDecoration: 'none',
              background: 'var(--bg-surface)', border: '1px solid var(--border-bright)',
              color: 'var(--text-primary)', fontWeight: 700, fontSize: '0.76rem',
              display: 'inline-flex', alignItems: 'center', gap: 6
            }}
          >
            📥 Download Theme ZIP
          </a>
          <button
            type="button"
            disabled={loading}
            onClick={() => fetchAudit(false)}
            style={{
              padding: '8px 13px', borderRadius: 9, cursor: 'pointer',
              background: 'var(--bg-surface)', border: '1px solid var(--border-bright)',
              color: 'var(--text-primary)', fontWeight: 700, fontSize: '0.76rem'
            }}
          >
            {loading ? '⏳ Checking...' : '↻ Re-Audit Live'}
          </button>
        </div>
      </div>

      {/* Summary & Primary Sync Action Card */}
      <div style={{
        padding: '14px 16px', borderRadius: 12,
        background: 'var(--bg-elevated)', border: '1px solid var(--border)',
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12
      }}>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
          <div>
            <div style={{ fontSize: '0.67rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>Registered</div>
            <div style={{ fontSize: '1.15rem', fontWeight: 900, color: missing === 0 && audit?.ok ? '#059669' : 'var(--text-primary)' }}>
              {audit ? `${installed} / ${total}` : '—'}
            </div>
          </div>
          <div style={{ width: 1, height: 28, background: 'var(--border)' }} />
          <div>
            <div style={{ fontSize: '0.67rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>Missing</div>
            <div style={{ fontSize: '1.15rem', fontWeight: 900, color: missing > 0 ? '#d97706' : '#059669' }}>
              {audit ? missing : '—'}
            </div>
          </div>
          <div style={{ width: 1, height: 28, background: 'var(--border)' }} />
          <div>
            <div style={{ fontSize: '0.67rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>Pinned in Admin</div>
            <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#6366f1' }}>
              {audit ? pinned : '—'}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <label
            title="Pins newly created definitions so they appear directly on Shopify Product pages (Shopify allows up to 20 pinned; any beyond 20 are still created unpinned automatically)."
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)', cursor: 'pointer' }}
          >
            <input type="checkbox" checked={pinOnSync} onChange={e => setPinOnSync(e.target.checked)} disabled={isFrozen || syncing} />
            <span>📌 Pin on Product Pages</span>
          </label>
          <button
            type="button"
            disabled={isFrozen || syncing || !store.is_connected}
            onClick={handleSyncMetafields}
            style={{
              padding: '9px 16px', borderRadius: 9, border: 'none',
              cursor: (isFrozen || syncing || !store.is_connected) ? 'not-allowed' : 'pointer',
              background: isFrozen
                ? '#94a3b8'
                : (missing === 0 && audit?.ok
                  ? 'linear-gradient(135deg, #10b981, #059669)'
                  : 'linear-gradient(135deg, #6366f1, #8b5cf6)'),
              color: '#fff', fontWeight: 800, fontSize: '0.78rem',
              opacity: (isFrozen || !store.is_connected) ? 0.6 : 1,
              boxShadow: isFrozen ? 'none' : '0 3px 12px rgba(99,102,241,0.28)'
            }}
          >
            {isFrozen
              ? '❄️ Frozen Store (Blocked)'
              : syncing
                ? '⏳ Registering in Shopify...'
                : missing === 0 && audit?.ok
                  ? '✅ All 23 Active (Re-Verify)'
                  : `🚀 Sync ${missing} Missing Metafield${missing === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>

      {/* Error / Last Sync Feedback */}
      {audit && !audit.ok && audit.error && (
        <div style={{
          padding: '10px 14px', borderRadius: 10, fontSize: '0.76rem', fontWeight: 600,
          background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.28)', color: '#dc2626'
        }}>
          ⚠️ Live Shopify Metafields Audit Error: {audit.error} (Verify <code>read_products</code> / <code>write_products</code> OAuth scopes.)
        </div>
      )}

      {lastSyncResult && (
        <div style={{
          padding: '11px 14px', borderRadius: 10, fontSize: '0.75rem',
          background: (lastSyncResult.errors?.length || 0) > 0 ? 'rgba(245,158,11,0.08)' : 'rgba(16,185,129,0.08)',
          border: `1px solid ${(lastSyncResult.errors?.length || 0) > 0 ? 'rgba(245,158,11,0.32)' : 'rgba(16,185,129,0.3)'}`
        }}>
          <div style={{ fontWeight: 800, color: 'var(--text-primary)' }}>
            Last Sync Result: {lastSyncResult.registered?.length || 0} Created · {lastSyncResult.skipped?.length || 0} Already Existed · {lastSyncResult.errors?.length || 0} Error(s)
            {lastSyncResult.pinned_fallback_count > 0 && ` · ${lastSyncResult.pinned_fallback_count} created unpinned (20-pin Shopify cap)`}
          </div>
          {lastSyncResult.errors?.length > 0 && (
            <ul style={{ margin: '6px 0 0', paddingLeft: 18, color: '#dc2626' }}>
              {lastSyncResult.errors.map((e, i) => <li key={i}>{e}</li>)}
            </ul>
          )}
        </div>
      )}

      {/* Categorized Definitions Grid */}
      {GROUP_META.map(group => {
        const items = groupedItems[group.id] || []
        const groupInstalled = items.filter(i => i.installed).length
        return (
          <div key={group.id} style={{
            border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden', background: 'var(--bg-surface)'
          }}>
            <div style={{
              padding: '10px 14px', background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)',
              display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8
            }}>
              <div>
                <div style={{ fontWeight: 800, fontSize: '0.82rem', color: 'var(--text-primary)' }}>
                  {group.icon} {group.title}
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{group.desc}</div>
              </div>
              <span style={{
                fontSize: '0.68rem', fontWeight: 800, padding: '2px 9px', borderRadius: 99,
                background: groupInstalled === items.length && items.length > 0 ? 'rgba(16,185,129,0.12)' : 'rgba(245,158,11,0.14)',
                color: groupInstalled === items.length && items.length > 0 ? '#059669' : '#b45309'
              }}>
                {groupInstalled} / {items.length} Active
              </span>
            </div>

            <div style={{ overflowX: 'auto' }}>
              <table className="order-table" style={{ width: '100%', fontSize: '0.75rem' }}>
                <thead>
                  <tr>
                    <th style={{ padding: '8px 12px', width: 110 }}>Status</th>
                    <th>Metafield Name &amp; Purpose</th>
                    <th>Namespace &amp; Key</th>
                    <th>Type</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map(it => (
                    <tr key={it.key}>
                      <td style={{ padding: '8px 12px', whiteSpace: 'nowrap' }}>
                        <span style={{
                          fontSize: '0.67rem', fontWeight: 800, padding: '2px 8px', borderRadius: 99,
                          background: it.installed ? 'rgba(16,185,129,0.12)' : 'rgba(245,158,11,0.14)',
                          color: it.installed ? '#059669' : '#d97706'
                        }}>
                          {it.installed ? '✅ Active' : '⚠️ Missing'}
                        </span>
                        {it.pinned && (
                          <span title="Pinned on Shopify Product Page" style={{ marginLeft: 5, fontSize: '0.7rem' }}>📌</span>
                        )}
                      </td>
                      <td>
                        <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{it.name}</div>
                        <div style={{ fontSize: '0.69rem', color: 'var(--text-muted)' }}>{it.description}</div>
                      </td>
                      <td>
                        <code style={{
                          fontSize: '0.7rem', padding: '2px 6px', borderRadius: 5,
                          background: 'var(--bg-elevated)', color: '#6366f1', border: '1px solid var(--border)'
                        }}>
                          custom.{it.key}
                        </code>
                      </td>
                      <td>
                        <span style={{ fontSize: '0.69rem', fontFamily: 'monospace', color: 'var(--text-secondary)' }}>
                          {it.type}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {items.length === 0 && (
                    <tr>
                      <td colSpan="4" style={{ textAlign: 'center', padding: 16, color: 'var(--text-muted)' }}>
                        {loading ? 'Loading metafield definitions...' : 'No definitions loaded.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )
      })}
    </div>
  )
}
