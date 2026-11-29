import { useState, useEffect, useCallback, useRef } from 'react'
import { Plus, Star, Calendar, Edit3, Trash2, X, Mic, Square, Volume2, Loader2 } from 'lucide-react'
import { useAudioRecorder } from '../hooks/useAudioRecorder'
import WaveformPlayer from '../components/WaveformPlayer'
import api from '../api'
import { formatApiError, isAbortError, parseUtcDate } from '../utils/pageHelpers'
import './Ideas.css'

const NOTES_PAGE_SIZE = 100

// Color options for notes
const noteColors = [
  { id: 'yellow', bg: 'hsl(45 93% 75%)', text: 'hsl(45 60% 25%)' },
  { id: 'orange', bg: 'hsl(25 95% 70%)', text: 'hsl(25 60% 25%)' },
  { id: 'pink', bg: 'hsl(350 90% 80%)', text: 'hsl(350 60% 30%)' },
  { id: 'purple', bg: 'hsl(280 70% 80%)', text: 'hsl(280 50% 30%)' },
  { id: 'blue', bg: 'hsl(200 80% 75%)', text: 'hsl(200 60% 25%)' },
  { id: 'green', bg: 'hsl(150 60% 75%)', text: 'hsl(150 50% 25%)' },
  { id: 'cyan', bg: 'hsl(180 70% 70%)', text: 'hsl(180 60% 20%)' }
]

// Strip large audio blobs and transient UI animation fields before localStorage write
const sanitizeNotesForStorage = (list) =>
  list.map((note) => {
    const { audio_data: _audio, animOrigin: _origin, ...rest } = note
    return {
      ...rest,
      has_audio: Boolean(rest.has_audio || _audio)
    }
  })

function Ideas() {
  const fetchAbortRef = useRef(null)
  const fetchSeqRef = useRef(0)
  const animTimerRef = useRef(null)
  // In-memory audio cache (never persisted to localStorage)
  const audioCacheRef = useRef(new Map())

  // Notes data from API
  const [notes, setNotes] = useState([])
  const [totalNotes, setTotalNotes] = useState(0)
  const [isLoading, setIsLoading] = useState(true)
  const [isLoadingMore, setIsLoadingMore] = useState(false)
  const [isSaving, setIsSaving] = useState(false)

  // Modal state
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [editingNote, setEditingNote] = useState(null)

  // Form state
  const [formData, setFormData] = useState({
    title: '',
    content: '',
    color: 'yellow',
    noteType: 'text' // 'text' or 'voice'
  })

  // Filter state
  const [showFavoritesOnly, setShowFavoritesOnly] = useState(false)

  // Animation state for quick note creation
  const [animatingNote, setAnimatingNote] = useState(null)

  // Audio recorder hook (voice notes played via WaveformPlayer)
  const recorder = useAudioRecorder(120) // 2 minute max

  // Cleanup timers and pending requests on unmount
  useEffect(() => {
    return () => {
      fetchAbortRef.current?.abort()
      if (animTimerRef.current) {
        clearTimeout(animTimerRef.current)
      }
    }
  }, [])

  // Fetch notes from API
  const fetchNotes = useCallback(async () => {
    fetchAbortRef.current?.abort()
    const controller = new AbortController()
    fetchAbortRef.current = controller
    const seq = ++fetchSeqRef.current

    setIsLoading(true)
    try {
      const response = await api.get('/api/notes', {
        params: {
          favorites_only: showFavoritesOnly,
          limit: NOTES_PAGE_SIZE,
          offset: 0
        },
        signal: controller.signal
      })
      if (seq !== fetchSeqRef.current) return

      const rows = response.data?.data || []
      const reportedTotal = Number(response.data?.total)
      setNotes(rows)
      setTotalNotes(Number.isFinite(reportedTotal) && reportedTotal >= rows.length ? reportedTotal : rows.length)
    } catch (error) {
      if (isAbortError(error) || seq !== fetchSeqRef.current) return
      console.error('Failed to fetch notes:', error)
      // Fallback to localStorage if API fails
      try {
        const saved = localStorage.getItem('ideasNotesData')
        if (saved) {
          const parsed = JSON.parse(saved)
          if (Array.isArray(parsed)) {
            const visible = showFavoritesOnly ? parsed.filter((n) => n.is_favorite) : parsed
            setNotes(visible)
            setTotalNotes(visible.length)
          }
        }
      } catch (parseErr) {
        console.error('Failed to parse cached notes:', parseErr)
      }
    } finally {
      if (seq === fetchSeqRef.current) {
        setIsLoading(false)
      }
    }
  }, [showFavoritesOnly])

  // Load subsequent pages when total > notes.length
  const loadMoreNotes = async () => {
    if (isLoadingMore || notes.length >= totalNotes) return
    const seq = fetchSeqRef.current
    setIsLoadingMore(true)
    try {
      const response = await api.get('/api/notes', {
        params: {
          favorites_only: showFavoritesOnly,
          limit: NOTES_PAGE_SIZE,
          offset: notes.length
        }
      })
      if (seq !== fetchSeqRef.current) return

      const moreRows = response.data?.data || []
      const reportedTotal = Number(response.data?.total)
      setNotes((prev) => {
        const seen = new Set(prev.map((n) => n.id))
        const deduped = moreRows.filter((n) => !seen.has(n.id))
        return [...prev, ...deduped]
      })
      if (Number.isFinite(reportedTotal)) {
        setTotalNotes(reportedTotal)
      }
    } catch (error) {
      if (isAbortError(error) || seq !== fetchSeqRef.current) return
      console.error('Failed to load more notes:', error)
      alert(formatApiError(error, 'Failed to load more notes.'))
    } finally {
      if (seq === fetchSeqRef.current) {
        setIsLoadingMore(false)
      }
    }
  }

  // Lazy-load voice note audio on demand and cache in memory only
  const loadNoteAudio = useCallback(async (noteId) => {
    if (audioCacheRef.current.has(noteId)) {
      return audioCacheRef.current.get(noteId)
    }
    const response = await api.get(`/api/notes/${noteId}`)
    const audioData = response.data?.audio_data || null
    if (audioData) {
      audioCacheRef.current.set(noteId, audioData)
    }
    return audioData
  }, [])

  // Fetch on mount and when filter changes
  useEffect(() => {
    fetchNotes()
  }, [fetchNotes])

  // Persist sanitized notes metadata to localStorage only when viewing all notes
  useEffect(() => {
    if (!isLoading && !showFavoritesOnly) {
      try {
        localStorage.setItem('ideasNotesData', JSON.stringify(sanitizeNotesForStorage(notes)))
      } catch (storageErr) {
        console.warn('Unable to cache notes in localStorage:', storageErr)
      }
    }
  }, [notes, isLoading, showFavoritesOnly])

  const openAddModal = () => {
    setEditingNote(null)
    setFormData({ title: '', content: '', color: 'yellow', noteType: 'text' })
    recorder.clearRecording()
    setIsModalOpen(true)
  }

  const openEditModal = (note, e) => {
    e.stopPropagation()
    setEditingNote(note)
    setFormData({
      title: note.title,
      content: note.content || '',
      color: note.color,
      noteType: note.note_type || 'text'
    })
    recorder.clearRecording()
    setIsModalOpen(true)
  }

  const closeModal = () => {
    setIsModalOpen(false)
    setEditingNote(null)
    recorder.clearRecording()
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!formData.title.trim() || recorder.isRecording) return

    // For voice notes, must have recording
    if (formData.noteType === 'voice' && !recorder.hasRecording && !editingNote) {
      return
    }

    setIsSaving(true)

    try {
      const noteData = {
        title: formData.title.trim(),
        content: formData.content,
        color: formData.color,
        note_type: formData.noteType
      }

      let recordedBase64 = null
      if (formData.noteType === 'voice' && recorder.hasRecording) {
        recordedBase64 = await recorder.getBase64()
        noteData.audio_data = recordedBase64
        noteData.audio_duration = recorder.duration
      }

      if (editingNote) {
        const response = await api.put(`/api/notes/${editingNote.id}`, noteData)
        const updated = response.data
        if (recordedBase64 && updated?.id) {
          audioCacheRef.current.set(updated.id, recordedBase64)
        }
        setNotes(prev => prev.map(note =>
          note.id === editingNote.id
            ? { ...updated, has_audio: Boolean(updated.has_audio || updated.audio_data || recordedBase64) }
            : note
        ))
      } else {
        const response = await api.post('/api/notes', noteData)
        const created = response.data
        if (recordedBase64 && created?.id) {
          audioCacheRef.current.set(created.id, recordedBase64)
        }
        const normalized = {
          ...created,
          has_audio: Boolean(created.has_audio || created.audio_data || recordedBase64)
        }
        if (showFavoritesOnly) {
          setShowFavoritesOnly(false)
        } else {
          setNotes(prev => [normalized, ...prev])
          setTotalNotes(prev => prev + 1)
        }
      }

      closeModal()
    } catch (error) {
      if (error?.isQueued) {
        closeModal()
        alert(formatApiError(error, 'Note saved offline and will sync automatically when you are back online.'))
      } else {
        console.error('Failed to save note:', error)
        alert(formatApiError(error, 'Failed to save note. Please try again.'))
      }
    } finally {
      setIsSaving(false)
    }
  }

  const deleteNote = async (noteId, e) => {
    e.stopPropagation()
    if (!window.confirm('Are you sure you want to delete this note?')) return

    try {
      await api.delete(`/api/notes/${noteId}`)
      audioCacheRef.current.delete(noteId)
      setNotes(prev => prev.filter(note => note.id !== noteId))
      setTotalNotes(prev => Math.max(0, prev - 1))
    } catch (error) {
      if (error?.isQueued) {
        audioCacheRef.current.delete(noteId)
        setNotes(prev => prev.filter(note => note.id !== noteId))
        setTotalNotes(prev => Math.max(0, prev - 1))
        alert(formatApiError(error, 'Delete queued offline and will sync when you are back online.'))
      } else {
        console.error('Failed to delete note:', error)
        alert(formatApiError(error, 'Failed to delete note. Please try again.'))
      }
    }
  }

  const toggleFavorite = async (noteId, e) => {
    e.stopPropagation()
    try {
      const response = await api.patch(`/api/notes/${noteId}/favorite`)
      const nextFavorite = Boolean(response.data?.is_favorite)
      if (showFavoritesOnly && !nextFavorite) {
        setNotes(prev => prev.filter(note => note.id !== noteId))
        setTotalNotes(prev => Math.max(0, prev - 1))
      } else {
        setNotes(prev => prev.map(note =>
          note.id === noteId
            ? { ...note, is_favorite: nextFavorite }
            : note
        ))
      }
    } catch (error) {
      if (error?.isQueued) {
        alert(formatApiError(error, 'Favorite change queued offline and will sync when online.'))
      } else {
        console.error('Failed to toggle favorite:', error)
        alert(formatApiError(error, 'Failed to update favorite. Please try again.'))
      }
    }
  }

  const exportToCalendar = async (note, e) => {
    e.stopPropagation()

    const today = new Date()
    const dateKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`

    try {
      await api.post('/api/content', {
        date: dateKey,
        title: note.title,
        type: 'video',
        platforms: ['TikTok'],
        status: 'To Shoot',
        visualIdea: note.content || ''
      })

      alert(`"${note.title}" exported to today's calendar!`)
    } catch (error) {
      if (error?.isQueued) {
        alert(formatApiError(error, `"${note.title}" queued for calendar export when back online.`))
      } else {
        console.error('Failed to export note to calendar:', error)
        alert(formatApiError(error, 'Failed to export note to calendar. Please try again.'))
      }
    }
  }

  // Quick create note from color click
  const createQuickNote = async (colorId, e) => {
    const rect = e.target.getBoundingClientRect()

    try {
      const response = await api.post('/api/notes', {
        title: 'Untitled Note',
        content: '',
        color: colorId,
        note_type: 'text'
      })

      const newNote = {
        ...response.data,
        animOrigin: {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2
        }
      }

      if (showFavoritesOnly) {
        // Switch back to All Notes so the newly created note is immediately visible
        setShowFavoritesOnly(false)
      } else {
        setNotes(prev => [newNote, ...prev])
        setTotalNotes(prev => prev + 1)
      }

      setAnimatingNote(newNote)
      if (animTimerRef.current) clearTimeout(animTimerRef.current)
      animTimerRef.current = setTimeout(() => {
        setAnimatingNote(null)
        animTimerRef.current = null
      }, 600)
    } catch (error) {
      if (error?.isQueued) {
        alert(formatApiError(error, 'Quick note queued offline and will sync when online.'))
      } else {
        console.error('Failed to create note:', error)
        alert(formatApiError(error, 'Failed to create note. Please try again.'))
      }
    }
  }

  const formatDate = (dateString) => {
    const parsed = parseUtcDate(dateString)
    if (!parsed) return ''
    return parsed.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    })
  }

  const getColorStyle = (colorId) => {
    const color = noteColors.find(c => c.id === colorId) || noteColors[0]
    return {
      backgroundColor: color.bg,
      color: color.text
    }
  }

  const filteredNotes = notes

  return (
    <div className="ideas-page">
      {/* Header */}
      <div className="ideas-header">
        <div className="header-left">
          <button className="add-note-btn" onClick={openAddModal}>
            <Plus size={20} />
          </button>
          <h1>Notes</h1>
        </div>
        <div className="header-right">
          <button
            className={`filter-favorites-btn ${showFavoritesOnly ? 'active' : ''}`}
            onClick={() => setShowFavoritesOnly(!showFavoritesOnly)}
          >
            <Star size={16} fill={showFavoritesOnly ? 'currentColor' : 'none'} />
            {showFavoritesOnly ? 'All Notes' : 'Favorites'}
          </button>
        </div>
      </div>

      {/* Color Legend */}
      <div className="color-legend">
        {noteColors.map(color => (
          <button
            key={color.id}
            className="color-dot"
            style={{ backgroundColor: color.bg }}
            title={`Create ${color.id} note`}
            onClick={(e) => createQuickNote(color.id, e)}
          />
        ))}
      </div>

      {/* Notes Grid */}
      <div className="notes-grid">
        {isLoading ? (
          <div className="empty-state">
            <p>Loading notes...</p>
          </div>
        ) : filteredNotes.length === 0 ? (
          <div className="empty-state">
            <p>{showFavoritesOnly ? 'No favorite notes yet.' : 'No notes yet. Click + to create one!'}</p>
          </div>
        ) : (
          filteredNotes.map(note => {
            const isAnimating = animatingNote?.id === note.id
            const cachedAudio = note.audio_data || audioCacheRef.current.get(note.id) || null
            const noteHasAudio = Boolean(note.has_audio || cachedAudio)
            return (
              <div
                key={note.id}
                className={`note-card ${isAnimating ? 'quick-create' : ''} ${note.note_type === 'voice' ? 'voice-note' : ''}`}
                style={{
                  ...getColorStyle(note.color),
                  ...(isAnimating && animatingNote?.animOrigin ? {
                    '--origin-x': `${animatingNote.animOrigin.x}px`,
                    '--origin-y': `${animatingNote.animOrigin.y}px`
                  } : {})
                }}
              >
                <div className="note-header">
                  {note.note_type === 'voice' && (
                    <span className="voice-indicator">
                      <Volume2 size={14} />
                    </span>
                  )}
                  <button
                    className={`favorite-btn ${note.is_favorite ? 'active' : ''}`}
                    onClick={(e) => toggleFavorite(note.id, e)}
                    title={note.is_favorite ? 'Remove from favorites' : 'Add to favorites'}
                  >
                    <Star size={16} fill={note.is_favorite ? 'currentColor' : 'none'} />
                  </button>
                </div>

                <h3 className="note-title">{note.title}</h3>

                {note.note_type === 'voice' && noteHasAudio ? (
                  <WaveformPlayer
                    audioData={cachedAudio}
                    hasAudio={noteHasAudio}
                    onLoadAudio={loadNoteAudio}
                    duration={note.audio_duration}
                    noteId={note.id}
                  />
                ) : note.content && (
                  <p className="note-content">{note.content}</p>
                )}

                <div className="note-footer">
                  <span className="note-date">{formatDate(note.created_at)}</span>
                  <div className="note-actions">
                    <button
                      className="action-btn"
                      onClick={(e) => exportToCalendar(note, e)}
                      title="Export to today's calendar"
                    >
                      <Calendar size={14} />
                    </button>
                    <button
                      className="action-btn"
                      onClick={(e) => openEditModal(note, e)}
                      title="Edit note"
                    >
                      <Edit3 size={14} />
                    </button>
                    <button
                      className="action-btn delete"
                      onClick={(e) => deleteNote(note.id, e)}
                      title="Delete note"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              </div>
            )
          })
        )}
      </div>

      {/* Load More Pagination */}
      {!isLoading && notes.length < totalNotes && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: '1.5rem' }}>
          <button
            type="button"
            className="filter-favorites-btn"
            onClick={loadMoreNotes}
            disabled={isLoadingMore}
          >
            {isLoadingMore ? (
              <>
                <Loader2 size={16} className="spin" />
                Loading...
              </>
            ) : (
              `Load More (${notes.length} of ${totalNotes})`
            )}
          </button>
        </div>
      )}

      {/* Modal */}
      {isModalOpen && (
        <div className="modal-overlay" onClick={closeModal}>
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2>{editingNote ? 'Edit Note' : 'New Note'}</h2>
              <button className="close-btn" onClick={closeModal}>
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSubmit}>
              <div className="modal-body">
                {/* Note Type Toggle */}
                {!editingNote && (
                  <div className="form-group">
                    <label>Type</label>
                    <div className="note-type-toggle">
                      <button
                        type="button"
                        className={`type-btn ${formData.noteType === 'text' ? 'active' : ''}`}
                        onClick={() => {
                          setFormData(prev => ({ ...prev, noteType: 'text' }))
                          recorder.clearRecording()
                        }}
                      >
                        <Edit3 size={16} />
                        Text
                      </button>
                      <button
                        type="button"
                        className={`type-btn ${formData.noteType === 'voice' ? 'active' : ''}`}
                        onClick={() => setFormData(prev => ({ ...prev, noteType: 'voice' }))}
                      >
                        <Mic size={16} />
                        Voice
                      </button>
                    </div>
                  </div>
                )}

                <div className="form-group">
                  <label>Title</label>
                  <input
                    type="text"
                    value={formData.title}
                    onChange={(e) => setFormData(prev => ({ ...prev, title: e.target.value }))}
                    placeholder="Note title..."
                    autoFocus
                  />
                </div>

                {formData.noteType === 'text' ? (
                  <div className="form-group">
                    <label>Content</label>
                    <textarea
                      value={formData.content}
                      onChange={(e) => setFormData(prev => ({ ...prev, content: e.target.value }))}
                      placeholder="Write your ideas here..."
                      rows={5}
                    />
                  </div>
                ) : (
                  <div className="form-group">
                    <label>Voice Recording</label>
                    <div className="voice-recorder">
                      {recorder.error && (
                        <div className="recorder-error">
                          {recorder.error}
                        </div>
                      )}

                      {!recorder.hasRecording ? (
                        <div className="recorder-controls">
                          {recorder.isRecording ? (
                            <>
                              <div className={`recording-indicator ${recorder.isPaused ? 'paused' : ''}`}>
                                <span className="recording-dot"></span>
                                <span className="recording-time">{recorder.formattedDuration}</span>
                              </div>
                              <button
                                type="button"
                                className="recorder-btn stop"
                                onClick={recorder.stopRecording}
                              >
                                <Square size={20} />
                                Stop
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="recorder-btn start"
                              onClick={recorder.startRecording}
                            >
                              <Mic size={20} />
                              Start Recording
                            </button>
                          )}
                          <span className="max-duration">Max 2 minutes</span>
                        </div>
                      ) : (
                        <div className="recorder-preview">
                          <audio
                            src={recorder.audioUrl}
                            controls
                            className="audio-preview"
                          />
                          <div className="preview-info">
                            <span className="preview-duration">
                              Duration: {recorder.formattedDuration}
                            </span>
                            <button
                              type="button"
                              className="re-record-btn"
                              onClick={recorder.clearRecording}
                            >
                              Re-record
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <div className="form-group">
                  <label>Color</label>
                  <div className="color-picker">
                    {noteColors.map(color => (
                      <button
                        key={color.id}
                        type="button"
                        className={`color-option ${formData.color === color.id ? 'selected' : ''}`}
                        style={{ backgroundColor: color.bg }}
                        onClick={() => setFormData(prev => ({ ...prev, color: color.id }))}
                      />
                    ))}
                  </div>
                </div>
              </div>

              <div className="modal-footer">
                <button type="button" className="btn-cancel" onClick={closeModal}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-submit"
                  disabled={isSaving || recorder.isRecording || (formData.noteType === 'voice' && !recorder.hasRecording && !editingNote)}
                >
                  {isSaving ? 'Saving...' : (editingNote ? 'Save Changes' : 'Create Note')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}

export default Ideas
