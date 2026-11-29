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
  Trash2
} from 'lucide-react'
import FilesGridSkeleton from '../components/FilesGridSkeleton'
import { useAuth } from '../context/AuthContext'
import { formatApiError, isAbortError, parseUtcDate } from '../utils/pageHelpers'
import './Home.css'

const MAX_FILE_SIZE_MB = 10
const INFO_ALERT_STYLE = {
  background: 'hsl(221.2 83.2% 53.3% / 0.1)',
  borderColor: 'hsl(221.2 83.2% 53.3% / 0.3)',
  color: 'hsl(221.2 83.2% 53.3%)'
}

function HomePage() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const fileInputRef = useRef(null)
  const filesAbortRef = useRef(null)
  const filesSeqRef = useRef(0)

  const [file, setFile] = useState(null)
  const [status, setStatus] = useState(null)
  const [loading, setLoading] = useState(false)
  const [isDragging, setIsDragging] = useState(false)

  // Files grid state
  const [uploadedFiles, setUploadedFiles] = useState([])
  const [loadingFiles, setLoadingFiles] = useState(false)
  const [filesError, setFilesError] = useState(null)
  const [deletingIds, setDeletingIds] = useState(() => new Set())

  const clearSelectedFile = () => {
    setFile(null)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  // Fetch all uploaded shipment files
  const fetchUploadedFiles = useCallback(async () => {
    filesAbortRef.current?.abort()
    const controller = new AbortController()
    filesAbortRef.current = controller
    const seq = ++filesSeqRef.current

    setLoadingFiles(true)
    setFilesError(null)
    try {
      const response = await api.get('/upload/files', { signal: controller.signal })
      if (seq !== filesSeqRef.current) return
      setUploadedFiles(response.data.files || [])
    } catch (error) {
      if (isAbortError(error) || seq !== filesSeqRef.current) return
      console.error('Failed to fetch uploaded files:', error)
      setFilesError(formatApiError(error, 'Failed to load shipment files'))
    } finally {
      if (seq === filesSeqRef.current) {
        setLoadingFiles(false)
      }
    }
  }, [])

  useEffect(() => {
    fetchUploadedFiles()
    return () => {
      filesAbortRef.current?.abort()
    }
  }, [fetchUploadedFiles])

  // Navigate to file data page
  const handleFileClick = (fileId) => {
    navigate(`/shipment-data/${fileId}`)
  }

  // Delete file handler
  const handleDeleteFile = async (e, fileId, filename) => {
    e.stopPropagation() // Prevent card click
    if (!user?.is_admin || deletingIds.has(fileId)) return

    if (!window.confirm(`Are you sure you want to delete "${filename}"?\n\nThis will permanently remove the file and all its associated shipments.`)) {
      return
    }

    setDeletingIds(prev => {
      const next = new Set(prev)
      next.add(fileId)
      return next
    })

    try {
      await api.delete(`/upload/files/${fileId}`)
      setStatus({ type: 'success', message: `Deleted ${filename}` })
      fetchUploadedFiles()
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
      const response = await api.post('/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      })

      if (response.data.status === 'error') {
        setStatus({
          type: 'error',
          message: formatApiError(response.data, 'Upload failed. Please try again.')
        })
        return
      }

      const msg = response.data.duplicates_skipped > 0
        ? `${response.data.rows_inserted} rows inserted, ${response.data.duplicates_skipped} duplicates skipped`
        : `${response.data.rows_inserted} rows inserted successfully`

      setStatus({ type: 'success', message: msg })
      clearSelectedFile()

      // Refresh the files grid
      fetchUploadedFiles()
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
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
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
    <div className="home-page">
      {user?.is_admin ? (
        <div className="upload-card">
          <div
            className={`upload-zone ${isDragging ? 'dragging' : ''} ${file ? 'has-file' : ''}`}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            <UploadCloud className="upload-icon" size={40} />
            <h3>Upload Shipment Excel File</h3>
            <p className="upload-hint">Drag & drop or click to browse</p>

            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx"
              onChange={handleFileChange}
              id="shipment-file-upload"
              style={{ display: 'none' }}
            />

            <label htmlFor="shipment-file-upload" className="btn btn-outline">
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

      <div className="data-card">
        <div className="data-header">
          <h2>Shipment Files</h2>
        </div>

        {loadingFiles ? (
          <FilesGridSkeleton count={4} />
        ) : filesError ? (
          <div className="empty-state">
            <AlertCircle size={48} className="empty-icon" />
            <p>{filesError}</p>
            <button
              className="btn btn-outline"
              onClick={fetchUploadedFiles}
              style={{ marginTop: '0.75rem' }}
            >
              Retry
            </button>
          </div>
        ) : uploadedFiles.length === 0 ? (
          <div className="empty-state">
            <FileSpreadsheet size={48} className="empty-icon" />
            <p>No shipment files uploaded yet.</p>
            {user?.is_admin && (
              <p className="hint">Upload an Excel file to see it here.</p>
            )}
          </div>
        ) : (
          <div className="files-grid">
            {uploadedFiles.map((pf) => {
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
                      {pf.record_count} shipments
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
  )
}

export default HomePage
