import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import { JimoError } from '@shared/errors/jimo-error'

type DatabaseSyncConstructor = typeof DatabaseSync

export type SyncDatabaseValue = SQLInputValue
export type SyncDatabaseRow = Record<string, SQLInputValue>

export interface SyncDatabaseOptions {
  readOnly?: boolean
  /** Alias for `readOnly` accepted by existing call sites. */
  readonly?: boolean
  fileMustExist?: boolean
}

// Dynamic IN arity creates unique SQL strings; bound the statement cache.
const STATEMENT_CACHE_LIMIT = 256
const SCHEMA_CHANGING_SQL = /\b(?:ALTER|CREATE|DROP|REINDEX|VACUUM|ATTACH|DETACH)\b/i
const PRAGMA_STATEMENT = /^\s*PRAGMA\b/i
const AGGREGATE_STAR = /\(\s*\*\s*\)/g
const RAW_TRANSACTION_CONTROL_KEYWORDS = new Set([
  'BEGIN',
  'COMMIT',
  'END',
  'ROLLBACK',
  'SAVEPOINT',
  'RELEASE'
])
const UNCERTAIN_CONNECTION_MESSAGE =
  'SQLite connection is in an uncertain transaction state after a failed rollback'
const LOST_TRANSACTION_MESSAGE =
  'SQLite automatically rolled back the active transaction; the operation was rejected instead of running in autocommit mode'

function skipSqlQuotedSection(sql: string, start: number, closing: string): number {
  let index = start + 1
  while (index < sql.length) {
    if (sql[index] === closing) {
      // SQL escapes a closing quote/backtick/bracket by doubling it.
      if (sql[index + 1] === closing) {
        index += 2
        continue
      }
      return index + 1
    }
    index += 1
  }
  return sql.length
}

function skipSqlTrivia(sql: string, start: number): number {
  let index = start
  while (index < sql.length) {
    const character = sql[index]
    if (/\s/.test(character)) {
      index += 1
      continue
    }
    if (character === '-' && sql[index + 1] === '-') {
      const newline = sql.indexOf('\n', index + 2)
      index = newline === -1 ? sql.length : newline + 1
      continue
    }
    if (character === '/' && sql[index + 1] === '*') {
      const end = sql.indexOf('*/', index + 2)
      index = end === -1 ? sql.length : end + 2
      continue
    }
    return index
  }
  return index
}

function readSqlKeyword(sql: string, start: number): { keyword: string; end: number } | null {
  const index = skipSqlTrivia(sql, start)
  const token = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(index))
  if (token === null) {
    return null
  }
  return { keyword: token[0].toUpperCase(), end: index + token[0].length }
}

/**
 * Returns the index just past the closing `END` of a `CREATE [TEMP|TEMPORARY] TRIGGER` body,
 * or null when this is not a trigger definition. Trigger bodies own their `;` separators and
 * `CASE ... END` expressions, so none of those may act as top-level boundaries or control.
 */
function skipCreateTriggerBody(sql: string, afterCreate: number): number | null {
  let header = readSqlKeyword(sql, afterCreate)
  if (header === null) {
    return null
  }
  if (header.keyword === 'TEMP' || header.keyword === 'TEMPORARY') {
    header = readSqlKeyword(sql, header.end)
    if (header === null) {
      return null
    }
  }
  if (header.keyword !== 'TRIGGER') {
    return null
  }

  let index = header.end
  let caseDepth = 0
  let inTriggerBody = false
  let atStatementStart = false
  // Last significant character, so a `.`-qualified name such as `NEW.end` is never a keyword.
  let previousCharacter: string | null = null
  while (index < sql.length) {
    index = skipSqlTrivia(sql, index)
    if (index >= sql.length) {
      return null
    }
    const character = sql[index]
    if (character === "'" || character === '"' || character === '`' || character === '[') {
      const closing = character === '[' ? ']' : character
      index = skipSqlQuotedSection(sql, index, closing)
      previousCharacter = closing
      atStatementStart = false
      continue
    }
    if (character === ';') {
      if (!inTriggerBody && caseDepth === 0) {
        // The header ended without BEGIN: not a trigger body this scanner can trust.
        return null
      }
      index += 1
      previousCharacter = character
      atStatementStart = true
      continue
    }
    const token = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(index))
    if (token === null) {
      index += 1
      previousCharacter = character
      continue
    }
    const keyword = token[0].toUpperCase()
    const isQualifiedIdentifier = previousCharacter === '.'
    index += token[0].length
    previousCharacter = token[0][token[0].length - 1] ?? previousCharacter
    if (isQualifiedIdentifier) {
      atStatementStart = false
      continue
    }
    if (keyword === 'CASE') {
      caseDepth += 1
      atStatementStart = false
      continue
    }
    if (keyword === 'END') {
      if (caseDepth > 0) {
        caseDepth -= 1
        atStatementStart = false
        continue
      }
      // Every trigger body statement ends with `;`, so only a statement-boundary END can close
      // the body; an unquoted `end` in the header or mid-expression is an identifier.
      if (inTriggerBody && atStatementStart) {
        return index
      }
      atStatementStart = false
      continue
    }
    if (keyword === 'BEGIN' && !inTriggerBody && caseDepth === 0) {
      inTriggerBody = true
      atStatementStart = true
      continue
    }
    atStatementStart = false
  }
  return null
}

/**
 * Detects raw transaction control at the start of ANY statement in a multi-statement batch.
 * A regex cannot do this: the first statement may be harmless, and comments or quoted literals
 * (which may contain `;`) would otherwise spoof both a statement boundary and a keyword.
 */
function startsAStatementWithRawTransactionControl(sql: string): boolean {
  let index = 0
  let atStatementStart = true
  while (index < sql.length) {
    const character = sql[index]
    if (character === '-' && sql[index + 1] === '-') {
      const newline = sql.indexOf('\n', index + 2)
      index = newline === -1 ? sql.length : newline + 1
      continue
    }
    if (character === '/' && sql[index + 1] === '*') {
      const end = sql.indexOf('*/', index + 2)
      index = end === -1 ? sql.length : end + 2
      continue
    }
    if (character === "'" || character === '"' || character === '`') {
      index = skipSqlQuotedSection(sql, index, character)
      atStatementStart = false
      continue
    }
    if (character === '[') {
      index = skipSqlQuotedSection(sql, index, ']')
      atStatementStart = false
      continue
    }
    if (character === ';') {
      index += 1
      atStatementStart = true
      continue
    }
    if (/\s/.test(character)) {
      index += 1
      continue
    }
    if (atStatementStart) {
      const token = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(index))
      if (token !== null) {
        const tokenLength = token[0].length
        const keyword = token[0].toUpperCase()
        if (RAW_TRANSACTION_CONTROL_KEYWORDS.has(keyword)) {
          return true
        }
        if (keyword === 'CREATE') {
          const triggerEnd = skipCreateTriggerBody(sql, index + tokenLength)
          if (triggerEnd !== null) {
            index = triggerEnd
            atStatementStart = false
            continue
          }
        }
        index += tokenLength
      } else {
        index += 1
      }
      atStatementStart = false
      continue
    }
    index += 1
  }
  return false
}

function isNoActiveTransactionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /no transaction is active|not in a transaction/i.test(message)
}

function isMissingSavepointError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /no such savepoint/i.test(message)
}

function isSqliteBusyError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  if (/busy|locked/i.test(message)) {
    return true
  }
  const errcode = (error as { errcode?: unknown } | null)?.errcode
  return errcode === 5 || errcode === 6
}

// Node 22 exposes node:sqlite lazily; keep the builtin import out of module top-level code.
function loadDatabaseSync(): DatabaseSyncConstructor {
  if (typeof process.getBuiltinModule !== 'function') {
    throw new JimoError('STORAGE_ERROR', 'node:sqlite is unavailable in this Node.js runtime')
  }
  const sqlite: unknown = process.getBuiltinModule('node:sqlite')
  if (
    typeof sqlite !== 'object' ||
    sqlite === null ||
    !('DatabaseSync' in sqlite) ||
    typeof sqlite.DatabaseSync !== 'function'
  ) {
    throw new JimoError('STORAGE_ERROR', 'node:sqlite is unavailable in this Node.js runtime')
  }
  return sqlite.DatabaseSync as DatabaseSyncConstructor
}

function isStatementCacheable(sql: string): boolean {
  // Wildcard rows can retain stale column names after DDL; PRAGMAs are one-shot settings.
  return !PRAGMA_STATEMENT.test(sql) && !sql.replace(AGGREGATE_STAR, '').includes('*')
}

/**
 * Thin synchronous wrapper around the built-in `node:sqlite` driver.
 * All catalog and record operations in Phase 1 go through this single connection.
 */
export class SyncDatabase {
  readonly databasePath: string
  readonly readOnly: boolean
  private db: DatabaseSync
  private readonly statementCache = new Map<string, StatementSync>()
  private savepointDepth = 0
  private transactionDepth = 0
  /** Wrapper transaction()/runSavepoint() frames currently on the stack. */
  private wrapperScopeDepth = 0
  /** An automatic SQLite rollback destroyed the transaction under an active wrapper frame. */
  private transactionScopeLost = false
  private closed = false
  private connectionUncertain = false

  constructor(databasePath: string, options: SyncDatabaseOptions = {}) {
    this.databasePath = databasePath
    this.readOnly = options.readOnly === true || options.readonly === true
    if (options.fileMustExist && databasePath !== ':memory:' && !existsSync(databasePath)) {
      throw new JimoError('STORAGE_ERROR', `SQLite database does not exist: ${databasePath}`)
    }
    this.db = this.openHandle()
    if (!this.readOnly) {
      try {
        this.applyConnectionPragmas()
      } catch (error) {
        this.db.close()
        this.closed = true
        throw error
      }
    }
  }

  private openHandle(): DatabaseSync {
    const DatabaseSyncCtor = loadDatabaseSync()
    try {
      return new DatabaseSyncCtor(this.databasePath, {
        readOnly: this.readOnly,
        enableForeignKeyConstraints: true,
        timeout: 5000
      })
    } catch (error) {
      throw new JimoError('STORAGE_ERROR', `Failed to open SQLite database: ${this.databasePath}`, {
        cause: error instanceof Error ? error.message : String(error)
      })
    }
  }

  private applyConnectionPragmas(): void {
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA foreign_keys = ON')
    this.db.exec('PRAGMA busy_timeout = 5000')
    this.db.exec('PRAGMA synchronous = NORMAL')
  }

  get isOpen(): boolean {
    // A poisoned handle stays allocated for close() but must never be reported as usable.
    return !this.closed && !this.connectionUncertain
  }

  get isTransaction(): boolean {
    return !this.closed && !this.connectionUncertain && this.inTransaction
  }

  private get hasNativeTransactionState(): boolean {
    return typeof this.db.isTransaction === 'boolean'
  }

  // Electron 36 still ships Node 22.15, which predates DatabaseSync.isTransaction (22.16);
  // track our own depth so nested transaction calls still become savepoints there. When the
  // native state exists it is authoritative: an SQLite automatic rollback flips it to false
  // while a stale depth counter would still claim a transaction is open.
  private get inTransaction(): boolean {
    if (typeof this.db.isTransaction === 'boolean') {
      return this.db.isTransaction
    }
    return this.transactionDepth > 0
  }

  get cachedStatementCount(): number {
    return this.statementCache.size
  }

  /** Executes one or more statements. DDL always invalidates the prepared-statement cache. */
  exec(sql: string): void {
    this.assertUsable()
    // The fallback runtime cannot observe SQLite's own transaction state, so raw control
    // statements would desync the depth counter and make the next transaction() duplicate BEGIN.
    if (!this.hasNativeTransactionState && startsAStatementWithRawTransactionControl(sql)) {
      throw new JimoError(
        'STORAGE_ERROR',
        'Raw transaction control through exec() is unavailable on this runtime; use transaction()'
      )
    }
    // Invalidate before DDL so partially applied batches cannot retain stale statements.
    if (SCHEMA_CHANGING_SQL.test(sql)) {
      this.clearStatementCache()
    }
    try {
      this.db.exec(sql)
    } catch (error) {
      this.noteTransactionScopeLost()
      throw error
    }
  }

  prepare(sql: string): StatementSync {
    this.assertUsable()
    // DDL can change column metadata; invalidate before preparing and never cache the DDL itself.
    if (SCHEMA_CHANGING_SQL.test(sql)) {
      this.clearStatementCache()
      // Deferred DDL must clear on execution too; callers can hold this statement while cache refills.
      return this.wrapStatement(this.db.prepare(sql), true)
    }
    const cached = this.statementCache.get(sql)
    if (cached) {
      this.statementCache.delete(sql)
      this.statementCache.set(sql, cached)
      return cached
    }
    const statement = this.wrapStatement(this.db.prepare(sql), false)
    if (isStatementCacheable(sql)) {
      if (this.statementCache.size >= STATEMENT_CACHE_LIMIT) {
        const oldest = this.statementCache.keys().next().value
        if (oldest !== undefined) {
          this.statementCache.delete(oldest)
        }
      }
      this.statementCache.set(sql, statement)
    }
    return statement
  }

  private wrapStatement(
    statement: StatementSync,
    clearCacheBeforeExecution: boolean
  ): StatementSync {
    const beforeExecution = (): void => {
      this.assertUsable()
      if (clearCacheBeforeExecution) {
        this.clearStatementCache()
      }
    }
    const tracked = <T>(operation: () => T): T => {
      beforeExecution()
      try {
        return operation()
      } catch (error) {
        this.noteTransactionScopeLost()
        throw error
      }
    }
    const wrapped = {
      run: (...params: SQLInputValue[]) => tracked(() => statement.run(...params)),
      get: (...params: SQLInputValue[]) => tracked(() => statement.get(...params)),
      all: (...params: SQLInputValue[]) => tracked(() => statement.all(...params)),
      iterate: (...params: SQLInputValue[]) => {
        beforeExecution()
        const iterator = statement.iterate(...params)
        return {
          next: () => tracked(() => iterator.next()),
          return: (value?: unknown) => {
            beforeExecution()
            if (typeof iterator.return === 'function') {
              return iterator.return(value as never)
            }
            return { done: true as const, value: value as never }
          },
          [Symbol.iterator]() {
            return this
          }
        } as unknown as ReturnType<StatementSync['iterate']>
      },
      columns: () => tracked(() => statement.columns()),
      setAllowBareNamedParameters: (enabled: boolean) =>
        statement.setAllowBareNamedParameters(enabled),
      setAllowUnknownNamedParameters: (enabled: boolean) =>
        statement.setAllowUnknownNamedParameters(enabled),
      setReturnArrays: (enabled: boolean) => statement.setReturnArrays(enabled),
      setReadBigInts: (enabled: boolean) => statement.setReadBigInts(enabled),
      get expandedSQL(): string {
        return statement.expandedSQL
      },
      get sourceSQL(): string {
        return statement.sourceSQL
      }
    }
    return wrapped as unknown as StatementSync
  }

  run(sql: string, ...params: SQLInputValue[]): { changes: number; lastInsertRowid: number } {
    const result = this.prepare(sql).run(...params)
    return {
      changes: Number(result.changes),
      lastInsertRowid: Number(result.lastInsertRowid)
    }
  }

  get<T extends object = SyncDatabaseRow>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.prepare(sql).get(...params) as T | undefined
  }

  all<T extends object = SyncDatabaseRow>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.prepare(sql).all(...params) as T[]
  }

  pragmaValue<T extends SQLInputValue = SQLInputValue>(pragma: string): T | undefined {
    const row = this.get<Record<string, SQLInputValue>>(`PRAGMA ${pragma}`)
    if (!row) {
      return undefined
    }
    return Object.values(row)[0] as T | undefined
  }

  /**
   * Runs `fn` inside a single `BEGIN IMMEDIATE` transaction. Nested calls use savepoints so an
   * inner failure can roll back independently without breaking an outer batch.
   */
  transaction<T>(fn: () => T): T {
    this.assertUsable()
    if (this.inTransaction) {
      return this.runSavepoint(fn)
    }
    // Count the depth only after BEGIN succeeds, so a failed BEGIN leaves the fallback untouched.
    this.db.exec('BEGIN IMMEDIATE')
    this.transactionDepth += 1
    this.wrapperScopeDepth += 1
    try {
      const result = fn()
      this.assertCommitAllowed()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.rollbackOuterTransaction()
      throw error
    } finally {
      this.wrapperScopeDepth = Math.max(0, this.wrapperScopeDepth - 1)
      this.transactionDepth = Math.max(0, this.transactionDepth - 1)
      if (this.wrapperScopeDepth === 0) {
        this.transactionDepth = 0
        this.savepointDepth = 0
        this.transactionScopeLost = false
      }
    }
  }

  private runSavepoint<T>(fn: () => T): T {
    const savepoint = `jimo_sp_${this.savepointDepth}`
    this.db.exec(`SAVEPOINT ${savepoint}`)
    // Increment only after SQLite accepted SAVEPOINT; cleanup must never name a nonexistent savepoint.
    this.savepointDepth += 1
    this.wrapperScopeDepth += 1
    try {
      const result = fn()
      this.assertCommitAllowed()
      this.db.exec(`RELEASE ${savepoint}`)
      return result
    } catch (error) {
      this.rollbackToSavepoint(savepoint)
      throw error
    } finally {
      this.savepointDepth = Math.max(0, this.savepointDepth - 1)
      this.wrapperScopeDepth = Math.max(0, this.wrapperScopeDepth - 1)
    }
  }

  private rollbackOuterTransaction(): void {
    if (!this.inTransaction) {
      // SQLite already rolled the whole transaction back (e.g. ON CONFLICT ROLLBACK).
      this.markTransactionScopeLost()
      return
    }
    try {
      this.db.exec('ROLLBACK')
    } catch (error) {
      if (isNoActiveTransactionError(error)) {
        this.markTransactionScopeLost()
        return
      }
      // A failed rollback on a possibly open transaction must not be reported as a clean unwind.
      this.connectionUncertain = true
    }
  }

  private rollbackToSavepoint(savepoint: string): void {
    try {
      this.db.exec(`ROLLBACK TO ${savepoint}`)
      this.db.exec(`RELEASE ${savepoint}`)
    } catch (error) {
      if (isMissingSavepointError(error) || isNoActiveTransactionError(error)) {
        if (this.hasNativeTransactionState && this.db.isTransaction) {
          // The savepoint vanished while the outer transaction is still open: cleanup is unsafe.
          this.connectionUncertain = true
          return
        }
        // An automatic rollback (ON CONFLICT ROLLBACK) discarded the savepoint and the outer
        // transaction; drop the stale fallback depth so the next transaction can BEGIN.
        this.markTransactionScopeLost()
        return
      }
      this.connectionUncertain = true
    }
  }

  /**
   * Refuses to commit when SQLite already discarded the transaction (automatic rollback or a
   * raw statement) or when cleanup left the connection in an unknown state.
   */
  private assertCommitAllowed(): void {
    this.assertTransactionStateKnown()
    if (this.transactionScopeLost || !this.inTransaction) {
      this.markTransactionScopeLost()
      throw new JimoError(
        'STORAGE_ERROR',
        'SQLite automatically rolled back the active transaction; refusing to commit'
      )
    }
  }

  /** Marks the active wrapper transaction as lost so its callback cannot write in autocommit. */
  private markTransactionScopeLost(): void {
    this.transactionDepth = 0
    this.savepointDepth = 0
    if (this.wrapperScopeDepth > 0) {
      this.transactionScopeLost = true
    }
  }

  /** Probes the real SQLite state after a statement/exec failure inside a wrapper transaction. */
  private noteTransactionScopeLost(): void {
    if (this.wrapperScopeDepth === 0) {
      return
    }
    if (this.hasNativeTransactionState) {
      if (!this.db.isTransaction) {
        this.markTransactionScopeLost()
      }
      return
    }
    if (this.transactionDepth === 0) {
      // An earlier failure already aborted this scope; keep blocking the callback's writes.
      return
    }
    if (!this.isSqliteTransactionOpen()) {
      this.markTransactionScopeLost()
    }
  }

  /**
   * The fallback runtime cannot read SQLite's autocommit state, and statement text misleads both
   * ways: a schema-level `ON CONFLICT ROLLBACK` discards the transaction without any clause in the
   * failing INSERT, while an immediate foreign-key error leaves it open despite `OR ROLLBACK`.
   * Probe the real state: `BEGIN DEFERRED` only fails while a transaction is already open.
   */
  private isSqliteTransactionOpen(): boolean {
    try {
      this.db.exec('BEGIN DEFERRED')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (/cannot start a transaction within a transaction/i.test(message)) {
        return true
      }
      // The probe itself failed, so SQLite's state is unknowable: poison the handle rather than
      // letting a later statement run in autocommit.
      this.connectionUncertain = true
      return true
    }
    try {
      this.db.exec('ROLLBACK')
    } catch {
      this.connectionUncertain = true
    }
    return false
  }

  /** Writes a consistent standalone snapshot using `VACUUM INTO`. */
  exportTo(destinationPath: string): void {
    this.assertUsable()
    if (this.readOnly) {
      throw new JimoError('STORAGE_ERROR', 'Cannot export from a read-only database')
    }
    if (this.inTransaction) {
      throw new JimoError('STORAGE_ERROR', 'Cannot export a database while a transaction is open')
    }
    const target = resolve(this.resolveFilePath(destinationPath, 'backup destination'))
    if (this.databasePath !== ':memory:' && target === resolve(this.databasePath)) {
      throw new JimoError('STORAGE_ERROR', 'Backup destination must differ from the live database')
    }
    mkdirSync(dirname(target), { recursive: true })
    if (existsSync(target)) {
      rmSync(target, { force: true })
    }
    this.clearStatementCache()
    try {
      this.db.prepare('VACUUM INTO ?').run(target)
    } catch (error) {
      throw new JimoError('STORAGE_ERROR', 'Failed to export SQLite backup', {
        destinationPath: target,
        cause: error instanceof Error ? error.message : String(error)
      })
    }
  }

  /** Reclaims free pages after checkpointing the WAL; refuses while a transaction is open. */
  vacuum(): void {
    this.assertUsable()
    if (this.readOnly) {
      throw new JimoError('STORAGE_ERROR', 'Cannot vacuum a read-only database')
    }
    if (this.inTransaction) {
      throw new JimoError('STORAGE_ERROR', 'Cannot vacuum a database while a transaction is open')
    }
    this.clearStatementCache()
    try {
      const checkpoint = this.db
        .prepare('PRAGMA wal_checkpoint(TRUNCATE)')
        .get() as
        | { busy?: number | bigint; log?: number | bigint; checkpointed?: number | bigint }
        | undefined
      const busy = Number(checkpoint?.busy ?? 0)
      if (busy !== 0) {
        throw new JimoError(
          'STORAGE_ERROR',
          '数据库正被其他进程占用，请稍后重试或关闭外部 CLI/MCP 连接后再压缩',
          {
            checkpoint: {
              busy,
              log: Number(checkpoint?.log ?? 0),
              checkpointed: Number(checkpoint?.checkpointed ?? 0)
            }
          }
        )
      }
      this.db.exec('VACUUM')
    } catch (error) {
      if (error instanceof JimoError) {
        throw error
      }
      if (isSqliteBusyError(error)) {
        throw new JimoError(
          'STORAGE_ERROR',
          '数据库正被其他进程占用，请稍后重试或关闭外部 CLI/MCP 连接后再压缩',
          { cause: error instanceof Error ? error.message : String(error) }
        )
      }
      throw new JimoError('STORAGE_ERROR', 'Failed to vacuum SQLite database', {
        cause: error instanceof Error ? error.message : String(error)
      })
    }
  }

  /**
   * Produces a standalone, WAL-merged snapshot of any SQLite file. The source is opened
   * read-only, so a live writer keeps running and an invalid source fails before the live
   * workspace is touched.
   */
  createSnapshotFrom(sourcePath: string, stagingPath: string): void {
    this.assertOpen()
    const source = resolve(this.resolveFilePath(sourcePath, 'backup source'))
    const staging = resolve(this.resolveFilePath(stagingPath, 'staging destination'))
    if (!existsSync(source)) {
      throw new JimoError('NOT_FOUND', `Backup file does not exist: ${source}`)
    }
    if (staging === resolve(this.databasePath)) {
      throw new JimoError('STORAGE_ERROR', 'Staging snapshot must differ from the live database')
    }
    if (staging === source) {
      throw new JimoError('STORAGE_ERROR', 'Staging snapshot must differ from the source database')
    }
    mkdirSync(dirname(staging), { recursive: true })
    removeSqliteFileSet(staging)
    const DatabaseSyncCtor = loadDatabaseSync()
    let sourceHandle: DatabaseSync | undefined
    try {
      sourceHandle = new DatabaseSyncCtor(source, {
        readOnly: true,
        enableForeignKeyConstraints: true
      })
      // VACUUM INTO reads through the source's WAL, so copied bytes are one consistent snapshot.
      sourceHandle.prepare('VACUUM INTO ?').run(staging)
    } catch (error) {
      removeSqliteFileSet(staging)
      throw new JimoError(
        'IMPORT_INVALID',
        'Source file is not a readable SQLite database',
        {
          sourcePath: source,
          cause: error instanceof Error ? error.message : String(error)
        }
      )
    } finally {
      sourceHandle?.close()
    }
  }

  /**
   * Atomically swaps the live database for a previously validated snapshot. The previous file is
   * retained as `.import-safety` until `afterOpen` succeeds, so any post-open failure (including a
   * catalog migration) restores the original workspace and reopens a usable handle.
   */
  importFrom(sourcePath: string, afterOpen?: (db: SyncDatabase) => void): void {
    this.assertUsable()
    if (this.readOnly) {
      throw new JimoError('STORAGE_ERROR', 'Cannot import into a read-only database')
    }
    if (this.databasePath === ':memory:') {
      throw new JimoError('STORAGE_ERROR', 'Cannot import into an in-memory database')
    }
    if (this.inTransaction) {
      throw new JimoError('STORAGE_ERROR', 'Cannot import a database while a transaction is open')
    }
    const source = resolve(this.resolveFilePath(sourcePath, 'backup source'))
    if (source === resolve(this.databasePath)) {
      throw new JimoError('STORAGE_ERROR', 'Backup source must differ from the live database path')
    }
    // Snapshot the backup first: copying a WAL-mode file's main bytes alone can lose rows.
    const sourceSnapshotPath = `${resolve(this.databasePath)}.import-source-${randomUUID()}`
    try {
      this.createSnapshotFrom(source, sourceSnapshotPath)
      this.assertUsableSqliteFile(sourceSnapshotPath)

      // SQLite only switches out of WAL when no other connection (even idle) has the file open.
      // A successful mode switch therefore proves exclusive ownership and removes -wal/-shm.
      const previousBusyTimeout = Number(this.pragmaValue('busy_timeout') ?? 5000)
      this.db.exec('PRAGMA busy_timeout = 0')
      let journalMode: unknown
      let switchError: unknown
      try {
        journalMode = this.pragmaValue('journal_mode = DELETE')
      } catch (error) {
        switchError = error
      } finally {
        this.db.exec(`PRAGMA busy_timeout = ${previousBusyTimeout}`)
      }
      if (switchError !== undefined || String(journalMode).toLowerCase() !== 'delete') {
        throw new JimoError(
          'STORAGE_ERROR',
          'Cannot import while another connection is using the live database',
          switchError !== undefined
            ? { cause: switchError instanceof Error ? switchError.message : String(switchError) }
            : { journalMode: String(journalMode) }
        )
      }

      this.db.close()
      this.closed = true
      this.clearStatementCache()

      const safetyPath = `${this.databasePath}.import-safety`
      const hadExistingDatabase = existsSync(this.databasePath)
      if (hadExistingDatabase) {
        copyFileSync(this.databasePath, safetyPath)
      }
      let reopened = false
      try {
        copyFileSync(sourceSnapshotPath, this.databasePath)
        this.db = this.openHandle()
        reopened = true
        this.closed = false
        if (!this.readOnly) {
          this.applyConnectionPragmas()
        }
        afterOpen?.(this)
      } catch (error) {
        if (reopened) {
          try {
            this.db.close()
          } catch {
            // The handle may already be unusable; recovery below reopens from the safety copy.
          }
        }
        this.closed = true
        this.removeWalSidecars(this.databasePath)
        if (hadExistingDatabase && existsSync(safetyPath)) {
          try {
            copyFileSync(safetyPath, this.databasePath)
            this.db = this.openHandle()
            this.closed = false
            if (!this.readOnly) {
              this.applyConnectionPragmas()
            }
          } catch {
            // Swallow the recovery failure; the caller still receives the original import error.
          }
        }
        if (error instanceof JimoError) {
          throw error
        }
        throw new JimoError('STORAGE_ERROR', 'Failed to restore SQLite backup', {
          sourcePath: source,
          cause: error instanceof Error ? error.message : String(error)
        })
      } finally {
        rmSync(safetyPath, { force: true })
      }
    } finally {
      removeSqliteFileSet(sourceSnapshotPath)
    }
  }

  private assertUsableSqliteFile(filePath: string): void {
    if (!existsSync(filePath)) {
      throw new JimoError('NOT_FOUND', `Backup file does not exist: ${filePath}`)
    }
    const DatabaseSyncCtor = loadDatabaseSync()
    let probe: DatabaseSync | undefined
    try {
      probe = new DatabaseSyncCtor(filePath, { readOnly: true, enableForeignKeyConstraints: true })
      const integrity = probe.prepare('PRAGMA integrity_check').get() as
        | Record<string, unknown>
        | undefined
      const integrityValue = integrity ? Object.values(integrity)[0] : undefined
      if (integrityValue !== 'ok') {
        throw new JimoError('IMPORT_INVALID', 'Backup failed SQLite integrity check', {
          result: String(integrityValue ?? 'unknown')
        })
      }
      const objects = probe
        .prepare("SELECT count(*) AS total FROM sqlite_master WHERE type IN ('table','index')")
        .get() as Record<string, unknown> | undefined
      if (Number(objects?.total ?? 0) === 0) {
        throw new JimoError('IMPORT_INVALID', 'Backup does not contain any SQLite objects')
      }
    } catch (error) {
      if (error instanceof JimoError) {
        throw error
      }
      throw new JimoError('IMPORT_INVALID', 'Source file is not a readable SQLite database', {
        sourcePath: filePath,
        cause: error instanceof Error ? error.message : String(error)
      })
    } finally {
      probe?.close()
    }
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.clearStatementCache()
    this.closed = true
    this.db.close()
  }

  private clearStatementCache(): void {
    this.statementCache.clear()
  }

  private removeWalSidecars(databasePath: string): void {
    rmSync(`${databasePath}-wal`, { force: true })
    rmSync(`${databasePath}-shm`, { force: true })
  }

  private resolveFilePath(filePath: string, label: string): string {
    if (typeof filePath !== 'string' || filePath.length === 0) {
      throw new JimoError('STORAGE_ERROR', `Invalid ${label} path`)
    }
    return filePath
  }

  private assertTransactionStateKnown(): void {
    if (this.connectionUncertain) {
      throw new JimoError('STORAGE_ERROR', UNCERTAIN_CONNECTION_MESSAGE)
    }
  }

  /** Every operation entry point funnels through here so a poisoned handle cannot execute SQL. */
  private assertUsable(): void {
    this.assertOpen()
    this.assertTransactionStateKnown()
    if (this.wrapperScopeDepth > 0 && this.transactionScopeLost) {
      throw new JimoError('STORAGE_ERROR', LOST_TRANSACTION_MESSAGE)
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new JimoError('STORAGE_ERROR', 'SQLite database connection is closed')
    }
  }
}

export function removeSqliteFileSet(filePath: string): void {
  rmSync(filePath, { force: true })
  rmSync(`${filePath}-wal`, { force: true })
  rmSync(`${filePath}-shm`, { force: true })
}

export function isNodeSqliteAvailable(): boolean {
  try {
    loadDatabaseSync()
    return true
  } catch {
    return false
  }
}

export default SyncDatabase
