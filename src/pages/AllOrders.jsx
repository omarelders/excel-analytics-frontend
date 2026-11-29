import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import api from '../api'
import { ChevronLeft, ChevronRight, ChevronFirst, ChevronLast, Package, DollarSign, Filter, X, Loader2, AlertCircle, Info, Check, Calendar, ChevronDown, Trash2, Pencil, Edit3, BarChart3, Search, Download } from 'lucide-react'
import ExportModal from '../components/ExportModal'
import { getStatusColor } from '../constants/statuses'
import TableSkeleton from '../components/TableSkeleton'
import SearchAutocomplete from '../components/SearchAutocomplete'
import { useAuth } from '../context/AuthContext'
import { formatApiError, isAbortError, sanitizeExcelCell } from '../utils/pageHelpers'
import './AllOrders.css'

const PAGE_SIZE = 100
const MAX_EXPORT_BATCHES = 500
const RETURNED_STATUSES = ['مرتجع', 'ارتجاع للراسل', 'تم الارجاع للراسل', 'ملغى']

const EXPORT_COLUMNS = [
  { key: 'الكود', label: 'الكود' },
  { key: 'التاريخ', label: 'التاريخ' },
  { key: 'العميل', label: 'العميل' },
  { key: 'الفرع', label: 'الفرع' },
  { key: 'الوصف', label: 'الوصف' },
  { key: 'الحالة', label: 'الحالة' },
  { key: 'اسم الراسل', label: 'اسم الراسل' },
  { key: 'مدينة الراسل', label: 'مدينة الراسل' },
  { key: 'المستلم', label: 'المستلم' },
  { key: 'مدينة المستلم', label: 'مدينة المستلم' },
  { key: 'منطقة المستلم', label: 'منطقة المستلم' },
  { key: 'عنوان المستلم', label: 'عنوان المستلم' },
  { key: 'هاتف المستلم', label: 'هاتف المستلم' },
  { key: 'موبايل المستلم', label: 'موبايل المستلم' },
  { key: 'قيمة الطرد', label: 'قيمة الطرد' },
  { key: 'الرسوم', label: 'الرسوم' },
  { key: 'صافي سعر الطرد', label: 'صافي سعر الطرد' },
  { key: 'القيمة الإجمالية', label: 'القيمة الإجمالية' },
  { key: 'نوع السعر', label: 'نوع السعر' },
  { key: 'الوزن', label: 'الوزن' },
  { key: 'عدد القطع', label: 'عدد القطع' },
  { key: 'ملاحظات', label: 'ملاحظات' }
]

function AllOrdersPage() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const isAdmin = Boolean(user?.is_admin)

  // Abort & sequence refs for race-free async requests
  const shipmentsAbortRef = useRef(null)
  const fetchSeqRef = useRef(0)
  const statsAbortRef = useRef(null)
  const statsSeqRef = useRef(0)
  const toastTimerRef = useRef(null)
  // Ref holds live autocomplete text so keystrokes don't re-render the full table
  const searchDraftRef = useRef('')

  const [shipments, setShipments] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [currentPage, setCurrentPage] = useState(0)
  const [totalCount, setTotalCount] = useState(0)
  const [searchTerm, setSearchTerm] = useState('')

  // Filter states
  const [priceTypeFilter, setPriceTypeFilter] = useState('')
  const [amountMin, setAmountMin] = useState('')
  const [amountMax, setAmountMax] = useState('')
  const [showFilters, setShowFilters] = useState(false)

  // Date filter states
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')

  // Stats
  const [stats, setStats] = useState({ totalOrders: 0, totalPrice: 0 })

  // Get unique price types for filter dropdown
  const [priceTypes, setPriceTypes] = useState([])

  // Status update state
  const [updatingStatus, setUpdatingStatus] = useState(null)
  const [openDropdown, setOpenDropdown] = useState(null)

  // Stats popup state
  const [showStatsPopup, setShowStatsPopup] = useState(false)
  const [statusCounts, setStatusCounts] = useState({})
  const [statusMessage, setStatusMessage] = useState(null)

  // Row selection state
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [isEditMode, setIsEditMode] = useState(false)

  // Clear selection whenever page or active filters change
  const selectionScopeKey = `${currentPage}|${searchTerm}|${dateFrom}|${dateTo}|${priceTypeFilter}|${amountMin}|${amountMax}`
  const [prevSelectionScope, setPrevSelectionScope] = useState(selectionScopeKey)
  if (selectionScopeKey !== prevSelectionScope) {
    setPrevSelectionScope(selectionScopeKey)
    if (selectedIds.size > 0) {
      setSelectedIds(new Set())
    }
  }

  // Delete confirmation modal state
  const [showDeleteModal, setShowDeleteModal] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)

  // Edit modal state
  const [showEditModal, setShowEditModal] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [editData, setEditData] = useState({
    code: '',
    amount: '',
    description: '',
    originalDescription: ''
  })

  // Export modal state
  const [showExportModal, setShowExportModal] = useState(false)
  const [isExporting, setIsExporting] = useState(false)

  // Available statuses for dropdown - fetched from backend
  const [availableStatuses, setAvailableStatuses] = useState([])

  const showToast = useCallback((message, durationMs = 3000) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current)
      toastTimerRef.current = null
    }
    setStatusMessage(message)
    if (message && durationMs > 0) {
      toastTimerRef.current = setTimeout(() => {
        setStatusMessage(null)
        toastTimerRef.current = null
      }, durationMs)
    }
  }, [])

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current)
      }
      shipmentsAbortRef.current?.abort()
      statsAbortRef.current?.abort()
    }
  }, [])

  const fetchShipments = useCallback(async (page = 0, search = '', dateFromVal = '', dateToVal = '') => {
    shipmentsAbortRef.current?.abort()
    const controller = new AbortController()
    shipmentsAbortRef.current = controller
    const seq = ++fetchSeqRef.current

    setLoading(true)
    setError(null)
    try {
      const params = { limit: PAGE_SIZE, offset: page * PAGE_SIZE }
      if (search) params.search = search
      if (dateFromVal) params.date_from = dateFromVal
      if (dateToVal) params.date_to = dateToVal

      const response = await api.get('/shipments', {
        params,
        signal: controller.signal
      })
      if (seq !== fetchSeqRef.current) return

      const rows = Array.isArray(response?.data?.data) ? response.data.data : []
      setShipments(rows)
      setTotalCount(Number(response?.data?.total) || 0)

      // Extract unique price types
      const types = [...new Set(rows.map(s => s['نوع السعر']).filter(Boolean))]
      setPriceTypes(prev => [...new Set([...prev, ...types])])
    } catch (err) {
      if (isAbortError(err) || seq !== fetchSeqRef.current) return
      console.error('Failed to fetch shipments:', err)
      setError(formatApiError(err, 'Failed to load orders'))
      setShipments([])
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false)
      }
    }
  }, [])

  // Fetch stats in a single aggregated /api/analytics request (both unfiltered and date-filtered)
  const fetchStats = useCallback(async (dateFromVal = '', dateToVal = '') => {
    statsAbortRef.current?.abort()
    const controller = new AbortController()
    statsAbortRef.current = controller
    const seq = ++statsSeqRef.current

    try {
      const params = {}
      if (dateFromVal) params.date_from = dateFromVal
      if (dateToVal) params.date_to = dateToVal

      const response = await api.get('/api/analytics', { params, signal: controller.signal })
      if (seq !== statsSeqRef.current) return

      const summary = response.data?.summary || {}
      const distribution = Array.isArray(response.data?.status_distribution)
        ? response.data.status_distribution
        : []

      const counts = {}
      let knownStatusTotal = 0
      distribution.forEach((entry) => {
        const key = entry.status || 'غير معروف'
        const count = Number(entry.count) || 0
        counts[key] = (counts[key] || 0) + count
        knownStatusTotal += count
      })

      const totalOrders = Number(summary.total_shipments) || 0
      if (totalOrders > knownStatusTotal) {
        counts['غير معروف'] = (counts['غير معروف'] || 0) + (totalOrders - knownStatusTotal)
      }

      setStats({
        totalOrders,
        totalPrice: Number(summary.total_value) || 0
      })
      setStatusCounts(counts)
    } catch (err) {
      if (isAbortError(err) || seq !== statsSeqRef.current) return
      console.error('Failed to fetch stats:', err)
    }
  }, [])

  // Fetch status constants from backend (single source of truth)
  useEffect(() => {
    const controller = new AbortController()
    api.get('/statuses', { signal: controller.signal })
      .then((response) => {
        setAvailableStatuses(response.data?.target_statuses || [])
      })
      .catch((err) => {
        if (!isAbortError(err)) {
          console.error('Failed to fetch statuses:', err)
        }
      })
    return () => controller.abort()
  }, [])

  // Update shipment status
  const updateStatus = async (shipmentCode, newStatus, previousStatus, orderValue) => {
    setUpdatingStatus(shipmentCode)
    showToast(null)
    setOpenDropdown(null)
    try {
      await api.patch(`/shipments/${encodeURIComponent(shipmentCode)}/status?new_status=${encodeURIComponent(newStatus)}`)

      // Update local state
      setShipments(prev => prev.map(s =>
        s['الكود'] === shipmentCode ? { ...s, 'الحالة': newStatus } : s
      ))

      // Update stats: if changing TO a returned status, deduct value; if changing FROM a returned status, add value back
      const isNewReturned = RETURNED_STATUSES.includes(newStatus)
      const wasPrevReturned = RETURNED_STATUSES.includes(previousStatus)
      if (isNewReturned && !wasPrevReturned) {
        setStats(prev => ({ ...prev, totalPrice: prev.totalPrice - (orderValue || 0) }))
      } else if (wasPrevReturned && !isNewReturned) {
        setStats(prev => ({ ...prev, totalPrice: prev.totalPrice + (orderValue || 0) }))
      }

      // Update status counts with normalized empty/null key
      const prevKey = previousStatus || 'غير معروف'
      const nextKey = newStatus || 'غير معروف'
      setStatusCounts(prev => ({
        ...prev,
        [prevKey]: Math.max(0, (prev[prevKey] || 0) - 1),
        [nextKey]: (prev[nextKey] || 0) + 1
      }))

      showToast({ type: 'success', text: `تم تحديث الحالة إلى "${newStatus}"` }, 3000)
    } catch (err) {
      if (err?.isQueued) {
        showToast({
          type: 'info',
          text: formatApiError(err, 'تم حفظ تحديث الحالة للمزامنة عند عودة الاتصال')
        }, 4000)
      } else {
        console.error('Failed to update status:', err)
        showToast({
          type: 'error',
          text: formatApiError(err, 'فشل في تحديث الحالة')
        }, 4000)
      }
    } finally {
      setUpdatingStatus(null)
    }
  }

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (!e.target.closest('.status-dropdown-container')) {
        setOpenDropdown(null)
      }
    }
    document.addEventListener('click', handleClickOutside)
    return () => document.removeEventListener('click', handleClickOutside)
  }, [])

  useEffect(() => {
    fetchShipments(currentPage, searchTerm, dateFrom, dateTo)
  }, [currentPage, searchTerm, dateFrom, dateTo, fetchShipments])

  useEffect(() => {
    fetchStats(dateFrom, dateTo)
  }, [dateFrom, dateTo, fetchStats])

  // Handle search from autocomplete component
  const handleSearch = useCallback((value) => {
    searchDraftRef.current = value
    setSearchTerm(value)
    setCurrentPage(0)
  }, [])

  const handleAutocompleteInputChange = useCallback((value) => {
    searchDraftRef.current = value
  }, [])

  const clearFilters = () => {
    setPriceTypeFilter('')
    setAmountMin('')
    setAmountMax('')
    setDateFrom('')
    setDateTo('')
    setCurrentPage(0)
  }

  // Apply client-side filters
  const filteredShipments = useMemo(() => {
    return shipments.filter(s => {
      if (priceTypeFilter && s['نوع السعر'] !== priceTypeFilter) {
        return false
      }
      const amount = s['قيمة الطرد'] || 0
      if (amountMin && amount < parseFloat(amountMin)) {
        return false
      }
      if (amountMax && amount > parseFloat(amountMax)) {
        return false
      }
      return true
    })
  }, [shipments, priceTypeFilter, amountMin, amountMax])

  // Selection handlers
  const toggleSelect = (code) => {
    if (!isAdmin) return
    setSelectedIds(prev => {
      const newSet = new Set(prev)
      if (newSet.has(code)) {
        newSet.delete(code)
      } else {
        newSet.add(code)
      }
      return newSet
    })
  }

  const toggleSelectAll = () => {
    if (!isAdmin) return
    const allFilteredSelected = filteredShipments.length > 0 && filteredShipments.every(s => selectedIds.has(s['الكود']))
    if (allFilteredSelected) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(filteredShipments.map(s => s['الكود'])))
    }
  }

  const clearSelection = () => {
    setSelectedIds(new Set())
  }

  // Delete handlers with single confirmation
  const handleDeleteClick = () => {
    if (!isAdmin || selectedIds.size === 0) return
    setShowDeleteModal(true)
  }

  const handleConfirmDelete = async () => {
    if (!isAdmin || selectedIds.size === 0) return
    setIsDeleting(true)
    const targetCodes = Array.from(selectedIds)

    try {
      const results = await Promise.allSettled(
        targetCodes.map((code) =>
          api.delete(`/shipments/${encodeURIComponent(code)}`).then(() => code)
        )
      )

      const succeededCodes = []
      const queuedCodes = []
      const failedReasons = []

      results.forEach((result, idx) => {
        if (result.status === 'fulfilled') {
          succeededCodes.push(targetCodes[idx])
        } else if (result.reason?.isQueued) {
          queuedCodes.push(targetCodes[idx])
        } else {
          failedReasons.push(result.reason)
        }
      })

      const resolvedSet = new Set([...succeededCodes, ...queuedCodes])
      setSelectedIds(prev => {
        const next = new Set(prev)
        resolvedSet.forEach(code => next.delete(code))
        return next
      })

      if (failedReasons.length === 0 && queuedCodes.length === 0) {
        showToast({ type: 'success', text: `تم حذف ${succeededCodes.length} طلبات بنجاح` }, 3000)
      } else if (failedReasons.length === 0 && succeededCodes.length === 0) {
        showToast({
          type: 'info',
          text: `تمت جدولة حذف ${queuedCodes.length} طلبات للمزامنة عند الاتصال`
        }, 4000)
      } else if (succeededCodes.length > 0 || queuedCodes.length > 0) {
        const handled = succeededCodes.length + queuedCodes.length
        showToast({
          type: 'error',
          text: `تم حذف ${handled} وفشل حذف ${failedReasons.length}: ${formatApiError(failedReasons[0], 'خطأ غير معروف')}`
        }, 5000)
      } else {
        showToast({
          type: 'error',
          text: formatApiError(failedReasons[0], 'فشل في حذف الطلبات')
        }, 4000)
      }

      if (succeededCodes.length > 0) {
        const succeededSet = new Set(succeededCodes)
        const deletedAllOnPage = shipments.length > 0 && shipments.every(s => succeededSet.has(s['الكود']))
        if (currentPage > 0 && deletedAllOnPage) {
          setCurrentPage(currentPage - 1)
        } else {
          fetchShipments(currentPage, searchTerm, dateFrom, dateTo)
        }
        fetchStats(dateFrom, dateTo)
      }
    } finally {
      setIsDeleting(false)
      setShowDeleteModal(false)
    }
  }

  const cancelDelete = () => {
    setShowDeleteModal(false)
  }

  // Edit handlers - only works when admin and exactly 1 item is selected
  const handleEditClick = () => {
    if (!isAdmin || selectedIds.size !== 1) return
    const code = Array.from(selectedIds)[0]
    const shipment = filteredShipments.find(s => s['الكود'] === code) || shipments.find(s => s['الكود'] === code)
    if (shipment) {
      const desc = shipment['الوصف'] ?? ''
      setEditData({
        code,
        amount: shipment['قيمة الطرد'] ?? '',
        description: desc,
        originalDescription: desc
      })
      setShowEditModal(true)
    }
  }

  const handleConfirmEdit = async () => {
    if (!isAdmin) return
    setIsEditing(true)
    try {
      const params = new URLSearchParams()
      if (editData.amount !== '' && editData.amount !== null && editData.amount !== undefined) {
        params.append('amount', editData.amount)
      }
      if (editData.description !== editData.originalDescription) {
        params.append('description', editData.description ?? '')
      }

      if (!params.toString()) {
        setShowEditModal(false)
        return
      }

      await api.patch(`/shipments/${encodeURIComponent(editData.code)}?${params.toString()}`)

      showToast({ type: 'success', text: 'تم تحديث الطلب بنجاح' }, 3000)

      clearSelection()
      fetchShipments(currentPage, searchTerm, dateFrom, dateTo)
      fetchStats(dateFrom, dateTo)
    } catch (err) {
      if (err?.isQueued) {
        clearSelection()
        showToast({
          type: 'info',
          text: formatApiError(err, 'تم حفظ التعديل للمزامنة عند عودة الاتصال')
        }, 4000)
      } else {
        console.error('Failed to edit shipment:', err)
        showToast({
          type: 'error',
          text: formatApiError(err, 'فشل في تحديث الطلب')
        }, 4000)
      }
    } finally {
      setIsEditing(false)
      setShowEditModal(false)
    }
  }

  const cancelEdit = () => {
    setShowEditModal(false)
  }

  // Export handlers (dynamic exceljs import + early pagination stop + formula sanitization)
  const handleExport = async (selectedColumns, exportLimit = null) => {
    setIsExporting(true)
    setShowExportModal(false)
    showToast({ type: 'info', text: 'جاري تجهيز ملف إكسيل...' }, 0)

    try {
      const baseParams = {}
      if (dateFrom) baseParams.date_from = dateFrom
      if (dateTo) baseParams.date_to = dateTo
      if (searchTerm) baseParams.search = searchTerm

      const targetLimit = exportLimit && exportLimit > 0 ? exportLimit : null
      let offset = 0
      let totalOrders = 0
      let fetchedCount = 0
      let batchesFetched = 0
      const recordsToExport = []

      while (batchesFetched < MAX_EXPORT_BATCHES) {
        const remaining = targetLimit !== null && !priceTypeFilter && !amountMin && !amountMax
          ? Math.min(PAGE_SIZE, targetLimit - recordsToExport.length)
          : PAGE_SIZE
        if (remaining <= 0) break

        const response = await api.get('/shipments', {
          params: { ...baseParams, limit: remaining, offset }
        })
        const pageData = response.data?.data || []
        if (batchesFetched === 0) {
          totalOrders = Number(response.data?.total) || 0
        }

        fetchedCount += pageData.length
        for (const s of pageData) {
          if (priceTypeFilter && s['نوع السعر'] !== priceTypeFilter) continue
          const amount = s['قيمة الطرد'] || 0
          if (amountMin && amount < parseFloat(amountMin)) continue
          if (amountMax && amount > parseFloat(amountMax)) continue
          recordsToExport.push(s)
          if (targetLimit !== null && recordsToExport.length >= targetLimit) {
            break
          }
        }

        if (
          pageData.length === 0 ||
          fetchedCount >= totalOrders ||
          (targetLimit !== null && recordsToExport.length >= targetLimit)
        ) {
          break
        }
        offset += pageData.length
        batchesFetched += 1
      }

      if (recordsToExport.length === 0) {
        showToast({ type: 'error', text: 'لا توجد بيانات للتصدير' }, 3000)
        return
      }

      const excelModule = await import('exceljs')
      const ExcelJS = excelModule.default || excelModule
      const workbook = new ExcelJS.Workbook()
      const worksheet = workbook.addWorksheet('الطلبات', {
        views: [{ rightToLeft: true }]
      })

      worksheet.columns = selectedColumns.map((colKey) => ({
        header: sanitizeExcelCell(colKey),
        key: colKey,
        width: Math.max(colKey.length + 4, 16)
      }))

      recordsToExport.forEach((row) => {
        const sanitizedRow = {}
        selectedColumns.forEach((colKey) => {
          const rawVal = row[colKey]
          sanitizedRow[colKey] = rawVal === null || rawVal === undefined ? '' : sanitizeExcelCell(rawVal)
        })
        worksheet.addRow(sanitizedRow)
      })

      const buffer = await workbook.xlsx.writeBuffer()
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      const dateStr = new Date().toISOString().split('T')[0]
      link.href = url
      link.download = `shipments_export_${dateStr}.xlsx`
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)

      showToast({ type: 'success', text: 'تم تصدير الملف بنجاح' }, 3000)
    } catch (err) {
      console.error('Export failed:', err)
      showToast({ type: 'error', text: formatApiError(err, 'فشل تصدير الملف') }, 4000)
    } finally {
      setIsExporting(false)
    }
  }

  const hasActiveFilters = priceTypeFilter || amountMin || amountMax || dateFrom || dateTo

  const totalPages = Math.ceil(totalCount / PAGE_SIZE)

  return (
    <div className="all-orders-page">
      {/* Status Message Toast */}
      {statusMessage && createPortal(
        <div className={`status-toast ${statusMessage.type}`}>
          {statusMessage.type === 'success' ? (
            <Check size={16} />
          ) : statusMessage.type === 'info' ? (
            <Info size={16} />
          ) : (
            <AlertCircle size={16} />
          )}
          <span>{statusMessage.text}</span>
        </div>,
        document.body
      )}

      {/* Stats Popup */}
      {showStatsPopup && (
        <div className="stats-popup-overlay" onClick={() => setShowStatsPopup(false)}>
          <div className="stats-popup" onClick={(e) => e.stopPropagation()}>
            <div className="stats-popup-header">
              <h3>توزيع الطلبات حسب الحالة</h3>
              <button className="close-popup-btn" onClick={() => setShowStatsPopup(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="stats-popup-content">
              {Object.entries(statusCounts).map(([status, count]) => (
                <div key={status} className="status-count-row">
                  <span className={`badge badge-${getStatusColor(status)}`}>{status}</span>
                  <span className="status-count-value">{count.toLocaleString()}</span>
                </div>
              ))}
              {Object.keys(statusCounts).length > 0 && (
                <div className="status-count-row delivery-percentage">
                  <span className="percentage-label">نسبة التسليم</span>
                  <span className="percentage-value">
                    {(() => {
                      const totalOrders = Object.values(statusCounts).reduce((sum, c) => sum + c, 0)
                      const delivered = statusCounts['تم التسليم'] || 0
                      const percentage = totalOrders > 0 ? ((delivered / totalOrders) * 100).toFixed(1) : 0
                      return `${percentage}%`
                    })()}
                  </span>
                </div>
              )}
              {Object.keys(statusCounts).length === 0 && (
                <p className="no-data">لا توجد بيانات</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Stats Bar */}
      <div className="stats-bar">
        <div className="stat-item clickable" onClick={() => setShowStatsPopup(true)}>
          <div className="stat-icon">
            <Package size={20} />
          </div>
          <div className="stat-info">
            <span className="stat-label">Total Orders</span>
            <span className="stat-value">{stats.totalOrders.toLocaleString()}</span>
          </div>
        </div>
        <div className="stat-item">
          <div className="stat-icon">
            <DollarSign size={20} />
          </div>
          <div className="stat-info">
            <span className="stat-label">Total Value</span>
            <span className="stat-value">{stats.totalPrice.toLocaleString()} EGP</span>
          </div>
        </div>
        <div className="stat-item clickable orders-day-card" onClick={() => navigate('/orders-by-day')}>
          <div className="stat-icon">
            <Calendar size={20} />
          </div>
          <div className="stat-info">
            <span className="stat-label">Orders by Day</span>
            <span className="stat-value">View Daily</span>
          </div>
        </div>
        <div className="stat-item clickable analytics-card" onClick={() => navigate('/analytics')}>
          <div className="stat-icon">
            <BarChart3 size={20} />
          </div>
          <div className="stat-info">
            <span className="stat-label">Analytics</span>
            <span className="stat-value">View Dashboard</span>
          </div>
        </div>
      </div>

      {/* Controls */}
      <div className="controls-bar">
        <SearchAutocomplete
          onSearch={handleSearch}
          onInputChange={handleAutocompleteInputChange}
          placeholder="Search code, client, recipient, city..."
          debounceMs={200}
          initialValue={searchTerm}
        />

        <button
          className={`filter-toggle ${showFilters ? 'active' : ''}`}
          onClick={() => setShowFilters(!showFilters)}
        >
          <Filter size={16} />
          <span>Filters</span>
          {hasActiveFilters && <span className="filter-badge" />}
        </button>

        <button
          className="mobile-search-btn"
          onClick={() => handleSearch(searchDraftRef.current)}
        >
          <Search size={16} />
          <span>Search</span>
        </button>

        {isAdmin && (
          <button
            className={`edit-mode-btn ${isEditMode ? 'active' : ''}`}
            onClick={() => {
              setIsEditMode(!isEditMode)
              if (isEditMode) {
                clearSelection()
              }
            }}
            title={isEditMode ? 'Exit edit mode' : 'Enter edit mode'}
          >
            <Pencil size={16} />
            <span className="edit-mode-label">{isEditMode ? 'Editing' : 'Edit'}</span>
          </button>
        )}

        <button
          className="export-data-btn"
          onClick={() => setShowExportModal(true)}
          disabled={isExporting}
          title="تصدير إلى إكسيل"
        >
          {isExporting ? <Loader2 size={16} className="spin" /> : <Download size={16} />}
          <span>Excel</span>
        </button>
      </div>

      {/* Filter Panel */}
      {showFilters && (
        <div className="filter-panel">
          <div className="filter-group">
            <label>نوع السعر (Price Type)</label>
            <select
              value={priceTypeFilter}
              onChange={(e) => setPriceTypeFilter(e.target.value)}
            >
              <option value="">All</option>
              {priceTypes.map(type => (
                <option key={type} value={type}>{type}</option>
              ))}
            </select>
          </div>

          <div className="filter-group">
            <label>قيمة الطرد (Amount Range)</label>
            <div className="range-inputs">
              <input
                type="number"
                placeholder="Min"
                value={amountMin}
                onChange={(e) => setAmountMin(e.target.value)}
              />
              <span>-</span>
              <input
                type="number"
                placeholder="Max"
                value={amountMax}
                onChange={(e) => setAmountMax(e.target.value)}
              />
            </div>
          </div>

          {/* Date Filter */}
          <div className="filter-group date-filter-group">
            <label>
              <Calendar size={14} />
              التاريخ (Date Filter)
            </label>
            <div className="date-inputs">
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value)
                  setCurrentPage(0)
                }}
                title="From date"
              />
              <span>to</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value)
                  setCurrentPage(0)
                }}
                title="To date"
                min={dateFrom}
              />
            </div>
          </div>

          {hasActiveFilters && (
            <button className="clear-filters-btn" onClick={clearFilters}>
              <X size={14} />
              Clear Filters
            </button>
          )}
        </div>
      )}

      {/* Error State */}
      {error && (
        <div className="error-message">
          <AlertCircle size={16} />
          <span>{error}</span>
          <button onClick={() => fetchShipments(currentPage, searchTerm, dateFrom, dateTo)}>Retry</button>
        </div>
      )}

      {/* Table */}
      <div className="table-card">
        {loading ? (
          <TableSkeleton rows={8} />
        ) : (
          <>
            {filteredShipments.length === 0 ? (
              <div className="empty-state">
                <Package size={48} />
                <p>{hasActiveFilters ? 'No orders match your filters' : 'No orders found'}</p>
              </div>
            ) : (
              <div className="table-wrapper">
                <table className="orders-table">
                  <thead>
                    <tr>
                      {isAdmin && isEditMode && (
                        <th className="checkbox-cell">
                          <input
                            type="checkbox"
                            className="row-checkbox"
                            checked={filteredShipments.length > 0 && filteredShipments.every(s => selectedIds.has(s['الكود']))}
                            onChange={toggleSelectAll}
                          />
                        </th>
                      )}
                      <th>الكود</th>
                      <th className="date-cell">التاريخ</th>
                      <th className="client-cell">العميل</th>
                      <th>الوصف</th>
                      <th>الحالة</th>
                      <th>المستلم</th>
                      <th>المدينة</th>
                      <th>قيمة الطرد</th>
                      <th className="price-type-cell">نوع السعر</th>
                      <th className="weight-cell">الوزن</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredShipments.map((shipment, idx) => (
                      <tr
                        key={shipment.id ?? shipment['الكود'] ?? `shipment-${currentPage}-${idx}`}
                        className={selectedIds.has(shipment['الكود']) ? 'row-selected' : ''}
                      >
                        {isAdmin && isEditMode && (
                          <td className="checkbox-cell">
                            <input
                              type="checkbox"
                              className="row-checkbox"
                              checked={selectedIds.has(shipment['الكود'])}
                              onChange={() => toggleSelect(shipment['الكود'])}
                            />
                          </td>
                        )}
                        <td><span className="code">{shipment['الكود']}</span></td>
                        <td className="date-cell">{shipment['التاريخ']}</td>
                        <td className="client-cell">{shipment['العميل']}</td>
                        <td>{shipment['الوصف']}</td>
                        <td className="status-cell">
                          <div className="status-dropdown-container">
                            {updatingStatus === shipment['الكود'] ? (
                              <Loader2 size={16} className="spin" />
                            ) : (
                              <>
                                <button
                                  className={`status-dropdown-trigger badge badge-${getStatusColor(shipment['الحالة'])}`}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setOpenDropdown(openDropdown === shipment['الكود'] ? null : shipment['الكود'])
                                  }}
                                >
                                  {shipment['الحالة']}
                                  <ChevronDown size={14} />
                                </button>
                                {openDropdown === shipment['الكود'] && (
                                  <div className="status-dropdown-menu">
                                    {availableStatuses
                                      .filter(status => status !== shipment['الحالة'])
                                      .map(status => (
                                        <button
                                          key={status}
                                          className={`status-dropdown-item badge-${getStatusColor(status)}`}
                                          onClick={() => updateStatus(
                                            shipment['الكود'],
                                            status,
                                            shipment['الحالة'],
                                            shipment['قيمة الطرد']
                                          )}
                                        >
                                          {status}
                                        </button>
                                      ))}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                        <td>{shipment['المستلم']}</td>
                        <td>{shipment['مدينة المستلم']}</td>
                        <td className="amount-cell">{shipment['قيمة الطرد']}</td>
                        <td className="price-type-cell">{shipment['نوع السعر']}</td>
                        <td className="weight-cell">{shipment['الوزن']}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Pagination */}
            {totalPages > 0 && (
              <div className="table-footer">
                <div className="pagination">
                  <button
                    className="pagination-btn"
                    onClick={() => setCurrentPage(0)}
                    disabled={currentPage === 0}
                  >
                    <ChevronFirst size={18} strokeWidth={2} color="#ffffff" />
                  </button>
                  <button
                    className="pagination-btn"
                    onClick={() => setCurrentPage(p => Math.max(0, p - 1))}
                    disabled={currentPage === 0}
                  >
                    <ChevronLeft size={18} strokeWidth={2} color="#ffffff" />
                  </button>
                  <span className="page-info">
                    Page {currentPage + 1} of {totalPages}
                  </span>
                  <button
                    className="pagination-btn"
                    onClick={() => setCurrentPage(p => Math.min(totalPages - 1, p + 1))}
                    disabled={currentPage >= totalPages - 1}
                  >
                    <ChevronRight size={18} strokeWidth={2} color="#ffffff" />
                  </button>
                  <button
                    className="pagination-btn"
                    onClick={() => setCurrentPage(totalPages - 1)}
                    disabled={currentPage >= totalPages - 1}
                  >
                    <ChevronLast size={18} strokeWidth={2} color="#ffffff" />
                  </button>
                </div>
                <span className="results-info">
                  {totalCount === 0 ? 0 : currentPage * PAGE_SIZE + 1}-{Math.min((currentPage + 1) * PAGE_SIZE, totalCount)} of {totalCount}
                  {hasActiveFilters && ` (${filteredShipments.length} shown after filters)`}
                </span>
              </div>
            )}
          </>
        )}
      </div>

      {/* Floating Selection Action Bar (admin only) */}
      {isAdmin && selectedIds.size > 0 && (
        <div className="selection-action-bar">
          <button className="close-selection-btn" onClick={clearSelection}>
            <X size={18} />
          </button>
          <span className="selection-count">{selectedIds.size}</span>
          <span className="selection-text">items selected</span>
          {selectedIds.size === 1 && (
            <button className="edit-selected-btn" onClick={handleEditClick}>
              <Edit3 size={16} />
              Edit
            </button>
          )}
          <button className="delete-selected-btn" onClick={handleDeleteClick}>
            <Trash2 size={16} />
            Delete
          </button>
        </div>
      )}

      {/* Delete Confirmation Modal (admin only) */}
      {isAdmin && showDeleteModal && (
        <div className="delete-modal-overlay" onClick={cancelDelete}>
          <div className="delete-modal" onClick={(e) => e.stopPropagation()}>
            <div className="delete-modal-header danger">
              <Trash2 size={24} className="danger-icon" />
              <h3>تأكيد الحذف</h3>
            </div>
            <div className="delete-modal-content">
              <p>هل أنت متأكد من حذف <strong>{selectedIds.size}</strong> طلبات؟</p>
              <p className="warning-text">هذا الإجراء لا يمكن التراجع عنه.</p>
            </div>
            <div className="delete-modal-actions">
              <button className="cancel-btn" onClick={cancelDelete} disabled={isDeleting}>إلغاء</button>
              <button className="danger-btn" onClick={handleConfirmDelete} disabled={isDeleting}>
                {isDeleting ? <Loader2 size={16} className="spin" /> : <Trash2 size={16} />}
                حذف
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Modal (admin only) */}
      {isAdmin && showEditModal && (
        <div className="delete-modal-overlay" onClick={cancelEdit}>
          <div className="delete-modal edit-modal" onClick={(e) => e.stopPropagation()}>
            <div className="delete-modal-header edit">
              <Edit3 size={24} className="edit-icon" />
              <h3>تعديل الطلب</h3>
            </div>
            <div className="delete-modal-content">
              <p className="edit-code">الكود: <strong>{editData.code}</strong></p>
              <div className="edit-form">
                <label>
                  قيمة الطرد (Amount)
                  <input
                    type="number"
                    value={editData.amount}
                    onChange={(e) => setEditData(prev => ({ ...prev, amount: e.target.value }))}
                    placeholder="0.00"
                  />
                </label>
                <label>
                  الوصف (Description)
                  <textarea
                    value={editData.description}
                    onChange={(e) => setEditData(prev => ({ ...prev, description: e.target.value }))}
                    placeholder="Enter description..."
                    rows={3}
                  />
                </label>
              </div>
            </div>
            <div className="delete-modal-actions">
              <button className="cancel-btn" onClick={cancelEdit} disabled={isEditing}>إلغاء</button>
              <button className="primary-btn" onClick={handleConfirmEdit} disabled={isEditing}>
                {isEditing ? <Loader2 size={16} className="spin" /> : <Check size={16} />}
                حفظ
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Export Modal */}
      <ExportModal
        isOpen={showExportModal}
        onClose={() => setShowExportModal(false)}
        onExport={handleExport}
        columns={EXPORT_COLUMNS}
      />
    </div>
  )
}

export default AllOrdersPage
