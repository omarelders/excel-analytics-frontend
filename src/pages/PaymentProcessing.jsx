import { useState, useEffect, useRef, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import api from '../api'
import {
  UploadCloud,
  CheckCircle,
  AlertCircle,
  Info,
  Loader2,
  FileSpreadsheet,
  Trash2,
  Settings,
  LogOut,
  User
} from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { confirmLogout } from '../utils/logoutConfirmation'
import FilesGridSkeleton from '../components/FilesGridSkeleton'
import { formatApiError, isAbortError, parseUtcDate } from '../utils/pageHelpers'
import './PaymentProcessing.css'

const MAX_FILE_SIZE_MB = 10
const INFO_ALERT_STYLE = {
  background: 'hsl(221.2 83.2% 53.3% / 0.12)',
  border: '1px solid hsl(221.2 83.2% 53.3% / 0.3)',
  color: 'hsl(221.2 83.2% 53.3%)'
}

function PaymentProcessingPage() {
  const navigate = useNavigate()
  const { user, logout } = useAuth()
  const fileInputRef = useRef(null)
  const filesAbortRef = useRef(null)
  const filesSeqRef = useRef(0)

  const [file, setFile] = useState(null)
  const [status, setStatus] = useState(null)
  const [loading, setLoading] = useState(false)
  const [isDragging, setIsDragging] = useState(false)

  // Files grid state
  const [paymentFiles, setPaymentFiles] = useState([])
  const [loadingFiles, setLoadingFiles] = useState(false)
  const [filesError, setFilesError] = useState(null)
  const [deletingIds, setDeletingIds] = useState(() => new Set())

  // The logout button's own pending state: reading the offline queue and
  // confirming the loss both await IndexedDB and the logout request.
  const [loggingOut, setLoggingOut] = useState(false)

  const clearSelectedFile = () => {
    setFile(null)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  // Fetch all payment files
  const fetchPaymentFiles = useCallback(async () => {
    filesAbortRef.current?.abort()
    const controller = new AbortController()
    filesAbortRef.current = controller
    const seq = ++filesSeqRef.current

    setLoadingFiles(true)
    setFilesError(null)
    try {
      const response = await api.get('/payments/files', { signal: controller.signal })
      if (seq !== filesSeqRef.current) return
      setPaymentFiles(response.data.files || [])
    } catch (error) {
      if (isAbortError(error) || seq !== filesSeqRef.current) return
      console.error('Failed to fetch payment files:', error)
      setFilesError(formatApiError(error, 'Failed to load payment files'))
    } finally {
      if (seq === filesSeqRef.current) {
        setLoadingFiles(false)
      }
    }
  }, [])

  useEffect(() => {
    fetchPaymentFiles()
    return () => {
      filesAbortRef.current?.abort()
    }
  }, [fetchPaymentFiles])

  // Navigate to file data page
  const handleFileClick = (fileId) => {
    navigate(`/payment-data/${fileId}`)
  }

  // Delete file handler
  const handleDeleteFile = async (e, fileId, filename) => {
    e.stopPropagation() // Prevent card click
    if (!user?.is_admin || deletingIds.has(fileId)) return

    if (!window.confirm(`Are you sure you want to delete "${filename}"?\n\nThis will permanently remove the file and all its records.`)) {
      return
    }

    setDeletingIds(prev => {
      const next = new Set(prev)
      next.add(fileId)
      return next
    })

    try {
      await api.delete(`/payments/files/${fileId}`)
      setStatus({ type: 'success', message: `Deleted ${filename}` })
      fetchPaymentFiles()
    } catch (error) {
      if (error?.isQueued) {
        setStatus({
          type: 'info',
          message: formatApiError(error, `Delete for "${filename}" queued for sync when online.`)
        })
      } else {
        setStatus({
          type: 'error',
          message: formatApiError(error, 'Failed to delete file')
        })
      }
    } finally {
      setDeletingIds(prev => {
        const next = new Set(prev)
        next.delete(fileId)
        return next
      })
    }
  }

  const handleDragOver = (e) => {
    e.preventDefault()
    setIsDragging(true)
  }

  const handleDragLeave = (e) => {
    e.preventDefault()
    setIsDragging(false)
  }

  const handleDrop = (e) => {
    e.preventDefault()
    setIsDragging(false)

    const droppedFile = e.dataTransfer.files[0]
    if (droppedFile) {
      handleFileSelection(droppedFile)
    }
  }

  const handleFileSelection = (selectedFile) => {
    const fileSizeMB = selectedFile.size / (1024 * 1024)
    if (fileSizeMB > MAX_FILE_SIZE_MB) {
      setStatus({
        type: 'error',
        message: `File too large (${fileSizeMB.toFixed(1)}MB). Maximum size is ${MAX_FILE_SIZE_MB}MB.`
      })
      return
    }

    if (!selectedFile.name.toLowerCase().endsWith('.xlsx')) {
      setStatus({
        type: 'error',
        message: 'Invalid file type. Only .xlsx files are allowed.'
      })
      return
    }

    setFile(selectedFile)
    setStatus(null)
  }

  const handleFileChange = (e) => {
    if (e.target.files && e.target.files[0]) {
      handleFileSelection(e.target.files[0])
    }
  }

  const handleUpload = async () => {
    if (!file || !user?.is_admin) return

    setLoading(true)
    setStatus(null)

    const formData = new FormData()
    formData.append('file', file)

    try {
      const response = await api.post('/payments/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      })

      setStatus({
        type: 'success',
        message: `${response.data.rows_inserted} rows uploaded successfully!`
      })
      clearSelectedFile()

      // Refresh the files grid
      fetchPaymentFiles()
    } catch (error) {
      if (error?.isQueued) {
        clearSelectedFile()
        setStatus({
          type: 'info',
          message: formatApiError(error, 'Upload queued offline and will sync automatically when online.')
        })
      } else {
        setStatus({
          type: 'error',
          message: formatApiError(error, 'Upload failed. Please try again.')
        })
      }
    } finally {
      setLoading(false)
    }
  }

  const formatDate = (dateStr) => {
    const date = parseUtcDate(dateStr)
    if (!date) return '-'
    return date.toLocaleDateString('ar-EG', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    })
  }

  const handleLogout = async () => {
    setLoggingOut(true)
    try {
      // confirmLogout() reads the pending offline queue and asks before
      // anything is destroyed, because a logout wipes it: those mutations never
      // reached the server and cannot be replayed after the session ends.
      await confirmLogout({ logout })
    } catch (error) {
      // logout() and confirmLogout() reject without touching the session -
      // the server did not end it, the user declined, or the queue could not be
      // read - so the status line is the whole story: still signed in.
      setStatus({ type: 'error', message: formatApiError(error, 'Logout failed') })
    } finally {
      setLoggingOut(false)
    }
  }

  const renderStatusAlert = () => {
    if (!status) return null
    return (
      <div
        className={`alert ${status.type}`}
        style={status.type === 'info' ? INFO_ALERT_STYLE : undefined}
      >
        {status.type === 'success' ? (
          <CheckCircle size={16} />
        ) : status.type === 'info' ? (
          <Info size={16} />
        ) : (
          <AlertCircle size={16} />
        )}
        <span>{status.message}</span>
      </div>
    )
  }

  return (
    <div className="payment-page">
      <h1 className="page-title">💳 Payment Processing</h1>

      {/* Upload Section (admin only) */}
      {user?.is_admin ? (
        <div className="upload-card">
          <div
            className={`upload-zone ${isDragging ? 'dragging' : ''} ${file ? 'has-file' : ''}`}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            <UploadCloud className="upload-icon" size={40} />
            <h3>Upload Payment Excel File</h3>
            <p className="upload-hint">Drag & drop or click to browse</p>

            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx"
              onChange={handleFileChange}
              id="payment-file-upload"
              style={{ display: 'none' }}
            />

            <label htmlFor="payment-file-upload" className="btn btn-outline">
              {file ? `${file.name}` : 'Browse Files'}
            </label>
            <p className="upload-limit">Maximum size: {MAX_FILE_SIZE_MB}MB • .xlsx only</p>
          </div>

          {file && (
            <button className="btn btn-primary btn-large" onClick={handleUpload} disabled={loading}>
              {loading ? <><Loader2 className="spin" size={16}/> Uploading...</> : 'Upload to Database'}
            </button>
          )}

          {renderStatusAlert()}
        </div>
      ) : (
        renderStatusAlert()
      )}

      {/* Files Grid */}
      <div className="content-section">
        <div className="files-section">
          <h2>📁 Uploaded Files</h2>

          {loadingFiles ? (
            <FilesGridSkeleton count={4} />
          ) : filesError ? (
            <div className="empty-state">
              <AlertCircle size={48} className="empty-icon" />
              <p>{filesError}</p>
              <button
                className="btn btn-outline"
                onClick={fetchPaymentFiles}
                style={{ marginTop: '0.75rem' }}
              >
                Retry
              </button>
            </div>
          ) : paymentFiles.length === 0 ? (
            <div className="empty-state">
              <FileSpreadsheet size={48} className="empty-icon" />
              <p>No payment files uploaded yet.</p>
              {user?.is_admin && (
                <p className="hint">Upload an Excel file to get started.</p>
              )}
            </div>
          ) : (
            <div className="files-grid">
              {paymentFiles.map((pf) => {
                const isDeleting = deletingIds.has(pf.id)
                return (
                  <div
                    key={pf.id}
                    className="file-card"
                    onClick={() => handleFileClick(pf.id)}
                  >
                    <div className="file-icon">
                      <FileSpreadsheet size={40} />
                    </div>
                    <div className="file-info">
                      <h4 className="file-name" title={pf.filename}>
                        {pf.filename}
                      </h4>
                      <p className="file-meta">
                        {pf.record_count} records
                      </p>
                      <p className="file-date">
                        {formatDate(pf.upload_date)}
                      </p>
                    </div>
                    {user?.is_admin && (
                      <button
                        className="delete-btn"
                        onClick={(e) => handleDeleteFile(e, pf.id, pf.filename)}
                        disabled={isDeleting}
                        title="Delete file"
                      >
                        {isDeleting ? <Loader2 size={16} className="spin" /> : <Trash2 size={16} />}
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* Settings & User Section */}
      <div className="settings-link-section" style={{
        marginTop: '3rem',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: '1rem',
        paddingTop: '2rem',
        borderTop: '1px solid var(--border)'
      }}>
        <button
          className="btn btn-outline"
          onClick={() => navigate('/settings')}
          style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: '240px', justifyContent: 'center' }}
        >
          <Settings size={18} />
          <span>Go to Settings / Recycle Bin</span>
        </button>

        {user && (
          <div className="user-actions" style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
            <div className="user-badge" style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              color: 'var(--text-secondary)',
              fontSize: '0.9rem',
              padding: '0.5rem 1rem',
              background: 'var(--card-bg-secondary)',
              borderRadius: '8px'
            }}>
              <User size={16} />
              <span>{user.username}</span>
            </div>

            <button
              className="btn btn-ghost"
              onClick={handleLogout}
              disabled={loggingOut}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                color: 'hsl(0, 84%, 60%)'
              }}
            >
              {loggingOut ? <Loader2 className="spin" size={18} /> : <LogOut size={18} />}
              <span>{loggingOut ? 'Signing out...' : 'Logout'}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

export default PaymentProcessingPage
