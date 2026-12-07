import { randomInt, randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { JimoError } from '@shared/errors/jimo-error'
import type {
  LocalAccessConfig,
  UpdateLocalAccessConfigInput
} from '@shared/runtime-config/access-config-types'

export const DEFAULT_HTTP_PORT = 18420
export const LAN_ACCESS_KEY_LENGTH = 12

// No 0/O/1/I so a key can be read aloud or typed from a screen without ambiguity.
const LAN_KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function generateLanAccessKey(): string {
  let key = ''
  for (let index = 0; index < LAN_ACCESS_KEY_LENGTH; index += 1) {
    key += LAN_KEY_ALPHABET[randomInt(LAN_KEY_ALPHABET.length)]
  }
  return key
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function assertPort(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 65535) {
    throw new JimoError('INVALID_PAYLOAD', 'httpPort must be an integer between 0 and 65535')
  }
  return value
}

/** Persists the local runtime access configuration next to the workspace database. */
export class AccessConfigStore {
  readonly configPath: string
  private config: LocalAccessConfig

  constructor(userDataDir: string) {
    mkdirSync(userDataDir, { recursive: true })
    this.configPath = join(userDataDir, 'access-config.json')
    this.config = this.load(userDataDir)
    this.save()
  }

  get(): LocalAccessConfig {
    return { ...this.config }
  }

  preview(input: UpdateLocalAccessConfigInput): LocalAccessConfig {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new JimoError('INVALID_PAYLOAD', 'Access config update must be an object')
    }
    const next: LocalAccessConfig = { ...this.config }
    if (input.httpPort !== undefined) {
      next.httpPort = assertPort(input.httpPort)
    }
    if (input.lanEnabled !== undefined) {
      next.lanEnabled = readBoolean(input.lanEnabled, next.lanEnabled)
    }
    if (input.lanAccessKeyEnabled !== undefined) {
      next.lanAccessKeyEnabled = readBoolean(
        input.lanAccessKeyEnabled,
        next.lanAccessKeyEnabled
      )
    }
    if (input.mcpHttpEnabled !== undefined) {
      next.mcpHttpEnabled = readBoolean(input.mcpHttpEnabled, next.mcpHttpEnabled)
    }
    if (input.trayKeepAlive !== undefined) {
      next.trayKeepAlive = readBoolean(input.trayKeepAlive, next.trayKeepAlive)
    }
    if (input.regenerateAccessKey === true || next.lanAccessKey.length === 0) {
      next.lanAccessKey = generateLanAccessKey()
    }
    if (next.lanEnabled && next.lanAccessKeyEnabled && next.lanAccessKey.length === 0) {
      next.lanAccessKey = generateLanAccessKey()
    }
    return next
  }

  update(input: UpdateLocalAccessConfigInput): LocalAccessConfig {
    this.config = this.preview(input)
    this.save()
    return this.get()
  }

  /** Restores an exact snapshot, including the LAN key, after a failed listener transition. */
  restore(config: LocalAccessConfig): LocalAccessConfig {
    this.config = { ...config }
    this.save()
    return this.get()
  }

  private load(userDataDir: string): LocalAccessConfig {
    const defaults: LocalAccessConfig = {
      userDataDir,
      httpPort: DEFAULT_HTTP_PORT,
      lanEnabled: false,
      lanAccessKeyEnabled: true,
      lanAccessKey: generateLanAccessKey(),
      mcpHttpEnabled: true,
      trayKeepAlive: true
    }
    if (!existsSync(this.configPath)) {
      return defaults
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.configPath, 'utf8'))
    } catch {
      throw new JimoError('STORAGE_ERROR', `Access config is not valid JSON: ${this.configPath}`)
    }
    if (!isRecord(parsed)) {
      throw new JimoError('STORAGE_ERROR', 'Access config must be a JSON object')
    }
    return {
      // The path comes from the process owner, never from the config file.
      userDataDir,
      httpPort:
        typeof parsed.httpPort === 'number' && Number.isInteger(parsed.httpPort) && parsed.httpPort >= 0 && parsed.httpPort <= 65535
          ? parsed.httpPort
          : defaults.httpPort,
      lanEnabled: readBoolean(parsed.lanEnabled, defaults.lanEnabled),
      lanAccessKeyEnabled: readBoolean(
        parsed.lanAccessKeyEnabled,
        defaults.lanAccessKeyEnabled
      ),
      lanAccessKey:
        typeof parsed.lanAccessKey === 'string' && parsed.lanAccessKey.length > 0
          ? parsed.lanAccessKey
          : generateLanAccessKey(),
      mcpHttpEnabled: readBoolean(parsed.mcpHttpEnabled, defaults.mcpHttpEnabled),
      trayKeepAlive: readBoolean(parsed.trayKeepAlive, defaults.trayKeepAlive)
    }
  }

  private save(): void {
    let mode = 0o600
    try {
      mode = statSync(this.configPath).mode & 0o777
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error
      }
    }
    const temporaryPath = `${this.configPath}.tmp-${randomUUID()}`
    writeFileSync(
      temporaryPath,
      `${JSON.stringify(this.config, null, 2)}\n`,
      { encoding: 'utf8', mode }
    )
    chmodSync(temporaryPath, mode)
    renameSync(temporaryPath, this.configPath)
  }
}
