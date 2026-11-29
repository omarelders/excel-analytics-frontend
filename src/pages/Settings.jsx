import { useState, useEffect, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import api from '../api'
import { Settings, Trash2, RotateCcw, AlertCircle, Info, Check, Loader2, ChevronFirst, ChevronLeft, ChevronRight, ChevronLast, Database, Bell, Send } from 'lucide-react'
import TableSkeleton from '../components/TableSkeleton'
import NotificationPrompt from '../components/NotificationPrompt'
import { useAuth } from '../context/AuthContext'
import { getStatusColor } from '../constants/statuses'
import { formatApiError, isAbortError, parseUtcDate } from '../utils/pageHelpers'
import './RecycleBin.css' // We can reuse the table styles or import specific ones
import './Settings.css'

const PAGE_SIZE = 50

function SettingsPage() {
  const { user } = useAuth()
  const isAdmin = Boolean(user?.is_admin)
  const fetchAbortRef = useRef(null)
  const fetchSeqRef = useRef(0)
  const toastTimerRef = useRef(null)

  const [activeTab, setActiveTab] = useState('recycle-bin')

  // Recycle Bin State
  const [deletedShipments, setDeletedShipments] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [currentPage, setCurrentPage] = useState(0)
  const [totalCount, setTotalCount] = useState(0)
  const [restoringIds, setRestoringIds] = useState(() => new Set())
  const [statusMessage, setStatusMessage] = useState(null)
  const [testLoading, setTestLoading] = useState(false)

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
      fetchAbortRef.current?.abort()
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current)
      }
    }
  }, [])

  const handleTestNotification = async () => {
    if (!isAdmin) return
    setTestLoading(true)
    try {
      await api.post('/notifications/send', {
        title: 'Test Notification',
        body: 'This is a test notification from Gold Road.',
        url: '/'
      })
      showToast({ type: 'success', text: 'Test notification sent!' }, 3000)
    } catch (err) {
      if (err?.isQueued) {
        showToast({
          type: 'info',
          text: formatApiError(err, 'Notification queued offline and will send when online.')
        }, 4000)
      } else {
        console.error('Failed to send test notification:', err)
        showToast({
          type: 'error',
          text: formatApiError(err, 'Failed to send notification')
        }, 4000)
      }
    } finally {
      setTestLoading(false)
    }
  }

  const fetchDeleted = useCallback(async (page = 0) => {
    fetchAbortRef.current?.abort()
    const controller = new AbortController()
    fetchAbortRef.current = controller
    const seq = ++fetchSeqRef.current

    setLoading(true)
    setError(null)
    try {
      const params = { limit: PAGE_SIZE, offset: page * PAGE_SIZE }
      const response = await api.get('/shipments/deleted', {
        params,
        signal: controller.signal
      })
      if (seq !== fetchSeqRef.current) return

      const rows = response.data?.data || []
      const total = Number(response.data?.total) || 0
      setDeletedShipments(rows)
      setTotalCount(total)

      // Auto-recover if stranded past the last non-empty page
      if (rows.length === 0 && total > 0 && page > 0) {
        const lastValidPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1)
        if (lastValidPage < page) {
          setCurrentPage(lastValidPage)
        }
      }
    } catch (err) {
      if (isAbortError(err) || seq !== fetchSeqRef.current) return
      console.error('Failed to fetch deleted shipments:', err)
      setError(formatApiError(err, 'Failed to load deleted items'))
      setDeletedShipments([])
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    if (activeTab === 'recycle-bin') {
      fetchDeleted(currentPage)
    } else {
      fetchAbortRef.current?.abort()
    }
  }, [currentPage, activeTab, fetchDeleted])

  const handleRestore = async (code) => {
    if (!isAdmin || restoringIds.has(code)) return
    setRestoringIds(prev => {
      const next = new Set(prev)
      next.add(code)
      return next
    })

    try {
      await api.post(`/shipments/${encodeURIComponent(code)}/restore`)

      showToast({ type: 'success', text: `Shipment ${code} restored successfully` }, 3000)

      // Step back a page if we restored the last remaining row on a page > 0
      if (deletedShipments.length <= 1 && currentPage > 0) {
        setCurrentPage(prev => Math.max(0, prev - 1))
      } else {
        fetchDeleted(currentPage)
      }
    } catch (err) {
      if (err?.isQueued) {
        showToast({
          type: 'info',
          text: formatApiError(err, `Restore for ${code} queued offline and will sync when online.`)
        }, 4000)
      } else {
        console.error('Failed to restore shipment:', err)
        showToast({
          type: 'error',
          text: formatApiError(err, 'Failed to restore shipment')
        }, 4000)
      }
    } finally {
      setRestoringIds(prev => {
        const next = new Set(prev)
        next.delete(code)
        return next
      })
    }
  }

  const formatDateCell = (value, isDateOnly = false) => {
    const parsed = parseUtcDate(value)
    if (!parsed) return '-'
    return parsed.toLocaleDateString(undefined, isDateOnly ? { timeZone: 'UTC' } : undefined)
  }

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))

  return (
    <div className="settings-page">
      <div className="settings-header">
        <Settings size={28} />
        <h2>Settings</h2>
      </div>

      <div className="settings-tabs" style={{ marginBottom: '1.5rem', display: 'flex', gap: '1rem', borderBottom: '1px solid var(--border-color)' }}>
        <button
          className={`tab-btn ${activeTab === 'notifications' ? 'active' : ''}`}
          onClick={() => setActiveTab('notifications')}
          style={{
            padding: '0.75rem 1rem',
            background: 'none',
            border: 'none',
            borderBottom: activeTab === 'notifications' ? '2px solid var(--primary)' : '2px solid transparent',
            color: activeTab === 'notifications' ? 'var(--primary)' : 'var(--text-secondary)',
            cursor: 'pointer',
            fontWeight: 500
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Bell size={18} />
            Notifications
          </div>
        </button>
        <button
          className={`tab-btn ${activeTab === 'recycle-bin' ? 'active' : ''}`}
          onClick={() => setActiveTab('recycle-bin')}
          style={{
            padding: '0.75rem 1rem',
            background: 'none',
            border: 'none',
            borderBottom: activeTab === 'recycle-bin' ? '2px solid var(--primary)' : '2px solid transparent',
            color: activeTab === 'recycle-bin' ? 'var(--primary)' : 'var(--text-secondary)',
            cursor: 'pointer',
            fontWeight: 500
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Trash2 size={18} />
            Recycle Bin
          </div>
        </button>
      </div>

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

      {activeTab === 'notifications' && (
        <div className="settings-section">
          <div className="settings-section-title">
            <Bell size={20} />
            <span>Notification Preferences</span>
          </div>

          <NotificationPrompt />

          {isAdmin && (
            <div className="settings-table-card" style={{ marginTop: '1.5rem', padding: '1.5rem' }}>
              <h3>Test Notifications</h3>
              <p style={{ color: 'var(--text-secondary)', marginBottom: '1rem' }}>
                Send a test notification to all subscribed devices to verify that push notifications are working correctly.
              </p>
              <button
                onClick={handleTestNotification}
                disabled={testLoading}
                className="btn-primary"
                style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}
              >
                {testLoading ? <Loader2 size={18} className="spin" /> : <Send size={18} />}
                Send Test Notification
              </button>
            </div>
          )}
        </div>
      )}

      {activeTab === 'recycle-bin' && (
        <div className="settings-section">
          <div className="settings-section-title">
            <Database size={20} />
            <span>Data Management</span>
          </div>

          <div className="settings-table-card">
            <div style={{ padding: '1rem', borderBottom: '1px solid var(--border-color)', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Trash2 size={18} />
              <span style={{ fontWeight: 500 }}>Recycle Bin</span>
              <span className="results-info" style={{ marginLeft: 'auto' }}>
                {totalCount} deleted items
              </span>
            </div>

            {loading ? (
              <div style={{ padding: '1rem' }}><TableSkeleton rows={5} /></div>
            ) : error ? (
              <div className="empty-state" style={{ padding: '3rem' }}>
                <AlertCircle size={40} />
                <p>{error}</p>
                <button className="restore-btn" onClick={() => fetchDeleted(currentPage)}>
                  Retry
                </button>
              </div>
            ) : (
              <>
                {deletedShipments.length === 0 ? (
                  <div className="empty-state" style={{ padding: '3rem' }}>
                    <Trash2 size={40} />
                    <p>{totalCount > 0 ? 'No deleted items on this page' : 'Recycle bin is empty'}</p>
                  </div>
                ) : (
                  <div className="table-wrapper">
                    <table className="orders-table">
                      <thead>
                        <tr>
                          {isAdmin && <th>Actions</th>}
                          <th>Code</th>
                          <th>Date</th>
                          <th>Client</th>
                          <th>Recipient</th>
                          <th>City</th>
                          <th>Amount</th>
                          <th>Deleted At</th>
                          <th>Status</th>
                          <th>Desc</th>
                        </tr>
                      </thead>
                      <tbody>
                        {deletedShipments.map((shipment, idx) => {
                          const code = shipment['الكود']
                          const isRestoring = restoringIds.has(code)
                          return (
                            <tr key={shipment.id ?? code ?? `deleted-${currentPage}-${idx}`}>
                              {isAdmin && (
                                <td style={{ width: '100px' }}>
                                  <button
                                    className="restore-btn"
                                    onClick={() => handleRestore(code)}
                                    disabled={isRestoring}
                                  >
                                    {isRestoring ? (
                                      <Loader2 size={14} className="spin" />
                                    ) : (
                                      <RotateCcw size={14} />
                                    )}
                                    Restore
                                  </button>
                                </td>
                              )}
                              <td><span className="code">{code}</span></td>
                              <td className="date-cell">
                                {formatDateCell(shipment['التاريخ'], true)}
                              </td>
                              <td className="client-cell">{shipment['العميل']}</td>
                              <td>{shipment['المستلم']}</td>
                              <td>{shipment['مدينة المستلم']}</td>
                              <td>{shipment['قيمة الطرد']}</td>
                              <td className="date-cell">
                                {formatDateCell(shipment['تاريخ الحذف'])}
                              </td>
                              <td>
                                <span className={`badge badge-${getStatusColor(shipment['الحالة'])}`}>
                                  {shipment['الحالة']}
                                </span>
                              </td>
                              <td style={{ maxWidth: '200px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {shipment['الوصف']}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Always show pagination whenever deleted items exist so users cannot get stranded */}
                {totalCount > 0 && (
                  <div className="table-footer">
                    <div className="pagination">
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
                      <span className="page-info">
                        Page {currentPage + 1} of {totalPages}
                      </span>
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
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export default SettingsPage
