const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/
const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/
const ISO_DATETIME_RE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)(.*)$/
const TZ_SUFFIX_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i

/**
 * Extracts a safe, user-facing string from Axios/FastAPI/SlowAPI/offline errors.
 * Always returns a non-empty string (never "[object Object]").
 */
export function formatApiError(err, fallback = 'Operation failed') {
  if (!err) return fallback
  if (typeof err === 'string') return err.trim() || fallback

  if (err.isQueued) {
    return typeof err.message === 'string' && err.message.trim()
      ? err.message.trim()
      : 'Saved offline. It will sync automatically when you are back online.'
  }

  const data = err.response?.data ?? (typeof err === 'object' && ('detail' in err || 'error' in err) ? err : null)

  if (data && typeof data === 'object') {
    const { detail, error, message } = data

    if (Array.isArray(detail)) {
      const parts = detail
        .map((item) => {
          if (typeof item === 'string') return item.trim()
          if (item && typeof item === 'object' && typeof item.msg === 'string') {
            return item.msg.trim()
          }
          return ''
        })
        .filter(Boolean)
      if (parts.length > 0) return parts.join('; ')
    }

    if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
      for (const candidate of [detail.message, detail.error, detail.detail]) {
        if (typeof candidate === 'string' && candidate.trim()) {
          return candidate.trim()
        }
      }
    }

    if (typeof detail === 'string' && detail.trim()) {
      return detail.trim()
    }

    if (typeof error === 'string' && error.trim()) {
      return error.trim()
    }

    if (typeof message === 'string' && message.trim()) {
      return message.trim()
    }
  }

  if (!err.response && typeof err.message === 'string' && err.message.trim()) {
    return err.message.trim()
  }

  return fallback
}

/**
 * Returns true if an error represents an aborted/canceled request.
 */
export function isAbortError(err) {
  return (
    err?.code === 'ERR_CANCELED' ||
    err?.name === 'AbortError' ||
    err?.name === 'CanceledError'
  )
}

/**
 * Safely parses ISO-8601 UTC strings, date-only strings, and legacy
 * space-separated UTC timestamps across Safari/WebKit and Chromium.
 * Returns null if invalid.
 */
export function parseUtcDate(value) {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value
  }
  if (typeof value === 'number') {
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? null : d
  }
  if (typeof value !== 'string') return null

  const trimmed = value.trim()
  if (!trimmed) return null

  if (ISO_DATE_ONLY_RE.test(trimmed)) {
    const d = new Date(`${trimmed}T00:00:00Z`)
    return Number.isNaN(d.getTime()) ? null : d
  }

  const dtMatch = ISO_DATETIME_RE.exec(trimmed)
  if (dtMatch) {
    const [, datePart, rawTime, rawTz] = dtMatch
    // Truncate microsecond precision to 3ms digits for older Safari/WebKit compatibility
    const timePart = rawTime.replace(/(\.\d{3})\d+/, '$1')
    const tzTrimmed = rawTz.trim()
    let tzPart = 'Z'
    if (tzTrimmed && TZ_SUFFIX_RE.test(tzTrimmed)) {
      tzPart = tzTrimmed.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
    }
    const d = new Date(`${datePart}T${timePart}${tzPart}`)
    return Number.isNaN(d.getTime()) ? null : d
  }

  const fallbackDate = new Date(trimmed)
  return Number.isNaN(fallbackDate.getTime()) ? null : fallbackDate
}

/**
 * Neutralizes spreadsheet formula injection (CSV/Excel DDE) by prefixing
 * strings starting with =, +, -, @, tab, or CR with a single quote.
 * Numbers, booleans, null/undefined, and plain text pass through unchanged.
 */
export function sanitizeExcelCell(value) {
  if (typeof value !== 'string') return value
  if (FORMULA_PREFIX_RE.test(value)) {
    return `'${value}`
  }
  return value
}
