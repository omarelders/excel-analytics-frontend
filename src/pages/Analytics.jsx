import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import api from '../api'
import {
  ArrowLeft, MapPin, BarChart3,
  Package, DollarSign, Percent, Loader2, AlertCircle
} from 'lucide-react'
import { formatApiError, isAbortError, parseUtcDate } from '../utils/pageHelpers'
import './Analytics.css'

const formatShortDate = (dateStr) => {
  const parsed = parseUtcDate(dateStr)
  if (!parsed) return dateStr || ''
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC'
  })
}

function AnalyticsPage() {
  const navigate = useNavigate()
  const abortRef = useRef(null)
  const fetchSeqRef = useRef(0)

  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [hoveredStatus, setHoveredStatus] = useState(null)
  const [hoveredTrend, setHoveredTrend] = useState(null)

  const fetchAnalytics = useCallback(async () => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const seq = ++fetchSeqRef.current

    setLoading(true)
    setError(null)
    try {
      const response = await api.get('/api/analytics', { signal: controller.signal })
      if (seq !== fetchSeqRef.current) return

      const responseData = response.data || {}
      setData({
        status_distribution: responseData.status_distribution || [],
        top_cities: responseData.top_cities || [],
        daily_trends: responseData.daily_trends || [],
        summary: responseData.summary || {
          total_shipments: 0,
          total_value: 0,
          delivery_rate: 0,
          delivered_count: 0,
          top_client: null,
          top_client_count: 0
        }
      })
    } catch (err) {
      if (isAbortError(err) || seq !== fetchSeqRef.current) return
      console.error('Failed to fetch analytics:', err)
      setError(formatApiError(err, 'Failed to load analytics'))
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    fetchAnalytics()
    return () => {
      abortRef.current?.abort()
    }
  }, [fetchAnalytics])

  // Sort status_distribution descending once for both donut chart and legend
  const sortedStatusDistribution = useMemo(() => {
    if (!data?.status_distribution?.length) return []
    return [...data.status_distribution].sort((a, b) => (b.count || 0) - (a.count || 0))
  }, [data])

  const totalStatusCount = useMemo(
    () => sortedStatusDistribution.reduce((sum, s) => sum + (s.count || 0), 0),
    [sortedStatusDistribution]
  )

  // Calculate max for scaling charts
  const maxCityCount = useMemo(() => {
    if (!data?.top_cities || data.top_cities.length === 0) return 1
    return Math.max(...data.top_cities.map(c => c.count), 1)
  }, [data])

  const maxDailyCount = useMemo(() => {
    if (!data?.daily_trends || data.daily_trends.length === 0) return 1
    return Math.max(...data.daily_trends.map(d => d.count), 1)
  }, [data])

  // Helper to generate smooth SVG path from data points
  const getSmoothPath = (points, height, width) => {
    if (!points || points.length === 0) return ''
    if (points.length === 1) {
      const y = height - (points[0].count / maxDailyCount) * height
      return `M 0 ${y} L ${width} ${y}`
    }

    const getCoords = (index) => {
      const point = points[index]
      const x = (index / (points.length - 1)) * width
      const y = height - (point.count / maxDailyCount) * height
      return [x, y]
    }

    const [startX, startY] = getCoords(0)
    let d = `M ${startX} ${startY}`

    for (let i = 0; i < points.length - 1; i++) {
      const [x0, y0] = getCoords(i)
      const [x1, y1] = getCoords(i + 1)

      const cp1x = x0 + (x1 - x0) * 0.2
      const cp1y = y0
      const cp2x = x1 - (x1 - x0) * 0.2
      const cp2y = y1

      d += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${x1} ${y1}`
    }

    return d
  }

  // Status colors mapping
  const getStatusChartColor = (status) => {
    const colorMap = {
      'تم التسليم': '#22c55e',
      'تسليم جزئي': '#84cc16',
      'مرتجع': '#ef4444',
      'قيد التوصيل': '#3b82f6',
      'تم الاستلام بالمخزن': '#8b5cf6',
      'طلب شحن': '#f59e0b',
      'طلب الشحن': '#f59e0b',
      'مؤجل': '#6b7280'
    }
    return colorMap[status] || '#6b7280'
  }

  if (loading) {
    return (
      <div className="analytics-page">
        <div className="analytics-loading">
          <Loader2 size={48} className="spin" />
          <p>Loading analytics...</p>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="analytics-page">
        <div className="analytics-error">
          <AlertCircle size={48} />
          <p>{error}</p>
          <button onClick={fetchAnalytics}>Retry</button>
        </div>
      </div>
    )
  }

  const dailyTrends = data?.daily_trends || []

  return (
    <div className="analytics-page">
      {/* Header */}
      <div className="analytics-header">
        <button className="back-btn" onClick={() => navigate('/all-orders')}>
          <ArrowLeft size={20} />
          <span>Back to Orders</span>
        </button>
        <h1>
          <BarChart3 size={28} />
          Dashboard Analytics
        </h1>
      </div>

      {/* Summary Cards */}
      <div className="summary-cards">
        <div className="summary-card">
          <div className="summary-icon">
            <Package size={24} />
          </div>
          <div className="summary-info">
            <span className="summary-label">Total Shipments</span>
            <span className="summary-value">{(data?.summary?.total_shipments || 0).toLocaleString()}</span>
          </div>
        </div>

        <div className="summary-card">
          <div className="summary-icon accent">
            <DollarSign size={24} />
          </div>
          <div className="summary-info">
            <span className="summary-label">Total Value</span>
            <span className="summary-value">{(data?.summary?.total_value || 0).toLocaleString()} EGP</span>
          </div>
        </div>

        <div className="summary-card">
          <div className="summary-icon success">
            <Percent size={24} />
          </div>
          <div className="summary-info">
            <span className="summary-label">Delivery Rate</span>
            <span className="summary-value">{data?.summary?.delivery_rate || 0}%</span>
          </div>
        </div>
      </div>

      {/* Charts Grid */}
      <div className="charts-grid">
        {/* Status Distribution */}
        <div className="chart-card">
          <div className="chart-header">
            <h3>Status Distribution</h3>
            <span className="chart-subtitle">Shipments by status</span>
          </div>
          <div className="chart-content">
            {sortedStatusDistribution.length > 0 ? (
              <>
                <div className="pie-chart-container donut-chart-container">
                  <svg viewBox="0 0 200 200" className="pie-chart donut-chart">
                    {(() => {
                      if (totalStatusCount === 0) return null
                      let currentAngle = 0

                      return sortedStatusDistribution.map((item) => {
                        const percentage = (item.count / totalStatusCount) * 100
                        const angle = (percentage / 100) * 360
                        const safeAngle = Math.min(angle, 359.99)

                        const startAngle = currentAngle
                        const endAngle = currentAngle + safeAngle
                        currentAngle += angle

                        const innerRadius = 55
                        const outerRadius = 90
                        const hoverRadius = 95

                        const isHovered = hoveredStatus?.status === item.status
                        const radius = isHovered ? hoverRadius : outerRadius

                        const startRad = (startAngle - 90) * (Math.PI / 180)
                        const endRad = (endAngle - 90) * (Math.PI / 180)

                        const x1 = 100 + radius * Math.cos(startRad)
                        const y1 = 100 + radius * Math.sin(startRad)
                        const x2 = 100 + radius * Math.cos(endRad)
                        const y2 = 100 + radius * Math.sin(endRad)

                        const x3 = 100 + innerRadius * Math.cos(endRad)
                        const y3 = 100 + innerRadius * Math.sin(endRad)
                        const x4 = 100 + innerRadius * Math.cos(startRad)
                        const y4 = 100 + innerRadius * Math.sin(startRad)

                        const largeArc = angle > 180 ? 1 : 0

                        const pathData = [
                          `M ${x1} ${y1}`,
                          `A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2}`,
                          `L ${x3} ${y3}`,
                          `A ${innerRadius} ${innerRadius} 0 ${largeArc} 0 ${x4} ${y4}`,
                          'Z'
                        ].join(' ')

                        return (
                          <g
                            key={item.status}
                            onMouseEnter={() => setHoveredStatus({ ...item, percentage })}
                            onMouseLeave={() => setHoveredStatus(null)}
                            style={{ cursor: 'pointer' }}
                          >
                            <path
                              d={pathData}
                              fill={getStatusChartColor(item.status)}
                              className="donut-segment"
                              style={{
                                transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
                                filter: isHovered ? 'drop-shadow(0 4px 6px rgba(0,0,0,0.2))' : 'none',
                                opacity: hoveredStatus && !isHovered ? 0.6 : 1
                              }}
                            />
                          </g>
                        )
                      })
                    })()}

                    {/* Center Text */}
                    <foreignObject x="40" y="40" width="120" height="120" style={{ pointerEvents: 'none' }}>
                      <div className="donut-center-text">
                        {hoveredStatus ? (
                          <>
                            <span className="center-value">{Math.round(hoveredStatus.percentage)}%</span>
                            <span className="center-label">{hoveredStatus.status}</span>
                          </>
                        ) : (
                          <>
                            <span className="center-value">{totalStatusCount}</span>
                            <span className="center-label">Total</span>
                          </>
                        )}
                      </div>
                    </foreignObject>
                  </svg>
                </div>
                <div className="chart-legend">
                  {sortedStatusDistribution.slice(0, 5).map((item) => (
                    <div
                      key={item.status}
                      className="legend-item"
                      onMouseEnter={() => {
                        const percentage = totalStatusCount > 0 ? (item.count / totalStatusCount) * 100 : 0
                        setHoveredStatus({ ...item, percentage })
                      }}
                      onMouseLeave={() => setHoveredStatus(null)}
                      style={{
                        opacity: hoveredStatus && hoveredStatus.status !== item.status ? 0.5 : 1,
                        cursor: 'pointer'
                      }}
                    >
                      <span
                        className="legend-dot"
                        style={{ background: getStatusChartColor(item.status) }}
                      />
                      <span className="legend-label">{item.status}</span>
                      <span className="legend-value">{item.count}</span>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="no-data">No status data available</div>
            )}
          </div>
        </div>

        {/* Top Cities */}
        <div className="chart-card">
          <div className="chart-header">
            <h3>Top Shipping Cities</h3>
            <span className="chart-subtitle">Most frequent destinations</span>
          </div>
          <div className="chart-content">
            {data?.top_cities?.length > 0 ? (
              <div className="bar-chart">
                {data.top_cities.slice(0, 8).map((city, idx) => (
                  <div key={city.city || idx} className="bar-item">
                    <div className="bar-label">
                      <MapPin size={14} />
                      <span>{city.city}</span>
                    </div>
                    <div className="bar-track">
                      <div
                        className="bar-fill"
                        style={{
                          width: `${(city.count / maxCityCount) * 100}%`,
                          background: `hsl(${220 - idx * 15}, 70%, 55%)`
                        }}
                      />
                    </div>
                    <span className="bar-value">{city.count}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="no-data">No city data available</div>
            )}
          </div>
        </div>

        {/* Daily Trends - Area Chart */}
        <div className="chart-card wide">
          <div className="chart-header">
            <h3>Daily Shipment Trends</h3>
            <span className="chart-subtitle">
              {dailyTrends.length > 0
                ? `${formatShortDate(dailyTrends[0].date)} - ${formatShortDate(dailyTrends[dailyTrends.length - 1].date)}`
                : 'Last 30 days'}
            </span>
          </div>
          <div className="chart-content">
            <div className="trend-chart-container">
              {dailyTrends.length > 0 ? (
                <div
                  className="area-chart-wrapper"
                  onMouseMove={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect()
                    const totalPoints = dailyTrends.length
                    if (!rect.width || totalPoints === 0) return
                    const x = e.clientX - rect.left
                    const index = totalPoints === 1
                      ? 0
                      : Math.min(totalPoints - 1, Math.max(0, Math.round((x / rect.width) * (totalPoints - 1))))
                    const point = dailyTrends[index]
                    if (!point) return
                    setHoveredTrend({ ...point, index })
                  }}
                  onMouseLeave={() => setHoveredTrend(null)}
                >
                  <svg
                    viewBox="0 0 800 200"
                    className="area-chart"
                    preserveAspectRatio="none"
                  >
                    <defs>
                      <linearGradient id="chartGradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity="0.4" />
                        <stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity="0" />
                      </linearGradient>
                    </defs>

                    {/* Grid lines (horizontal) */}
                    {[0, 1, 2, 3, 4].map(i => (
                      <line
                        key={i}
                        x1="0"
                        y1={i * 50}
                        x2="800"
                        y2={i * 50}
                        stroke="hsl(var(--border))"
                        strokeWidth="1"
                        strokeDasharray="4 4"
                        opacity="0.5"
                      />
                    ))}

                    {/* Area path */}
                    <path
                      d={`${getSmoothPath(dailyTrends, 200, 800)} L 800 200 L 0 200 Z`}
                      fill="url(#chartGradient)"
                    />

                    {/* Line path */}
                    <path
                      d={getSmoothPath(dailyTrends, 200, 800)}
                      fill="none"
                      stroke="hsl(var(--primary))"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />

                    {/* Active Point */}
                    {hoveredTrend && (
                      <circle
                        cx={(dailyTrends.length > 1 ? hoveredTrend.index / (dailyTrends.length - 1) : 0.5) * 800}
                        cy={200 - (hoveredTrend.count / maxDailyCount) * 200}
                        r="6"
                        fill="hsl(var(--background))"
                        stroke="hsl(var(--primary))"
                        strokeWidth="3"
                        className="chart-point active"
                      />
                    )}
                  </svg>

                  {/* Tooltip */}
                  {hoveredTrend && (
                    <div
                      className="chart-tooltip"
                      style={{
                        left: `${(dailyTrends.length > 1 ? hoveredTrend.index / (dailyTrends.length - 1) : 0.5) * 100}%`,
                        top: `${Math.max(10, 200 - (hoveredTrend.count / maxDailyCount) * 200 - 60)}px`
                      }}
                    >
                      <div className="tooltip-date">
                        {formatShortDate(hoveredTrend.date)}
                      </div>
                      <div className="tooltip-value">
                        <div className="tooltip-dot"></div>
                        <span>Shipments:</span>
                        <span className="count">{hoveredTrend.count}</span>
                      </div>
                    </div>
                  )}

                  {/* X-Axis Labels */}
                  <div className="chart-x-axis">
                    {dailyTrends.map((day, idx) => (
                      idx % Math.max(1, Math.ceil(dailyTrends.length / 8)) === 0 && (
                        <div
                          key={day.date || idx}
                          className="x-label"
                          style={{ left: `${(dailyTrends.length > 1 ? idx / (dailyTrends.length - 1) : 0.5) * 100}%` }}
                        >
                          {formatShortDate(day.date)}
                        </div>
                      )
                    ))}
                  </div>
                </div>
              ) : (
                <div className="no-data">No trend data available for the last 30 days</div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default AnalyticsPage
