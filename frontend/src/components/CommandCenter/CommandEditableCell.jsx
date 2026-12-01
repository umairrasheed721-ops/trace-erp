import React, { useState, useEffect, useRef } from 'react'

const handleKeyDown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    e.target.blur()
  }
}

export const AddressCell = React.memo(function AddressCell({ order, onSave, onInteraction }) {
  const [val, setVal] = useState(order.address || '')
  const [isEditing, setIsEditing] = useState(false)
  const inputRef = useRef(null)

  useEffect(() => { setVal(order.address || '') }, [order.address])

  const handleBlur = () => {
    setIsEditing(false)
    if (val !== order.address) onSave(order.id, 'address', val)
  }

  if (isEditing) {
    return (
      <textarea
        ref={inputRef}
        className="form-textarea"
        style={{ fontSize: '0.72rem', minHeight: 60, width: '100%', boxSizing: 'border-box' }}
        value={val}
        onChange={e => setVal(e.target.value)}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        onFocus={onInteraction}
        autoFocus
      />
    )
  }

  return (
    <div 
      onClick={() => {
        setIsEditing(true)
        if (onInteraction) onInteraction()
      }}
      style={{ cursor: 'pointer', minHeight: 20, whiteSpace: 'normal', fontSize: '0.72rem', color: 'var(--text-secondary)' }}
      title="Click to edit address"
    >
      {order.address || <span style={{ opacity: 0.3 }}>Empty Address</span>}
    </div>
  )
})

export const CityCell = React.memo(function CityCell({ order, onSave, onInteraction }) {
  const [val, setVal] = useState(order.city || '')
  const [isEditing, setIsEditing] = useState(false)
  const inputRef = useRef(null)

  useEffect(() => { setVal(order.city || '') }, [order.city])

  const handleBlur = async () => {
    setIsEditing(false)
    if (val !== order.city) {
      await onSave(order.id, 'city', val)
      
      // Prompt for dictionary mapping
      if (order.city && val && order.city.trim().toLowerCase() !== val.trim().toLowerCase()) {
        const confirmSave = window.confirm(`Save city mapping?\n\n"${order.city}" ➔ "${val}"\n\nThis will auto-correct future orders.`);
        if (confirmSave) {
          try {
            const apiBase = window.location.hostname === 'localhost' ? 'http://localhost:3001' : '';
            await fetch(`${apiBase}/api/cities/mappings`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${localStorage.getItem('trace_token')}`
              },
              body: JSON.stringify({ original_input: order.city, corrected_name: val })
            });
          } catch (e) {
            console.error('Failed to save city mapping', e);
          }
        }
      }
    }
  }

  if (isEditing) {
    return (
      <input
        ref={inputRef}
        type="text"
        className="form-input"
        style={{ fontSize: '0.72rem', width: '100%', boxSizing: 'border-box', padding: '2px 4px' }}
        value={val}
        onChange={e => setVal(e.target.value)}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        onFocus={onInteraction}
        autoFocus
      />
    )
  }

  return (
    <div 
      onClick={() => {
        setIsEditing(true)
        if (onInteraction) onInteraction()
      }}
      style={{
        cursor: 'pointer',
        minHeight: 20,
        fontSize: '0.73rem',
        fontWeight: 600,
        color: 'var(--text-primary)',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        maxWidth: '100%'
      }}
      title={order.city ? `${order.city} (click to edit)` : 'Click to edit city'}
    >
      {order.city || <span style={{ opacity: 0.35 }}>Missing</span>}
    </div>
  )
})

export const PaidAmountCell = React.memo(function PaidAmountCell({ order, onSave, onInteraction, onOpenVerifyAdvance }) {
  const [val, setVal] = useState(order.paid_amount || 0)
  const [isEditing, setIsEditing] = useState(false)

  useEffect(() => { setVal(order.paid_amount || 0) }, [order.paid_amount])

  const handleBlur = () => {
    setIsEditing(false)
    if (parseFloat(val) !== parseFloat(order.paid_amount)) onSave(order.id, 'paid_amount', val)
  }

  if (isEditing) {
    return (
      <input
        type="number"
        className="form-input"
        style={{ width: '100%', boxSizing: 'border-box', fontSize: '0.72rem', padding: '2px 4px' }}
        value={val}
        onChange={e => setVal(e.target.value)}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        onFocus={onInteraction}
        autoFocus
      />
    )
  }

  const isReturned = ['returned', 'return received', 'rto'].includes((order.delivery_status || '').toLowerCase())
  const paidAmt = parseFloat(order.paid_amount) || 0
  const orderPrice = parseFloat(order.price) || 0
  
  let surplusAmt = 0
  if (paidAmt > 0.9) {
    if (isReturned) {
      // Safety Guard: If paidAmt matches orderPrice (within 0.9 PKR tolerance), this is full payment of order price, NOT a surplus!
      if (Math.abs(paidAmt - orderPrice) <= 0.9) {
        surplusAmt = 0
      } else {
        surplusAmt = paidAmt
      }
    } else if (paidAmt - orderPrice > 0.9) {
      surplusAmt = paidAmt - orderPrice
    }
  }

  const bookedCod = (order.booked_cod_amount !== null && order.booked_cod_amount !== undefined)
    ? parseFloat(order.booked_cod_amount)
    : null
  const showCustomCodHint = bookedCod !== null
    && Number.isFinite(bookedCod)
    && Math.abs(bookedCod - orderPrice) > 0.9
    && Math.abs(paidAmt - orderPrice) > 0.9
  const advDiff = showCustomCodHint ? Math.round(orderPrice - bookedCod) : 0

  return (
    <div onClick={() => { setIsEditing(true); if (onInteraction) onInteraction(); }} style={{ cursor: 'pointer', fontWeight: 600 }}>
      <div>Rs {Math.round(paidAmt).toLocaleString()}</div>
      {showCustomCodHint && (
        <div
          style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 3, whiteSpace: 'normal', lineHeight: 1.25 }}
          title={`Booked COD Rs ${Math.round(bookedCod).toLocaleString()} vs Order Price Rs ${Math.round(orderPrice).toLocaleString()}. Cross-verify Rs ${Math.abs(advDiff).toLocaleString()} advance in bank, then verify below.`}
        >
          <div style={{ fontSize: '0.64rem', color: '#92400e', fontWeight: 700, whiteSpace: 'nowrap' }}>
            💵 COD Rs {Math.round(bookedCod).toLocaleString()}
          </div>
          {advDiff > 0 && (
            <div style={{ fontSize: '0.64rem', color: '#b45309', fontWeight: 800, whiteSpace: 'nowrap' }}>
              🏦 Adv Rs {advDiff.toLocaleString()}
            </div>
          )}
          {typeof onOpenVerifyAdvance === 'function' && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onOpenVerifyAdvance(order); }}
              style={{
                alignSelf: 'flex-start',
                marginTop: 1,
                padding: '2px 7px',
                borderRadius: 5,
                border: '1px solid rgba(16,185,129,0.45)',
                background: 'rgba(16,185,129,0.14)',
                color: '#059669',
                fontSize: '0.62rem',
                fontWeight: 800,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
              title="Verify bank advance receipt & mark full paid"
            >
              ✅ Verify Adv
            </button>
          )}
        </div>
      )}
      {!showCustomCodHint && order.advance_verified_at && (
        <div
          style={{ fontSize: '0.61rem', color: '#059669', fontWeight: 700, marginTop: 2 }}
          title={`Advance verified by ${order.advance_verified_by || 'Admin'} (${order.advance_bank_ref || 'Bank'})`}
        >
          ✓ Adv Verified
        </div>
      )}
      {surplusAmt > 0.9 && (
        <div style={{ fontSize: '0.65rem', color: '#eab308', fontWeight: 700, marginTop: '2px' }} title="Surplus cash collected from courier">
          ⚡ Surplus: +Rs {Math.round(surplusAmt).toLocaleString()}
        </div>
      )}
    </div>
  )
})

export const CourierFeeCell = React.memo(function CourierFeeCell({ order, onSave, onInteraction }) {
  const [val, setVal] = useState(order.courier_fee || 0)
  const [isEditing, setIsEditing] = useState(false)

  useEffect(() => { setVal(order.courier_fee || 0) }, [order.courier_fee])

  const handleBlur = () => {
    setIsEditing(false)
    if (parseFloat(val) !== parseFloat(order.courier_fee)) onSave(order.id, 'courier_fee', val)
  }

  if (isEditing) {
    return (
      <input
        type="number"
        className="form-input"
        style={{ width: '100%', boxSizing: 'border-box', fontSize: '0.72rem', padding: '2px 4px' }}
        value={val}
        onChange={e => setVal(e.target.value)}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        onFocus={onInteraction}
        autoFocus
      />
    )
  }

  return (
    <div onClick={() => { setIsEditing(true); if (onInteraction) onInteraction(); }} style={{ cursor: 'pointer', color: 'var(--text-muted)' }}>
      Rs {Math.round(parseFloat(order.courier_fee)||0).toLocaleString()}
    </div>
  )
})

export const CostCell = React.memo(function CostCell({ order, onSave, onInteraction }) {
  const [val, setVal] = useState(order.cost || 0)
  const [isEditing, setIsEditing] = useState(false)

  useEffect(() => { setVal(order.cost || 0) }, [order.cost])

  const handleBlur = () => {
    setIsEditing(false)
    if (parseFloat(val) !== parseFloat(order.cost)) onSave(order.id, 'cost', val)
  }

  if (isEditing) {
    return (
      <input
        type="number"
        className="form-input"
        style={{ width: '100%', boxSizing: 'border-box', fontSize: '0.72rem', padding: '2px 4px' }}
        value={val}
        onChange={e => setVal(e.target.value)}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        onFocus={onInteraction}
        autoFocus
      />
    )
  }

  return (
    <div onClick={() => { setIsEditing(true); if (onInteraction) onInteraction(); }} style={{ cursor: 'pointer', color: 'var(--text-muted)' }}>
      Rs {Math.round(parseFloat(order.cost)||0).toLocaleString()}
    </div>
  )
})

export const NoteCell = React.memo(function NoteCell({ order, onSave, onInteraction }) {
  const [val, setVal] = useState(order.notes || '')
  const [isEditing, setIsEditing] = useState(false)

  useEffect(() => { setVal(order.notes || '') }, [order.notes])

  const handleBlur = () => {
    setIsEditing(false)
    if (val !== order.notes) onSave(order.id, 'notes', val)
  }

  if (isEditing) {
    return (
      <textarea
        className="form-textarea"
        style={{ fontSize: '0.72rem', minHeight: 60, width: '100%', boxSizing: 'border-box' }}
        value={val}
        onChange={e => setVal(e.target.value)}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        onFocus={onInteraction}
        autoFocus
      />
    )
  }

  return (
    <div 
      onClick={() => {
        setIsEditing(true)
        if (onInteraction) onInteraction()
      }}
      style={{ cursor: 'pointer', minHeight: 20, whiteSpace: 'normal', fontSize: '0.72rem', color: 'var(--text-muted)' }}
    >
      {order.notes || <span style={{ color: 'var(--text-muted)' }}>No Notes</span>}
    </div>
  )
})
