import React, { useState, useEffect } from 'react'
import { useParams } from 'react-router-dom'
import { UiIcon } from '../components/UiIcon'

// Warm paper courier waybill tokens (derived from TRACE Delivery product world)
const T = {
  bg: '#f7f4ee',
  card: '#fdfbf7',
  raised: '#efe9df',
  hairline: 'rgba(31, 27, 22, 0.1)',
  hairlineStrong: 'rgba(31, 27, 22, 0.16)',
  ink: '#1f1b16',
  secondary: '#5e554a',
  muted: '#7b7266',
  accent: '#0f766e',
  accentSoft: 'rgba(15, 118, 110, 0.08)',
  accentBorder: 'rgba(15, 118, 110, 0.22)',
  danger: '#be123c',
  dangerSoft: 'rgba(190, 18, 60, 0.06)',
  dangerBorder: 'rgba(190, 18, 60, 0.22)',
  shadow: '0 1px 2px rgba(31, 27, 22, 0.05)',
  fontSans: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  fontMono: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  ease: 'cubic-bezier(0.22, 1, 0.36, 1)'
}

const inputStyle = {
  width: '100%',
  background: T.card,
  border: `1px solid ${T.hairlineStrong}`,
  borderRadius: 8,
  padding: '10px 12px',
  fontSize: 14,
  lineHeight: '20px',
  color: T.ink,
  fontFamily: T.fontSans,
  outline: 'none',
  boxSizing: 'border-box',
  transition: `border-color 150ms ${T.ease}`
}

export default function TrackingPortal() {
  const { slug } = useParams()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [copiedTracking, setCopiedTracking] = useState(false)

  // Rescue Form State
  const [lat, setLat] = useState('')
  const [lng, setLng] = useState('')
  const [instructions, setInstructions] = useState('')
  const [reattemptTime, setReattemptTime] = useState('Tomorrow 2 PM - 5 PM')
  const [submittingRescue, setSubmittingRescue] = useState(false)
  const [rescueSuccess, setRescueSuccess] = useState(false)
  const [ticketId, setTicketId] = useState(null)

  const fetchTracking = async () => {
    setLoading(true)
    setError(null)
    try {
      const API_BASE = import.meta.env.VITE_API_URL || ''
      const res = await fetch(`${API_BASE}/api/customer-success/tracking/${slug}`)
      if (!res.ok) {
        throw new Error('This tracking link could not be found or has expired.')
      }
      const json = await res.json()
      setData(json)

      if (json.order?.customer_gps_lat) setLat(json.order.customer_gps_lat)
      if (json.order?.customer_gps_lng) setLng(json.order.customer_gps_lng)
      if (json.order?.customer_dispatch_instructions) setInstructions(json.order.customer_dispatch_instructions)
      if (json.order?.courier_ticket_id) {
        setRescueSuccess(true)
        setTicketId(json.order.courier_ticket_id)
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchTracking()
  }, [slug])

  const handleCopyTracking = (trackingNo) => {
    if (!trackingNo) return
    navigator.clipboard?.writeText(String(trackingNo)).then(() => {
      setCopiedTracking(true)
      setTimeout(() => setCopiedTracking(false), 1800)
    }).catch(() => {})
  }

  const handleGetLocation = () => {
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          setLat(pos.coords.latitude.toFixed(6))
          setLng(pos.coords.longitude.toFixed(6))
        },
        () => {
          alert('Location could not be read automatically. Enter coordinates or landmark instructions below.')
        }
      )
    } else {
      alert('Geolocation is not supported by this browser.')
    }
  }

  const handleRescueSubmit = async (e) => {
    e.preventDefault()
    setSubmittingRescue(true)
    try {
      const API_BASE = import.meta.env.VITE_API_URL || ''
      const res = await fetch(`${API_BASE}/api/customer-success/tracking/${slug}/rescue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lat, lng, instructions, reattemptTime })
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Could not submit delivery instructions.')

      setRescueSuccess(true)
      setTicketId(json.ticket_id)
    } catch (err) {
      alert(err.message)
    } finally {
      setSubmittingRescue(false)
    }
  }

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', background: T.bg, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: T.fontSans, padding: 24 }}>
        <style>{`@keyframes traceSpin { to { transform: rotate(360deg); } }`}</style>
        <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
          <div style={{ width: 24, height: 24, borderRadius: '50%', border: `2px solid ${T.hairlineStrong}`, borderTopColor: T.accent, animation: 'traceSpin 0.8s linear infinite' }} />
          <p style={{ color: T.secondary, fontSize: 14, fontWeight: 400, margin: 0 }}>Checking shipment status</p>
        </div>
      </div>
    )
  }

  if (error || !data?.order) {
    return (
      <div style={{ minHeight: '100vh', background: T.bg, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, fontFamily: T.fontSans }}>
        <div style={{ maxWidth: 400, width: '100%', background: T.card, border: `1px solid ${T.hairline}`, borderRadius: 16, padding: 24, boxShadow: T.shadow }}>
          <div style={{ width: 36, height: 36, borderRadius: 8, background: T.raised, display: 'flex', alignItems: 'center', justifyContent: 'center', color: T.secondary, marginBottom: 16 }}>
            <UiIcon name="alert" size={18} />
          </div>
          <h2 style={{ fontSize: 18, fontWeight: 500, color: T.ink, margin: '0 0 8px' }}>Shipment not found</h2>
          <p style={{ color: T.secondary, margin: '0 0 20px', fontSize: 14, lineHeight: '20px' }}>
            {error || 'This tracking link is invalid or has expired.'}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              width: '100%',
              height: 44,
              background: T.ink,
              color: T.card,
              fontSize: 14,
              fontWeight: 500,
              border: 'none',
              borderRadius: 8,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              transition: `opacity 150ms ${T.ease}`
            }}
          >
            <UiIcon name="refresh" size={16} />
            <span>Try again</span>
          </button>
        </div>
      </div>
    )
  }

  const { order, milestones = [], history = [] } = data
  const isAttempted = order.delivery_status === 'Attempted'
  const isDelivered = order.delivery_status === 'Delivered'
  const currentMilestoneIdx = milestones.reduce((acc, m, idx) => (m.done ? idx : acc), -1)
  const formattedPrice = Number.isFinite(Number(order.price))
    ? Math.round(Number(order.price)).toLocaleString('en-PK')
    : '0'

  const displayLogs = history && history.length > 0
    ? [...history].reverse()
    : milestones
        .filter((m) => m.done && m.date && m.date !== 'Pending')
        .map((m) => ({ dateTime: m.date, transactionStatus: m.label }))
        .reverse()

  return (
    <div style={{ minHeight: '100vh', background: T.bg, color: T.ink, fontFamily: T.fontSans, paddingBottom: 64 }}>
      <style>{`
        .tp-focus:focus { border-color: ${T.accent} !important; box-shadow: 0 0 0 3px ${T.accentSoft}; }
        .tp-btn:active { transform: scale(0.98); }
      `}</style>

      {/* Quiet Top Bar (56px) */}
      <header style={{
        height: 56,
        background: T.card,
        borderBottom: `1px solid ${T.hairline}`,
        padding: '0 20px',
        position: 'sticky',
        top: 0,
        zIndex: 50,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center'
      }}>
        <div style={{ width: '100%', maxWidth: 560, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ width: 28, height: 28, borderRadius: 6, background: T.ink, color: T.card, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <UiIcon name="package" size={16} />
            </div>
            <span style={{ fontSize: 15, fontWeight: 600, color: T.ink, letterSpacing: '-0.01em' }}>
              TRACE Delivery
            </span>
          </div>
          <span style={{
            fontFamily: T.fontMono,
            fontSize: 12,
            fontWeight: 500,
            color: T.secondary,
            background: T.raised,
            border: `1px solid ${T.hairline}`,
            padding: '4px 8px',
            borderRadius: 6,
            fontVariantNumeric: 'tabular-nums'
          }}>
            #{order.ref_number || order.shopify_order_id}
          </span>
        </div>
      </header>

      <main style={{ maxWidth: 560, margin: '20px auto 0', padding: '0 16px', display: 'flex', flexDirection: 'column', gap: 20 }}>
        {/* Moment 1: Printed Courier Waybill & COD Slip */}
        <section style={{
          background: T.card,
          border: `1px solid ${T.hairline}`,
          borderRadius: 16,
          boxShadow: T.shadow,
          overflow: 'hidden'
        }}>
          {/* Waybill Top Meta Row */}
          <div style={{
            padding: '16px 20px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: isAttempted ? T.danger : T.accent,
                display: 'inline-block',
                flexShrink: 0
              }} />
              <span style={{ fontSize: 14, fontWeight: 500, color: isAttempted ? T.danger : T.ink }}>
                {order.delivery_status || 'In Transit'}
              </span>
              <span style={{ fontSize: 13, color: T.muted }}>·</span>
              <span style={{ fontSize: 13, color: T.secondary }}>
                {order.courier || 'Standard courier'}
              </span>
            </div>

            {order.tracking_number && (
              <button
                type="button"
                className="tp-btn"
                onClick={() => handleCopyTracking(order.tracking_number)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '4px 8px',
                  borderRadius: 6,
                  border: `1px solid ${T.hairline}`,
                  background: T.raised,
                  color: copiedTracking ? T.accent : T.secondary,
                  fontFamily: T.fontMono,
                  fontSize: 12,
                  fontWeight: 500,
                  cursor: 'pointer',
                  fontVariantNumeric: 'tabular-nums',
                  transition: `color 150ms ${T.ease}, transform 120ms ${T.ease}`
                }}
                title="Copy tracking number"
              >
                <span>{order.tracking_number}</span>
                <UiIcon name={copiedTracking ? 'check' : 'copy'} size={14} />
              </button>
            )}
          </div>

          {/* Perforated Waybill Divider */}
          <div style={{ borderTop: `1px dashed ${T.hairlineStrong}`, margin: '0 20px' }} />

          {/* COD Amount Block */}
          <div style={{ padding: '20px 20px 24px', display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: 13, color: T.secondary, marginBottom: 4 }}>
                {isDelivered ? 'Cash on delivery paid' : 'Cash on delivery due'}
              </div>
              <div style={{
                fontSize: 32,
                lineHeight: 1.05,
                fontWeight: 500,
                color: T.ink,
                fontVariantNumeric: 'tabular-nums',
                letterSpacing: '-0.02em'
              }}>
                Rs. {formattedPrice}
              </div>
              {!isDelivered && (
                <p style={{ fontSize: 13, color: T.muted, margin: '8px 0 0', lineHeight: '18px' }}>
                  Keep exact cash ready when the rider arrives
                </p>
              )}
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 12, color: T.muted }}>Destination</div>
              <div style={{ fontSize: 14, fontWeight: 500, color: T.ink, marginTop: 2 }}>
                {order.city || 'Pakistan'}
              </div>
            </div>
          </div>
        </section>

        {/* Delivery Rescue Card (shown only when delivery was attempted) */}
        {isAttempted && (
          <section style={{
            background: T.card,
            border: `1px solid ${T.dangerBorder}`,
            borderLeft: `3px solid ${T.danger}`,
            borderRadius: 16,
            padding: 20,
            boxShadow: T.shadow
          }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 16 }}>
              <div style={{ width: 32, height: 32, borderRadius: 8, background: T.dangerSoft, color: T.danger, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, marginTop: 2 }}>
                <UiIcon name="alert" size={16} />
              </div>
              <div>
                <h2 style={{ fontSize: 16, fontWeight: 600, color: T.ink, margin: '0 0 4px' }}>
                  Delivery attempt missed
                </h2>
                <p style={{ fontSize: 14, color: T.secondary, margin: 0, lineHeight: '20px' }}>
                  {order.cs_notes || 'The rider could not reach your address today. Share a nearby landmark or GPS pin below to schedule the next attempt.'}
                </p>
              </div>
            </div>

            {!rescueSuccess ? (
              <form onSubmit={handleRescueSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 16, background: T.raised, border: `1px solid ${T.hairline}`, borderRadius: 12, padding: 16 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 500, color: T.ink, marginBottom: 8 }}>
                    GPS location <span style={{ color: T.muted, fontWeight: 400 }}>(optional)</span>
                  </label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      type="text"
                      className="tp-focus"
                      placeholder="Latitude"
                      value={lat}
                      onChange={(e) => setLat(e.target.value)}
                      style={{ ...inputStyle, flex: 1, fontFamily: T.fontMono, fontSize: 13 }}
                    />
                    <input
                      type="text"
                      className="tp-focus"
                      placeholder="Longitude"
                      value={lng}
                      onChange={(e) => setLng(e.target.value)}
                      style={{ ...inputStyle, flex: 1, fontFamily: T.fontMono, fontSize: 13 }}
                    />
                    <button
                      type="button"
                      className="tp-btn"
                      onClick={handleGetLocation}
                      style={{
                        padding: '0 12px',
                        height: 40,
                        background: T.card,
                        border: `1px solid ${T.hairlineStrong}`,
                        color: T.ink,
                        borderRadius: 8,
                        fontSize: 13,
                        fontWeight: 500,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        flexShrink: 0,
                        transition: `background 150ms ${T.ease}, transform 120ms ${T.ease}`
                      }}
                      title="Use current GPS location"
                    >
                      <UiIcon name="crosshair" size={16} />
                      <span>Locate</span>
                    </button>
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 500, color: T.ink, marginBottom: 8 }}>
                    Nearest landmark and rider note
                  </label>
                  <textarea
                    rows={2}
                    className="tp-focus"
                    placeholder="Opposite Al-Fatah Mall, grey gate, call on arrival"
                    value={instructions}
                    onChange={(e) => setInstructions(e.target.value)}
                    required
                    style={{ ...inputStyle, resize: 'none' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 500, color: T.ink, marginBottom: 8 }}>
                    Preferred re-attempt window
                  </label>
                  <select
                    className="tp-focus"
                    value={reattemptTime}
                    onChange={(e) => setReattemptTime(e.target.value)}
                    style={inputStyle}
                  >
                    <option value="Tomorrow 9 AM - 1 PM">Tomorrow morning (9 AM – 1 PM)</option>
                    <option value="Tomorrow 2 PM - 5 PM">Tomorrow afternoon (2 PM – 5 PM)</option>
                    <option value="Next Business Day">Next business day</option>
                  </select>
                </div>

                <button
                  type="submit"
                  className="tp-btn"
                  disabled={submittingRescue}
                  style={{
                    width: '100%',
                    height: 44,
                    background: T.ink,
                    color: T.card,
                    fontSize: 14,
                    fontWeight: 500,
                    border: 'none',
                    borderRadius: 8,
                    cursor: submittingRescue ? 'wait' : 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    opacity: submittingRescue ? 0.7 : 1,
                    transition: `opacity 150ms ${T.ease}, transform 120ms ${T.ease}`
                  }}
                >
                  <UiIcon name="mapPin" size={16} />
                  <span>{submittingRescue ? 'Sending to courier' : 'Send delivery instructions'}</span>
                </button>
              </form>
            ) : (
              <div style={{ background: T.accentSoft, border: `1px solid ${T.accentBorder}`, borderRadius: 12, padding: 16 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: T.accent, marginBottom: 4 }}>
                  <UiIcon name="checkCircle" size={16} />
                  <h3 style={{ fontSize: 15, fontWeight: 600, color: T.ink, margin: 0 }}>
                    Instructions sent to courier
                  </h3>
                </div>
                <p style={{ fontSize: 13, color: T.secondary, margin: '4px 0 0', lineHeight: '20px' }}>
                  Your GPS pin and landmark note have been shared with the rider for the next delivery attempt.
                </p>
                {ticketId && (
                  <div style={{ marginTop: 12, fontSize: 12, color: T.secondary, fontFamily: T.fontMono }}>
                    Ticket reference: <span style={{ color: T.ink, fontWeight: 500 }}>{ticketId}</span>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* Moment 2 + Signature Detail: Connected Vertical Courier Route */}
        <section style={{
          background: T.card,
          border: `1px solid ${T.hairline}`,
          borderRadius: 16,
          padding: 20,
          boxShadow: T.shadow
        }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 16, marginBottom: 20, borderBottom: `1px solid ${T.hairline}` }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <UiIcon name="truck" size={16} style={{ color: T.muted }} />
              <h2 style={{ fontSize: 15, fontWeight: 600, color: T.ink, margin: 0 }}>
                Shipment route
              </h2>
            </div>
            <span style={{ fontSize: 12, color: T.muted, fontFamily: T.fontMono, fontVariantNumeric: 'tabular-nums' }}>
              {Math.max(0, milestones.filter((m) => m.done).length)} / {milestones.length} stops
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {milestones.map((m, idx) => {
              const isLast = idx === milestones.length - 1
              const isCurrent = idx === currentMilestoneIdx
              const nextDone = milestones[idx + 1]?.done
              const dotColor = m.done ? (m.isError ? T.danger : T.accent) : T.hairlineStrong
              return (
                <div key={m.status} style={{ display: 'flex', alignItems: 'stretch', gap: 16 }}>
                  {/* Continuous Route Rail (Solid completed / Dashed upcoming) */}
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 24, flexShrink: 0 }}>
                    <div style={{
                      width: 24,
                      height: 24,
                      borderRadius: '50%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: m.done ? (m.isError ? T.danger : T.accent) : T.card,
                      border: m.done ? 'none' : `1.5px solid ${T.hairlineStrong}`,
                      color: T.card,
                      flexShrink: 0
                    }}>
                      {m.done ? (
                        <UiIcon name={m.isError ? 'alert' : 'check'} size={13} strokeWidth={2} />
                      ) : (
                        <span style={{ width: 6, height: 6, borderRadius: '50%', background: T.hairlineStrong }} />
                      )}
                    </div>
                    {!isLast && (
                      <div style={{
                        width: 0,
                        flex: 1,
                        minHeight: 24,
                        margin: '4px 0',
                        borderLeft: nextDone ? `2px solid ${dotColor}` : `1.5px dashed ${T.hairlineStrong}`
                      }} />
                    )}
                  </div>

                  {/* Milestone Content */}
                  <div style={{ flex: 1, paddingBottom: isLast ? 0 : 20, paddingTop: 2 }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 }}>
                      <h3 style={{
                        fontSize: 14,
                        fontWeight: isCurrent || m.done ? 500 : 400,
                        margin: 0,
                        color: m.done ? (m.isError ? T.danger : T.ink) : T.muted
                      }}>
                        {m.label}
                      </h3>
                      <span style={{ fontSize: 12, color: T.muted, fontFamily: T.fontMono, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                        {m.date}
                      </span>
                    </div>
                    <p style={{ fontSize: 13, color: m.done ? T.secondary : T.muted, margin: '4px 0 0', lineHeight: '18px' }}>
                      {m.status === 'Booked' && `Tracking number ${order.tracking_number || 'pending'}`}
                      {m.status === 'In Transit' && 'Moving through courier hub network'}
                      {m.status === 'Out for Delivery' && 'Assigned to local rider — keep phone reachable'}
                      {m.status === 'Attempted' && 'Delivery could not be completed on previous visit'}
                      {m.status === 'Delivered' && 'Parcel handed over to recipient'}
                    </p>
                  </div>
                </div>
              )
            })}
          </div>
        </section>

        {/* Detailed Journey Log */}
        {displayLogs.length > 0 && (
          <section style={{
            background: T.card,
            border: `1px solid ${T.hairline}`,
            borderRadius: 16,
            padding: 20,
            boxShadow: T.shadow
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingBottom: 16, marginBottom: 16, borderBottom: `1px solid ${T.hairline}` }}>
              <UiIcon name="fileText" size={16} style={{ color: T.muted }} />
              <h2 style={{ fontSize: 15, fontWeight: 600, color: T.ink, margin: 0 }}>
                Courier scan log
              </h2>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {displayLogs.map((item, idx) => {
                const dateStr = item.dateTime || item.date || item.timestamp || item.dateTimeString || item.status_date || item.status_datetime || item.time || item.created_at || ''
                const statusText = item.transactionStatus || item.status || item.activity || item.remarks || item.description || item.statusDescription || 'Status update'
                return (
                  <div
                    key={idx}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: 12,
                      paddingBottom: idx === displayLogs.length - 1 ? 0 : 12,
                      borderBottom: idx === displayLogs.length - 1 ? 'none' : `1px solid ${T.hairline}`
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, minWidth: 0 }}>
                      <span style={{
                        width: 6,
                        height: 6,
                        borderRadius: '50%',
                        marginTop: 7,
                        flexShrink: 0,
                        background: idx === 0 ? T.accent : T.hairlineStrong
                      }} />
                      <span style={{ fontSize: 13, lineHeight: '20px', fontWeight: idx === 0 ? 500 : 400, color: idx === 0 ? T.ink : T.secondary }}>
                        {statusText}
                      </span>
                    </div>
                    {dateStr && (
                      <span style={{ fontSize: 12, lineHeight: '20px', color: T.muted, fontFamily: T.fontMono, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', flexShrink: 0 }}>
                        {dateStr}
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          </section>
        )}

        {/* Shipment Summary */}
        <section style={{
          background: T.card,
          border: `1px solid ${T.hairline}`,
          borderRadius: 16,
          padding: 20,
          boxShadow: T.shadow
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingBottom: 16, marginBottom: 16, borderBottom: `1px solid ${T.hairline}` }}>
            <UiIcon name="package" size={16} style={{ color: T.muted }} />
            <h2 style={{ fontSize: 15, fontWeight: 600, color: T.ink, margin: 0 }}>
              Parcel details
            </h2>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {[
              { label: 'Recipient', value: order.customer_name || 'Customer' },
              { label: 'Delivery address', value: [order.address, order.city].filter(Boolean).join(', ') || '—' },
              { label: 'Items', value: order.product_titles || 'Order items' }
            ].map((row, idx, arr) => (
              <div
                key={row.label}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 16,
                  paddingBottom: idx === arr.length - 1 ? 0 : 12,
                  borderBottom: idx === arr.length - 1 ? 'none' : `1px solid ${T.hairline}`,
                  fontSize: 13,
                  lineHeight: '20px'
                }}
              >
                <span style={{ color: T.muted, flexShrink: 0 }}>{row.label}</span>
                <span style={{ color: T.ink, fontWeight: 500, textAlign: 'right' }}>{row.value}</span>
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  )
}
