import { localRepository } from './localRepository.js'
import { createRemoteRepository } from './remoteRepository.js'

export function getFormulaBackendFlag(env) {
  const source = env ?? (typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {})
  const raw = String(source.VITE_FORMULA_BACKEND ?? 'off').trim().toLowerCase()
  return raw === 'on' ? 'on' : 'off'
}

export function isFormulaBackendEnabled(env) {
  return getFormulaBackendFlag(env) === 'on'
}

export function getFormulaRepository({
  flag,
  isLoggedIn = false,
  localRepo = localRepository,
  createRemote = createRemoteRepository,
} = {}) {
  const resolvedFlag = flag ?? getFormulaBackendFlag()
  if (resolvedFlag === 'on' && isLoggedIn && typeof createRemote === 'function') {
    return createRemote()
  }
  return localRepo
}
