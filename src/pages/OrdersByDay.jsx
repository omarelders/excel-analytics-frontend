import { useState, useEffect, useRef, useCallback } from 'react'
import api from '../api'
import { Calendar, Search, Loader2, AlertCircle, X } from 'lucide-react'
import { getStatusColor } from '../constants/statuses'
import TableSkeleton from '../components/TableSkeleton'
import { formatApiError, isAbortError, parseUtcDate } from '../utils/pageHelpers'
import './OrdersByDay.css'

function OrdersByDayPage() {
  const daysAbortRef = useRef(null)
  const ordersAbortRef = useRef(null)
  const searchAbortRef = useRef(null)
  const daysSeqRef = useRef(0)
  const ordersSeqRef = useRef(0)
  const searchSeqRef = useRef(0)

  const [days, setDays] = useState([])
  const [selectedDate, setSelectedDate] = useState(null)
  const [orders, setOrders] = useState([])
  const [loading, setLoading] = useState(false)
  const [daysLoading, setDaysLoading] = useState(true)
  const [daysError, setDaysError] = useState(null)
  const [ordersError, setOrdersError] = useState(null)
  const [searchDate, setSearchDate] = useState('')
  const [searchError, setSearchError] = useState('')

  // Global search state
  const [globalSearch, setGlobalSearch] = useState('')
  const [globalSearchInput, setGlobalSearchInput] = useState('')
  const [searchResults, setSearchResults] = useState([])
  const [searchTotal, setSearchTotal] = useState(0)
  const [searchLoading, setSearchLoading] = useState(false)
  const [isSearchMode, setIsSearchMode] = useState(false)

  const fetchDays = useCallback(async () => {
    daysAbortRef.current?.abort()
    const controller = new AbortController()
    daysAbortRef.current = controller
    const seq = ++daysSeqRef.current

    setDaysLoading(true)
    setDaysError(null)
    try {
      const res = await api.get('/shipments/days', { signal: controller.signal })
      if (seq !== daysSeqRef.current) return
      const daysList = res.data.days || []
      setDays(daysList)
      if (daysList.length > 0) {
        setSelectedDate(daysList[0])
      }
    } catch (err) {
      if (isAbortError(err) || seq !== daysSeqRef.current) return
      console.error('Failed to fetch days:', err)
      setDaysError(formatApiError(err, 'Failed to load shipping days'))
    } finally {
      if (seq === daysSeqRef.current) {
        setDaysLoading(false)
      }
    }
  }, [])

  const fetchOrders = useCallback(async (date) => {
    ordersAbortRef.current?.abort()
    const controller = new AbortController()
    ordersAbortRef.current = controller
    const seq = ++ordersSeqRef.current

    setLoading(true)
    setOrdersError(null)
    try {
      const res = await api.get('/shipments/by-day', {
        params: { date },
        signal: controller.signal
      })
      if (seq !== ordersSeqRef.current) return
      setOrders(res.data.data || [])
    } catch (err) {
      if (isAbortError(err) || seq !== ordersSeqRef.current) return
      console.error('Failed to fetch orders:', err)
      setOrdersError(formatApiError(err, 'Failed to load orders'))
      setOrders([])
    } finally {
      if (seq === ordersSeqRef.current) {
        setLoading(false)
      }
    }
  }, [])

  // Fetch available days on mount
  useEffect(() => {
    fetchDays()
    return () => {
      daysAbortRef.current?.abort()
      ordersAbortRef.current?.abort()
      searchAbortRef.current?.abort()
    }
  }, [fetchDays])

  // Fetch orders when date changes (only if not in search mode)
  useEffect(() => {
    if (selectedDate && !isSearchMode) {
      fetchOrders(selectedDate)
    }
  }, [selectedDate, isSearchMode, fetchOrders])

  // Global search function
  const handleGlobalSearch = async (e) => {
    e.preventDefault()
    const trimmed = globalSearchInput.trim()
    if (trimmed.length < 2) {
      setSearchError('Search must be at least 2 characters')
      return
    }

    searchAbortRef.current?.abort()
    const controller = new AbortController()
    searchAbortRef.current = controller
    const seq = ++searchSeqRef.current

    setSearchError('')
    setGlobalSearch(trimmed)
    setIsSearchMode(true)
    setSearchLoading(true)

    try {
      const res = await api.get('/shipments/search', {
        params: { query: trimmed },
        signal: controller.signal
      })
      if (seq !== searchSeqRef.current) return
      const rows = res.data.data || []
      const reportedTotal = Number(res.data.total)
      setSearchResults(rows)
      setSearchTotal(Number.isFinite(reportedTotal) && reportedTotal >= rows.length ? reportedTotal : rows.length)
    } catch (err) {
      if (isAbortError(err) || seq !== searchSeqRef.current) return
      console.error('Search failed:', err)
      setSearchError(formatApiError(err, 'Search failed'))
      setSearchResults([])
      setSearchTotal(0)
    } finally {
      if (seq === searchSeqRef.current) {
        setSearchLoading(false)
      }
    }
  }

  const clearSearch = () => {
    searchAbortRef.current?.abort()
    searchSeqRef.current += 1
    setGlobalSearch('')
    setGlobalSearchInput('')
    setSearchResults([])
    setSearchTotal(0)
    setSearchLoading(false)
    setIsSearchMode(false)
    setSearchError('')
    // Setting isSearchMode(false) triggers the [selectedDate, isSearchMode] effect automatically
  }

  // Validate date format (YYYY-MM-DD)
  const isValidDate = (dateStr) => {
    if (!dateStr) return false
    const regex = /^\d{4}-\d{2}-\d{2}$/
    if (!regex.test(dateStr)) return false

    const [year, month, day] = dateStr.split('-').map(Number)
    const date = new Date(Date.UTC(year, month - 1, day))
    return (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
    )
  }

  const handleDateSearch = (e) => {
    e.preventDefault()
    setSearchError('')

    if (!searchDate) {
      setSearchError('Please enter a date')
      return
    }

    if (!isValidDate(searchDate)) {
      setSearchError('Invalid date format. Use YYYY-MM-DD')
      return
    }

    setIsSearchMode(false)
    setSelectedDate(searchDate)
  }

  const handleDayClick = (day) => {
    searchAbortRef.current?.abort()
    setIsSearchMode(false)
    setGlobalSearch('')
    setGlobalSearchInput('')
    setSearchTotal(0)
    setSelectedDate(day)
  }

  const formatDisplayDate = (dateStr) => {
    const parsed = parseUtcDate(dateStr)
    if (!parsed) return dateStr || '-'
    return parsed.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      timeZone: 'UTC'
    })
  }

  // Determine which data to display
  const displayData = isSearchMode ? searchResults : orders
  const isDataLoading = isSearchMode ? searchLoading : loading

  return (
    <div className="orders-page">
      <div className="page-header">
        <h1>Orders by Day</h1>

        <div className="header-controls">
          {/* Global Search */}
          <form className="global-search" onSubmit={handleGlobalSearch}>
            <Search size={16} className="search-icon" />
            <input
              type="text"
              placeholder="Search all orders..."
              value={globalSearchInput}
              onChange={(e) => {
                setGlobalSearchInput(e.target.value)
                setSearchError('')
              }}
            />
            {isSearchMode && (
              <button type="button" className="clear-btn" onClick={clearSearch}>
                <X size={16} />
              </button>
            )}
            <button type="submit" className="search-btn">Search</button>
          </form>

          {/* Day Search */}
          <form className="day-search" onSubmit={handleDateSearch}>
            <input
              type="date"
              value={searchDate}
              onChange={(e) => {
                setSearchDate(e.target.value)
                setSearchError('')
              }}
            />
            <button type="submit">
              <Calendar size={16} />
            </button>
          </form>
        </div>
      </div>

      {searchError && (
        <div className="search-error">
          <AlertCircle size={14} />
          <span>{searchError}</span>
        </div>
      )}

      {isSearchMode && (
        <div className="search-mode-banner">
          <span>Showing results for: <strong>"{globalSearch}"</strong></span>
          <button onClick={clearSearch}>Clear Search</button>
        </div>
      )}

      {/* Day Tabs - hide when in search mode */}
      {!isSearchMode && (
        <div className="day-tabs">
          {daysLoading ? (
            <div className="loading-days">
              <Loader2 size={16} className="spin" />
              <span>Loading days...</span>
            </div>
          ) : daysError ? (
            <div className="days-error">
              <AlertCircle size={16} />
              <span>{daysError}</span>
              <button onClick={fetchDays} className="retry-btn">Retry</button>
            </div>
          ) : days.length === 0 ? (
            <div className="no-days">No shipping days found</div>
          ) : (
            days.map((day) => (
              <button
                key={day}
                className={`day-tab ${selectedDate === day ? 'active' : ''}`}
                onClick={() => handleDayClick(day)}
              >
                <Calendar size={14} />
                <span>{formatDisplayDate(day)}</span>
              </button>
            ))
          )}
        </div>
      )}

      {/* Orders Table */}
      <div className="orders-section">
        {isDataLoading ? (
          <TableSkeleton rows={10} />
        ) : ordersError && !isSearchMode ? (
          <div className="error-state">
            <AlertCircle size={24} />
            <p>{ordersError}</p>
            <button onClick={() => fetchOrders(selectedDate)} className="retry-btn">
              Retry
            </button>
          </div>
        ) : displayData.length === 0 ? (
          <div className="empty-state">
            <Calendar size={48} />
            <p>
              {isSearchMode
                ? `No orders found for "${globalSearch}"`
                : `No orders for ${selectedDate || 'selected date'}`
              }
            </p>
          </div>
        ) : (
          <div className="table-container">
            <table className="orders-table">
              <thead>
                <tr>
                  {Object.keys(displayData[0]).map((col) => (
                    <th key={col}>{col}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {displayData.map((order, idx) => (
                  <tr key={order.id ?? order['الكود'] ?? order.code ?? `order-${idx}`}>
                    {Object.entries(order).map(([key, val]) => (
                      <td key={key}>
                        {key === 'الحالة' ? (
                          <span className={`badge badge-${getStatusColor(val)}`}>{val}</span>
                        ) : (
                          val ?? '-'
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {!isDataLoading && displayData.length > 0 && (
          <div className="orders-count">
            {isSearchMode
              ? (searchTotal > displayData.length
                ? `Showing ${displayData.length} of ${searchTotal} orders`
                : `${displayData.length} orders found`)
              : `${displayData.length} orders`}
          </div>
        )}
      </div>
    </div>
  )
}

export default OrdersByDayPage
