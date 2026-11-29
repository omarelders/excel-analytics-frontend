import { useState, useRef, useEffect, useMemo } from 'react'
import { Play, Pause, Loader2 } from 'lucide-react'
import './WaveformPlayer.css'

/**
 * Generates pseudo-random waveform bars based on note ID
 */
const generateWaveformBars = (count = 35, seed = 12345) => {
  const bars = []
  let x = seed
  for (let i = 0; i < count; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff
    const height = 25 + (x % 55)
    bars.push(height)
  }
  return bars
}

/**
 * Resolves a base64 audio payload into a data URI by inspecting decoded magic bytes.
 */
const resolveAudioDataUri = (rawAudio) => {
  if (!rawAudio) return ''
  if (rawAudio.startsWith('data:')) return rawAudio

  try {
    const sample = rawAudio.slice(0, 24)
    const padded = sample.padEnd(Math.ceil(sample.length / 4) * 4, '=')
    const decoded = atob(padded)
    const bytes = new Uint8Array(decoded.length)
    for (let i = 0; i < decoded.length; i++) {
      bytes[i] = decoded.charCodeAt(i)
    }

    // ISO BMFF / MP4 / M4A ("ftyp" at offset 4)
    if (
      bytes.length >= 8 &&
      bytes[4] === 0x66 &&
      bytes[5] === 0x74 &&
      bytes[6] === 0x79 &&
      bytes[7] === 0x70
    ) {
      return 'data:audio/mp4;base64,' + rawAudio
    }

    // Ogg ("OggS")
    if (
      bytes.length >= 4 &&
      bytes[0] === 0x4f &&
      bytes[1] === 0x67 &&
      bytes[2] === 0x67 &&
      bytes[3] === 0x53
    ) {
      return 'data:audio/ogg;base64,' + rawAudio
    }

    // FLAC ("fLaC")
    if (
      bytes.length >= 4 &&
      bytes[0] === 0x66 &&
      bytes[1] === 0x4c &&
      bytes[2] === 0x61 &&
      bytes[3] === 0x43
    ) {
      return 'data:audio/flac;base64,' + rawAudio
    }

    // MP3 ("ID3" tag or MPEG frame sync 0xFF 0xFB / 0xFF 0xF3 / 0xFF 0xF2)
    if (
      (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
      (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
    ) {
      return 'data:audio/mpeg;base64,' + rawAudio
    }

    // EBML / WebM (\x1A\x45\xDF\xA3)
    if (
      bytes.length >= 4 &&
      bytes[0] === 0x1a &&
      bytes[1] === 0x45 &&
      bytes[2] === 0xdf &&
      bytes[3] === 0xa3
    ) {
      return 'data:audio/webm;base64,' + rawAudio
    }
  } catch {
    // Fall back to audio/webm if header probe fails
  }

  return 'data:audio/webm;base64,' + rawAudio
}

function WaveformPlayer({ audioData, duration, noteId, hasAudio = false, onLoadAudio }) {
  const audioRef = useRef(null)
  const waveformRef = useRef(null)
  const animationRef = useRef(null)
  const isMountedRef = useRef(true)
  const wantPlayRef = useRef(false)
  const pendingAutoPlayRef = useRef(false)

  const [lazyAudioData, setLazyAudioData] = useState(null)
  const [isLoadingAudio, setIsLoadingAudio] = useState(false)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [totalDuration, setTotalDuration] = useState(duration || 0)
  const [isReady, setIsReady] = useState(false)
  const waveformBars = useMemo(() => generateWaveformBars(35, noteId || 12345), [noteId])

  const effectiveAudioData = audioData || lazyAudioData

  // Track mount status across async callbacks
  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      wantPlayRef.current = false
      pendingAutoPlayRef.current = false
    }
  }, [])

  // Reset lazy-loaded audio if this player is reused for a different note
  useEffect(() => {
    setLazyAudioData(null)
    setIsLoadingAudio(false)
    pendingAutoPlayRef.current = false
  }, [noteId])

  // Create and manage audio element whenever audioData or duration changes
  useEffect(() => {
    let active = true
    wantPlayRef.current = false
    setIsPlaying(false)
    setCurrentTime(0)
    setIsReady(false)
    setTotalDuration(duration || 0)

    if (!effectiveAudioData) {
      audioRef.current = null
      return
    }

    const audio = new Audio()
    audioRef.current = audio
    let didAutoPlay = false

    const handleLoadedData = () => {
      if (!active || !isMountedRef.current) return
      if (audio.duration && !Number.isNaN(audio.duration) && audio.duration !== Infinity) {
        setTotalDuration(audio.duration)
      } else if (duration) {
        setTotalDuration(duration)
      }
      setIsReady(true)

      if (pendingAutoPlayRef.current && !didAutoPlay) {
        didAutoPlay = true
        pendingAutoPlayRef.current = false
        wantPlayRef.current = true
        audio.play().then(() => {
          if (active && isMountedRef.current && wantPlayRef.current) {
            setIsPlaying(true)
          } else {
            audio.pause()
          }
        }).catch((err) => {
          console.error('Auto-play failed:', err)
          if (active && isMountedRef.current) {
            wantPlayRef.current = false
            setIsPlaying(false)
          }
        })
      }
    }

    const handleTimeUpdate = () => {
      if (!active || !isMountedRef.current) return
      setCurrentTime(audio.currentTime)
      setTotalDuration((prev) => {
        if (prev === 0 && audio.currentTime > 0) {
          return Math.max(audio.currentTime, duration || 1)
        }
        return prev
      })
    }

    const handleEnded = () => {
      if (!active || !isMountedRef.current) return
      wantPlayRef.current = false
      setIsPlaying(false)
      setCurrentTime(0)
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current)
      }
    }

    const handleError = (e) => {
      console.error('Audio error:', e)
      if (active && isMountedRef.current) {
        wantPlayRef.current = false
        pendingAutoPlayRef.current = false
        setIsPlaying(false)
      }
    }

    audio.addEventListener('loadeddata', handleLoadedData)
    audio.addEventListener('canplaythrough', handleLoadedData)
    audio.addEventListener('timeupdate', handleTimeUpdate)
    audio.addEventListener('ended', handleEnded)
    audio.addEventListener('error', handleError)

    audio.src = resolveAudioDataUri(effectiveAudioData)
    audio.load()

    return () => {
      active = false
      wantPlayRef.current = false
      audio.removeEventListener('loadeddata', handleLoadedData)
      audio.removeEventListener('canplaythrough', handleLoadedData)
      audio.removeEventListener('timeupdate', handleTimeUpdate)
      audio.removeEventListener('ended', handleEnded)
      audio.removeEventListener('error', handleError)
      audio.pause()
      audio.src = ''
      if (audioRef.current === audio) {
        audioRef.current = null
      }
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current)
      }
    }
  }, [effectiveAudioData, duration])

  // Use requestAnimationFrame for smooth progress updates
  useEffect(() => {
    const updateProgress = () => {
      if (audioRef.current && isPlaying) {
        setCurrentTime(audioRef.current.currentTime)
        animationRef.current = requestAnimationFrame(updateProgress)
      }
    }

    if (isPlaying) {
      animationRef.current = requestAnimationFrame(updateProgress)
    }

    return () => {
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current)
      }
    }
  }, [isPlaying])

  const togglePlay = async (e) => {
    e.stopPropagation()
    e.preventDefault()

    // Lazy-load audio on demand if not yet fetched
    if (!effectiveAudioData) {
      if (!hasAudio || !onLoadAudio || isLoadingAudio) return
      setIsLoadingAudio(true)
      pendingAutoPlayRef.current = true
      try {
        const fetched = await onLoadAudio(noteId)
        if (!isMountedRef.current) return
        if (fetched) {
          setLazyAudioData(fetched)
        } else {
          pendingAutoPlayRef.current = false
        }
      } catch (err) {
        console.error('Failed to load audio:', err)
        pendingAutoPlayRef.current = false
      } finally {
        if (isMountedRef.current) {
          setIsLoadingAudio(false)
        }
      }
      return
    }

    const audio = audioRef.current
    if (!audio || !isReady) return

    if (isPlaying) {
      wantPlayRef.current = false
      audio.pause()
      setIsPlaying(false)
    } else {
      wantPlayRef.current = true
      audio.play().then(() => {
        if (isMountedRef.current && wantPlayRef.current && audioRef.current === audio) {
          setIsPlaying(true)
        } else {
          audio.pause()
        }
      }).catch((err) => {
        console.error('Play failed:', err)
        if (isMountedRef.current && audioRef.current === audio) {
          wantPlayRef.current = false
          setIsPlaying(false)
        }
      })
    }
  }

  // Handle click on waveform to seek
  const handleWaveformClick = (e) => {
    e.stopPropagation()
    e.preventDefault()

    if (!audioRef.current || !waveformRef.current || !isReady || totalDuration <= 0) return

    const rect = waveformRef.current.getBoundingClientRect()
    if (!rect.width || !Number.isFinite(rect.width)) return

    const clickX = e.clientX - rect.left
    const percentage = Math.max(0, Math.min(1, clickX / rect.width))
    const newTime = percentage * totalDuration
    if (!Number.isFinite(newTime)) return

    audioRef.current.currentTime = newTime
    setCurrentTime(newTime)
  }

  const formatTime = (seconds) => {
    if (!seconds || Number.isNaN(seconds)) return '0:00'
    const mins = Math.floor(seconds / 60)
    const secs = Math.floor(seconds % 60)
    return `${mins}:${secs.toString().padStart(2, '0')}`
  }

  // Calculate progress percentage
  const progress = totalDuration > 0 ? (currentTime / totalDuration) * 100 : 0
  const canPlayOrLoad = effectiveAudioData ? isReady : Boolean(hasAudio && onLoadAudio)

  return (
    <div
      className={`waveform-player ${isPlaying ? 'playing' : ''}`}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Play/Pause Button */}
      <button
        type="button"
        className="waveform-play-btn"
        onClick={togglePlay}
        disabled={isLoadingAudio || !canPlayOrLoad}
        aria-label={isLoadingAudio ? 'Loading audio' : (isPlaying ? 'Pause' : 'Play')}
      >
        {isLoadingAudio ? (
          <Loader2 size={16} className="spin" />
        ) : isPlaying ? (
          <Pause size={16} />
        ) : (
          <Play size={16} />
        )}
      </button>

      {/* Waveform Bar - Click to seek */}
      <div
        className="waveform-track"
        ref={waveformRef}
        onClick={handleWaveformClick}
      >
        <div className="waveform-bars">
          {waveformBars.map((height, index) => {
            const barPosition = ((index + 0.5) / waveformBars.length) * 100
            const isPlayed = barPosition <= progress
            return (
              <div
                key={index}
                className={`waveform-bar ${isPlayed ? 'played' : ''}`}
                style={{ height: `${height}%` }}
              />
            )
          })}
        </div>

        {/* Playhead indicator */}
        <div
          className="waveform-playhead"
          style={{ left: `${Math.min(100, progress)}%` }}
        />
      </div>

      {/* Time Display */}
      <div className="waveform-time">
        {formatTime(currentTime)} / {formatTime(totalDuration)}
      </div>
    </div>
  )
}

export default WaveformPlayer
