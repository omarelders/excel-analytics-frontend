import { lazy, Suspense } from 'react'
import { BrowserRouter, Routes, Route } from 'react-router-dom'
import { AuthProvider } from './context/AuthContext'
import ProtectedRoute from './components/ProtectedRoute'
import Navbar from './components/Navbar'
import Loading from './components/Loading'
import LoginPage from './pages/Login'
import OfflineIndicator from './components/OfflineIndicator'
import './App.css'

const HomePage = lazy(() => import('./pages/Home'))
const OrdersByDayPage = lazy(() => import('./pages/OrdersByDay'))
const AllOrdersPage = lazy(() => import('./pages/AllOrders'))
const PaymentProcessingPage = lazy(() => import('./pages/PaymentProcessing'))
const PaymentDataPage = lazy(() => import('./pages/PaymentData'))
const ShipmentDataPage = lazy(() => import('./pages/ShipmentData'))
const AnalyticsPage = lazy(() => import('./pages/Analytics'))
const SettingsPage = lazy(() => import('./pages/Settings'))
const IdeasPage = lazy(() => import('./pages/Ideas'))
const FormulaCalculatorPage = lazy(() => import('./pages/FormulaCalculator'))

function ProtectedShell({ children }) {
  return (
    <ProtectedRoute>
      <>
        <Navbar />
        <main className="main-content">
          <Suspense fallback={<Loading />}>
            {children}
          </Suspense>
        </main>
      </>
    </ProtectedRoute>
  )
}

function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <div className="app">
          <OfflineIndicator />

          <Routes>
            {/* Public route - Login */}
            <Route path="/login" element={<LoginPage />} />

            {/* Protected routes */}
            <Route path="/" element={<ProtectedShell><HomePage /></ProtectedShell>} />
            <Route path="/orders-by-day" element={<ProtectedShell><OrdersByDayPage /></ProtectedShell>} />
            <Route path="/all-orders" element={<ProtectedShell><AllOrdersPage /></ProtectedShell>} />
            <Route path="/payment-processing" element={<ProtectedShell><PaymentProcessingPage /></ProtectedShell>} />
            <Route path="/payment-data/:fileId" element={<ProtectedShell><PaymentDataPage /></ProtectedShell>} />
            <Route path="/shipment-data/:fileId" element={<ProtectedShell><ShipmentDataPage /></ProtectedShell>} />
            <Route path="/analytics" element={<ProtectedShell><AnalyticsPage /></ProtectedShell>} />
            <Route path="/settings" element={<ProtectedShell><SettingsPage /></ProtectedShell>} />
            <Route path="/ideas" element={<ProtectedShell><IdeasPage /></ProtectedShell>} />
            <Route path="/formula-calculator" element={<ProtectedShell><FormulaCalculatorPage /></ProtectedShell>} />
          </Routes>
        </div>
      </BrowserRouter>
    </AuthProvider>
  )
}

export default App
