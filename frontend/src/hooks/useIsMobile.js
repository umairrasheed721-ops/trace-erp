import { useState, useEffect } from 'react'

/**
 * Shared reactive mobile viewport detector for all Trace ERP modules.
 * Matches WholesaleMobileApp's 820px threshold so Desktop (>820px) stays 100% untouched.
 */
export default function useIsMobile(breakpoint = 820) {
  const [isMobile, setIsMobile] = useState(() => {
    try {
      return typeof window !== 'undefined' && window.innerWidth <= breakpoint
    } catch (_) {
      return false
    }
  })

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const mq = window.matchMedia ? window.matchMedia(`(max-width: ${breakpoint}px)`) : null
    const update = () => {
      try {
        setIsMobile(mq ? mq.matches : window.innerWidth <= breakpoint)
      } catch (_) {}
    }
    update()
    if (mq && mq.addEventListener) {
      mq.addEventListener('change', update)
      return () => mq.removeEventListener('change', update)
    }
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [breakpoint])

  return isMobile
}
