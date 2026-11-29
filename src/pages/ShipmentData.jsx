import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import api from '../api'
import {
  ArrowLeft,
  Search,
  Loader2,
  AlertCircle,
  X,
  ChevronLeft,
  ChevronRight,
  ChevronFirst,
  ChevronLast,
  Package,
  Filter,
  RefreshCw,
} from 'lucide-react'
import { getStatusColor } from '../constants/statuses'
import { formatApiError, isAbortError, parseUtcDate } from '../utils/pageHelpers'
import './ShipmentData.css'

const PAGE_SIZE = 20

const DISPLAY_COLUMNS = [
  'الكود',
  'التاريخ',
  'العميل',
  'الوصف',
  'الحالة',
  'المستلم',
  'مدينة المستلم',
  'قيمة الطرد',
  'الوزن',
  'نوع السعر'
]

function ShipmentDataPage() {
  const { fileId } = useParams()
  const navigate = useNavigate()
  const abortRef = useRef(null)
  const fetchSeqRef = useRef(0)

  // Track fileId transitions to synchronously reset pagination, search, and filters
  const [prevFileId, setPrevFileId] = useState(fileId)

  // Data state
  const [filename, setFilename] = useState('')
  const [records, setRecords] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  // Pagination state
  const [currentPage, setCurrentPage] = useState(0)
  const [totalCount, setTotalCount] = useState(0)

  // Search state
  const [searchInput, setSearchInput] = useState('')
  const [searchTerm, setSearchTerm] = useState('')

  // Filter states
  const [statusFilter, setStatusFilter] = useState('')
  const [showFilters, setShowFilters] = useState(false)
  const [statuses, setStatuses] = useState([])

  if (fileId !== prevFileId) {
    setPrevFileId(fileId)
    setCurrentPage(0)
    setSearchInput('')
    setSearchTerm('')
    setStatusFilter('')
    setShowFilters(false)
    setStatuses([])
    setFilename('')
    setRecords([])
    setTotalCount(0)
    setError(null)
  }

  const fetchData = useCallback(async (page = 0, search = '') => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const seq = ++fetchSeqRef.current

    setLoading(true)
    setError(null)
    try {
      const params = {
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE
      }
      if (search) params.search = search

      const response = await api.get(`/shipments/file/${fileId}`, {
        params,
        signal: controller.signal
      })
      if (seq !== fetchSeqRef.current) return

      const rows = response.data.data || []
      setFilename(response.data.filename || '')
      setRecords(rows)
      setTotalCount(response.data.total || 0)

      // Extract unique statuses for filter
      const uniqueStatuses = [...new Set(rows.map(r => r['الحالة']).filter(Boolean))]
      setStatuses(prev => [...new Set([...prev, ...uniqueStatuses])])
    } catch (err) {
      if (isAbortError(err) || seq !== fetchSeqRef.current) return
      console.error('Failed to fetch shipment data:', err)
      setError(formatApiError(err, 'Failed to load data'))
      setRecords([])
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false)
      }
    }
  }, [fileId])

  useEffect(() => {
    fetchData(currentPage, searchTerm)
    return () => {
      abortRef.current?.abort()
    }
  }, [fetchData, currentPage, searchTerm])

  const handleSearch = (e) => {
    e.preventDefault()
    setSearchTerm(searchInput.trim())
    setCurrentPage(0)
  }

  const clearSearch = () => {
    setSearchInput('')
    setSearchTerm('')
    setCurrentPage(0)
  }

  const clearFilters = () => {
    setStatusFilter('')
  }

  // Apply client-side filters
  const filteredRecords = useMemo(() => {
    return records.filter(r => {
      if (statusFilter && r['الحالة'] !== statusFilter) {
        return false
      }
      return true
    })
  }, [records, statusFilter])

  const hasActiveFilters = Boolean(statusFilter)

  const formatCellValue = (col, value) => {
    if (value === null || value === undefined || value === '') return '-'
    if (col === 'التاريخ' && typeof value === 'string') {
      const parsed = parseUtcDate(value)
      if (parsed) {
        return parsed.toLocaleDateString('en-GB', {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          timeZone: 'UTC'
        })
      }
    }
    return value
  }

  const totalPages = Math.ceil(totalCount / PAGE_SIZE)

  return (
    <div className="shipment-data-page">
      {/* Header */}
      <div className="page-header">
        <button className="back-btn" onClick={() => navigate('/')}>
          <ArrowLeft size={18} />
          <span>Back to Files</span>
        </button>
        <h1>{filename || 'Shipment Data'}</h1>
      </div>

      {/* Controls Bar */}
      <div className="controls-bar">
        <form className="search-bar" onSubmit={handleSearch}>
          <Search size={16} />
          <input
            type="text"
            placeholder="Search by code, client, recipient..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
          {searchTerm && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={clearSearch}>
              <X size={16} />
            </button>
          )}
          <button type="submit" className="btn btn-primary btn-sm">Search</button>
        </form>

        <button
          className={`filter-toggle ${showFilters ? 'active' : ''}`}
          onClick={() => setShowFilters(!showFilters)}
        >
          <Filter size={16} />
          <span>Filters</span>
          {hasActiveFilters && <span className="filter-badge">•</span>}
        </button>

        <button
          className="refresh-btn"
          onClick={() => fetchData(currentPage, searchTerm)}
          disabled={loading}
        >
          <RefreshCw size={16} className={loading ? 'spin' : ''} />
        </button>
      </div>

      {/* Filter Panel */}
      {showFilters && (
        <div className="filter-panel">
          <div className="filter-group">
            <label>الحالة (Status)</label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="">All</option>
              {statuses.map(status => (
                <option key={status} value={status}>{status}</option>
              ))}
            </select>
          </div>

          {hasActiveFilters && (
            <button className="clear-filters-btn" onClick={clearFilters}>
              <X size={14} />
              Clear Filters
            </button>
          )}
        </div>
      )}

      {searchTerm && (
        <div className="search-info">
          Showing results for: <strong>"{searchTerm}"</strong>
        </div>
      )}

      {hasActiveFilters && (
        <div className="search-info" style={{ fontSize: '0.85rem', opacity: 0.85 }}>
          Status filter applies to the current page ({filteredRecords.length} of {records.length} rows shown; total file rows: {totalCount}).
        </div>
      )}

      {/* Data Table */}
      <div className="data-section">
        {error && (
          <div className="alert error">
            <AlertCircle size={16} />
            <span>{error}</span>
            <button className="btn btn-outline btn-sm" onClick={() => fetchData(currentPage, searchTerm)}>
              Retry
            </button>
          </div>
        )}

        {loading ? (
          <div className="loading-state">
            <Loader2 className="spin" size={32} />
            <p>Loading data...</p>
          </div>
        ) : (
          <>
            {filteredRecords.length === 0 ? (
              <div className="empty-state">
                <Package size={48} />
                <p>{hasActiveFilters ? 'No records match your filters on this page' : (searchTerm ? `No records match "${searchTerm}"` : 'No records in this file')}</p>
              </div>
            ) : (
              <div className="table-wrapper">
                <table className="modern-table">
                  <thead>
                    <tr>
                      {DISPLAY_COLUMNS.map((col) => (
                        <th key={col}>{col}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRecords.map((record, idx) => (
                      <tr key={record.id ?? record['الكود'] ?? record.code ?? `${currentPage}-${idx}`}>
                        {DISPLAY_COLUMNS.map((col) => (
                          <td key={col}>
                            {col === 'الحالة' && record[col] ? (
                              <span className={`badge badge-${getStatusColor(record[col])}`}>
                                {record[col]}
                              </span>
                            ) : (
                              formatCellValue(col, record[col])
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Pagination */}
            {totalPages > 0 && (
              <div className="table-footer">
                <div className="table-pagination">
                  <button
                    className="pagination-btn"
                    onClick={() => setCurrentPage(0)}
                    disabled={currentPage === 0}
                  >
                    <ChevronFirst size={18} />
                  </button>
                  <button
                    className="pagination-btn"
                    onClick={() => setCurrentPage(p => Math.max(0, p - 1))}
                    disabled={currentPage === 0}
                  >
                    <ChevronLeft size={18} />
                  </button>
                  <button
                    className="pagination-btn"
                    onClick={() => setCurrentPage(p => Math.min(totalPages - 1, p + 1))}
                    disabled={currentPage >= totalPages - 1}
                  >
                    <ChevronRight size={18} />
                  </button>
                  <button
                    className="pagination-btn"
                    onClick={() => setCurrentPage(totalPages - 1)}
                    disabled={currentPage >= totalPages - 1}
                  >
                    <ChevronLast size={18} />
                  </button>
                </div>
                <span className="table-info">
                  {totalCount === 0 ? 0 : currentPage * PAGE_SIZE + 1}-{Math.min((currentPage + 1) * PAGE_SIZE, totalCount)} من {totalCount}
                  {hasActiveFilters && ` (${filteredRecords.length} shown on this page after filters)`}
                </span>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export default ShipmentDataPage
