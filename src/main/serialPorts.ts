import { createRequire } from 'node:module'
import { runCommand } from './util'

export interface LiveSerialPort {
  path: string
  manufacturer?: string
  serialNumber?: string
  friendlyName?: string
  vendorId?: string
  productId?: string
  pnpId?: string
}

interface SerialPortListEntry {
  path?: string
  manufacturer?: string
  serialNumber?: string
  friendlyName?: string
  vendorId?: string
  productId?: string
  pnpId?: string
}

let cache: { ports: LiveSerialPort[]; at: number } | null = null

function loadSerialport(): { SerialPort: { list(): Promise<SerialPortListEntry[]> } } | null {
  try {
    const req = createRequire(__filename)
    const mod = req('serialport')
    if (mod && typeof mod.SerialPort === 'function' && typeof mod.SerialPort.list === 'function') {
      return mod
    }
    return null
  } catch {
    return null
  }
}

/** Fallback that works even if the native serialport module is unavailable. */
async function listFromWindows(): Promise<LiveSerialPort[]> {
  try {
    const result = await runCommand(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '[System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object',
      ],
      { timeoutMs: 8_000 },
    )
    return result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^COM\d+$/i.test(line))
      .map((path) => ({ path }))
  } catch {
    return []
  }
}

function comNumber(port: string): number {
  const match = /COM(\d+)/i.exec(port)
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER
}

function normalize(list: LiveSerialPort[]): LiveSerialPort[] {
  const seen = new Set<string>()
  const out: LiveSerialPort[] = []
  for (const item of list) {
    const port = item.path?.trim()
    if (!port || seen.has(port.toLowerCase())) continue
    seen.add(port.toLowerCase())
    out.push({ ...item, path: port.toUpperCase() })
  }
  return out.sort((a, b) => comNumber(a.path) - comNumber(b.path) || a.path.localeCompare(b.path))
}

/**
 * Fresh list of serial ports present in the OS right now. Uses the native
 * `serialport` package when available (it also reports USB metadata) and falls
 * back to the .NET serial port enumeration.
 */
export async function listSerialPorts(force = false): Promise<LiveSerialPort[]> {
  if (!force && cache && Date.now() - cache.at < 500) return cache.ports

  let ports: LiveSerialPort[] = []
  const native = loadSerialport()
  if (native) {
    try {
      const raw = await native.SerialPort.list()
      ports = raw
        .filter((entry) => entry.path)
        .map((entry) => ({
          path: entry.path as string,
          manufacturer: entry.manufacturer,
          serialNumber: entry.serialNumber,
          friendlyName: entry.friendlyName,
          vendorId: entry.vendorId,
          productId: entry.productId,
          pnpId: entry.pnpId,
        }))
    } catch {
      ports = []
    }
  }

  if (!ports.length) {
    ports = await listFromWindows()
  }

  const normalized = normalize(ports)
  cache = { ports: normalized, at: Date.now() }
  return normalized
}

/** True when the port currently exists in the OS. */
export async function serialPortExists(port: string): Promise<boolean> {
  if (!port) return false
  const ports = await listSerialPorts(true)
  return ports.some((entry) => entry.path.toLowerCase() === port.toLowerCase())
}

export function describePort(port: LiveSerialPort): string | undefined {
  const parts = [port.friendlyName, port.manufacturer, port.serialNumber].filter(Boolean)
  if (!parts.length && port.vendorId && port.productId) {
    return `USB VID_${port.vendorId} PID_${port.productId}`
  }
  return parts.length ? parts.join(' • ') : undefined
}
