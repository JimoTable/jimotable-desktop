import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { JimoError } from '@shared/errors/jimo-error'
import { SyncDatabase } from './sync-database'

const temporaryDirectories: string[] = []
const openDatabases: SyncDatabase[] = []

function createTempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'jimo-test-'))
  temporaryDirectories.push(directory)
  return directory
}

/**
 * Simulates Electron 36's Node 22.15 runtime, which predates DatabaseSync.isTransaction.
 * The native accessor is not configurable, so hide it behind a proxy instead of redefining it.
 */
function hideNativeTransactionState(db: SyncDatabase): void {
  const internal = db as unknown as { db: object }
  const target = internal.db
  internal.db = new Proxy(target, {
    get(object, property, receiver) {
      if (property === 'isTransaction') {
        return undefined
      }
      const value = Reflect.get(object, property, receiver) as unknown
      return typeof value === 'function' ? value.bind(object) : value
    }
  })
}

function openDatabase(fileName = 'test.sqlite'): { db: SyncDatabase; directory: string; path: string } {
  const directory = createTempDirectory()
  const path = join(directory, fileName)
  const db = new SyncDatabase(path)
  openDatabases.push(db)
  return { db, directory, path }
}

afterEach(() => {
  for (const db of openDatabases.splice(0)) {
    try {
      db.close()
    } catch {
      // The test may already have closed the handle during import recovery.
    }
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('SyncDatabase', () => {
  it('enables WAL, foreign keys and a busy timeout on writable connections', () => {
    const { db } = openDatabase()
    expect(String(db.pragmaValue('journal_mode')).toLowerCase()).toBe('wal')
    expect(Number(db.pragmaValue('foreign_keys'))).toBe(1)
    expect(Number(db.pragmaValue('busy_timeout'))).toBe(5000)
  })

  it('commits transactions and rolls back on failure', () => {
    const { db } = openDatabase()
    db.exec('CREATE TABLE numbers (value INTEGER NOT NULL)')

    db.transaction(() => {
      db.run('INSERT INTO numbers (value) VALUES (?)', 1)
      db.run('INSERT INTO numbers (value) VALUES (?)', 2)
    })
    expect(db.all('SELECT value FROM numbers ORDER BY value')).toHaveLength(2)

    expect(() =>
      db.transaction(() => {
        db.run('INSERT INTO numbers (value) VALUES (?)', 3)
        throw new Error('boom')
      })
    ).toThrow('boom')
    expect(db.all<{ value: number }>('SELECT value FROM numbers ORDER BY value')).toEqual([
      { value: 1 },
      { value: 2 }
    ])
  })

  it('supports nested savepoints without leaking a partial rollback', () => {
    const { db } = openDatabase()
    db.exec('CREATE TABLE labels (value TEXT NOT NULL)')

    db.transaction(() => {
      db.run('INSERT INTO labels (value) VALUES (?)', 'outer')
      expect(() =>
        db.transaction(() => {
          db.run('INSERT INTO labels (value) VALUES (?)', 'inner')
          throw new Error('inner-failure')
        })
      ).toThrow('inner-failure')
      db.run('INSERT INTO labels (value) VALUES (?)', 'after')
    })
    expect(db.all<{ value: string }>('SELECT value FROM labels ORDER BY value')).toEqual([
      { value: 'after' },
      { value: 'outer' }
    ])

    expect(() =>
      db.transaction(() => {
        db.transaction(() => {
          db.run('INSERT INTO labels (value) VALUES (?)', 'nested-committed')
        })
        throw new Error('outer-failure')
      })
    ).toThrow('outer-failure')
    expect(db.all<{ value: string }>('SELECT value FROM labels ORDER BY value')).toHaveLength(2)
  })

  it('uses the native isTransaction state and nests wrapper calls as savepoints', () => {
    const { db } = openDatabase()
    expect(db.isTransaction).toBe(false)
    db.transaction(() => {
      expect(db.isTransaction).toBe(true)
      db.transaction(() => {
        expect(db.isTransaction).toBe(true)
      })
      expect(db.isTransaction).toBe(true)
    })
    expect(db.isTransaction).toBe(false)

    // A transaction opened outside the wrapper is still detected when the runtime exposes it.
    const internal = db as unknown as { db: { isTransaction?: boolean } }
    if (typeof internal.db.isTransaction === 'boolean') {
      db.exec('BEGIN IMMEDIATE')
      expect(db.isTransaction).toBe(true)
      db.transaction(() => {
        expect(db.isTransaction).toBe(true)
      })
      expect(db.isTransaction).toBe(true)
      db.exec('COMMIT')
      expect(db.isTransaction).toBe(false)
    }
  })

  it('falls back to wrapper depth when the runtime lacks isTransaction', () => {
    const { db } = openDatabase()
    hideNativeTransactionState(db)
    expect(db.isTransaction).toBe(false)
    db.transaction(() => {
      expect(db.isTransaction).toBe(true)
      db.transaction(() => {
        expect(db.isTransaction).toBe(true)
      })
    })
    expect(db.isTransaction).toBe(false)
  })

  it('leaves transaction depth untouched when BEGIN fails', () => {
    const { db } = openDatabase()
    const internal = db as unknown as { db: { exec: (sql: string) => void } }
    const originalExec = internal.db.exec.bind(internal.db)
    internal.db.exec = ((sql: string) => {
      if (sql.startsWith('BEGIN IMMEDIATE')) {
        throw new Error('begin-failed')
      }
      return originalExec(sql)
    }) as typeof internal.db.exec

    expect(() => db.transaction(() => {})).toThrowError('begin-failed')
    expect(db.isTransaction).toBe(false)

    internal.db.exec = originalExec as typeof internal.db.exec
    db.transaction(() => {})
    expect(db.isTransaction).toBe(false)
  })

  it('does not advance savepoint state when SAVEPOINT fails', () => {
    const { db } = openDatabase()
    db.exec('CREATE TABLE numbers (value INTEGER NOT NULL)')
    const internal = db as unknown as { db: { exec: (sql: string) => void } }
    const originalExec = internal.db.exec.bind(internal.db)
    let savepointAttempts = 0
    internal.db.exec = ((sql: string) => {
      if (sql.startsWith('SAVEPOINT')) {
        savepointAttempts += 1
        throw new Error('savepoint-failed')
      }
      return originalExec(sql)
    }) as typeof internal.db.exec

    db.transaction(() => {
      expect(() => db.transaction(() => {})).toThrowError('savepoint-failed')
      // The outer transaction survives a failed nested savepoint and can still commit.
      db.run('INSERT INTO numbers (value) VALUES (?)', 7)
    })
    expect(savepointAttempts).toBe(1)
    expect(db.isTransaction).toBe(false)
    expect(db.all('SELECT value FROM numbers')).toEqual([{ value: 7 }])
  })

  it('preserves the original error and recovers after an automatic rollback in a nested transaction', () => {
    const { db } = openDatabase()
    db.exec('CREATE TABLE unique_values (id INTEGER PRIMARY KEY, value TEXT NOT NULL)')
    db.run('INSERT INTO unique_values (id, value) VALUES (?, ?)', 1, 'existing')

    expect(() =>
      db.transaction(() => {
        db.run('INSERT INTO unique_values (id, value) VALUES (?, ?)', 2, 'outer')
        db.transaction(() => {
          db.run(
            'INSERT OR ROLLBACK INTO unique_values (id, value) VALUES (?, ?)',
            2,
            'duplicate'
          )
        })
      })
    ).toThrowError(/unique constraint failed/i)
    expect(db.isTransaction).toBe(false)
    expect(db.all<{ id: number }>('SELECT id FROM unique_values')).toEqual([{ id: 1 }])

    // The handle is not poisoned: the next wrapper transaction can BEGIN again.
    db.transaction(() => {
      db.run('INSERT INTO unique_values (id, value) VALUES (?, ?)', 3, 'recovered')
    })
    expect(db.all<{ id: number }>('SELECT id FROM unique_values ORDER BY id')).toEqual([
      { id: 1 },
      { id: 3 }
    ])
  })

  it('preserves the original automatic-rollback error when the runtime lacks isTransaction', () => {
    const { db } = openDatabase()
    hideNativeTransactionState(db)
    db.exec('CREATE TABLE unique_values (id INTEGER PRIMARY KEY, value TEXT NOT NULL)')
    db.run('INSERT INTO unique_values (id, value) VALUES (?, ?)', 1, 'existing')

    expect(() =>
      db.transaction(() => {
        db.transaction(() => {
          db.run(
            'INSERT OR ROLLBACK INTO unique_values (id, value) VALUES (?, ?)',
            1,
            'duplicate'
          )
        })
      })
    ).toThrowError(/unique constraint failed/i)
    expect(db.isTransaction).toBe(false)
    db.transaction(() => {
      db.run('INSERT INTO unique_values (id, value) VALUES (?, ?)', 2, 'recovered')
    })
    expect(db.all<{ id: number }>('SELECT id FROM unique_values ORDER BY id')).toEqual([
      { id: 1 },
      { id: 2 }
    ])
  })

  it('poisons the handle after an outer rollback failure and blocks ordinary statements', () => {
    const { db } = openDatabase()
    db.exec('CREATE TABLE items (value TEXT NOT NULL)')
    const prepared = db.prepare('INSERT INTO items (value) VALUES (?)')
    const internal = db as unknown as { db: { exec: (sql: string) => void } }
    const originalExec = internal.db.exec.bind(internal.db)
    internal.db.exec = ((sql: string) => {
      if (sql === 'ROLLBACK') {
        throw new Error('rollback-failed')
      }
      return originalExec(sql)
    }) as typeof internal.db.exec

    expect(() =>
      db.transaction(() => {
        db.run('INSERT INTO items (value) VALUES (?)', 'inside')
        throw new Error('callback-failed')
      })
    ).toThrowError('callback-failed')
    expect(db.isOpen).toBe(false)
    expect(db.isTransaction).toBe(false)

    expect(() => db.run('INSERT INTO items (value) VALUES (?)', 'after')).toThrowError(
      /uncertain transaction state/i
    )
    expect(() => db.exec('SELECT 1')).toThrowError(/uncertain transaction state/i)
    expect(() => db.get('SELECT value FROM items')).toThrowError(/uncertain transaction state/i)
    expect(() => db.all('SELECT value FROM items')).toThrowError(/uncertain transaction state/i)
    expect(() => db.prepare('SELECT 1')).toThrowError(/uncertain transaction state/i)
    // Statements handed out before the failure must not reach the live connection either.
    expect(() => prepared.run('stale')).toThrowError(/uncertain transaction state/i)
    expect(() => db.transaction(() => {})).toThrowError(/uncertain transaction state/i)
  })

  it('refuses the outer commit when ROLLBACK TO fails even if the callback swallows it', () => {
    const { db, path } = openDatabase()
    db.exec('CREATE TABLE entries (value TEXT NOT NULL)')
    const internal = db as unknown as { db: { exec: (sql: string) => void } }
    const originalExec = internal.db.exec.bind(internal.db)
    internal.db.exec = ((sql: string) => {
      if (sql.startsWith('ROLLBACK TO')) {
        throw new Error('rollback-to-failed')
      }
      return originalExec(sql)
    }) as typeof internal.db.exec

    expect(() =>
      db.transaction(() => {
        db.run('INSERT INTO entries (value) VALUES (?)', 'outer')
        try {
          db.transaction(() => {
            db.run('INSERT INTO entries (value) VALUES (?)', 'inner')
            throw new Error('inner-failed')
          })
        } catch {
          // Deliberately swallow the inner failure: the outer transaction must still not commit.
        }
      })
    ).toThrowError(/uncertain transaction state/i)
    expect(db.isTransaction).toBe(false)
    expect(db.isOpen).toBe(false)
    expect(() => db.all('SELECT value FROM entries')).toThrowError(/uncertain transaction state/i)
    expect(() => db.transaction(() => {})).toThrowError(/uncertain transaction state/i)

    // The full ROLLBACK still unwound the unconfirmed rows despite the poisoned handle.
    const verifier = new SyncDatabase(path)
    openDatabases.push(verifier)
    expect(verifier.all('SELECT value FROM entries')).toEqual([])
  })

  it('blocks autocommit writes after a real automatic rollback the callback swallowed', () => {
    const { db } = openDatabase()
    db.exec(`
      CREATE TABLE guarded (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE journal (value TEXT NOT NULL);
    `)
    db.run('INSERT INTO guarded (id, value) VALUES (?, ?)', 1, 'existing')

    expect(() =>
      db.transaction(() => {
        db.run('INSERT INTO journal (value) VALUES (?)', 'outer')
        try {
          db.transaction(() => {
            db.run('INSERT OR ROLLBACK INTO guarded (id, value) VALUES (?, ?)', 1, 'duplicate')
          })
        } catch {
          // Swallow the constraint failure; SQLite already rolled the transaction back.
        }
        expect(() => db.run('INSERT INTO journal (value) VALUES (?)', 'orphan')).toThrowError(
          /automatically rolled back/i
        )
      })
    ).toThrowError(/automatically rolled back|refusing to commit/i)
    expect(db.isTransaction).toBe(false)
    expect(db.all('SELECT id FROM guarded')).toEqual([{ id: 1 }])
    expect(db.all('SELECT value FROM journal')).toEqual([])

    // Nothing is uncertain, so the handle recovers for the next wrapper transaction.
    db.transaction(() => {
      db.run('INSERT INTO journal (value) VALUES (?)', 'recovered')
    })
    expect(db.all('SELECT value FROM journal')).toEqual([{ value: 'recovered' }])
  })

  it('blocks autocommit writes after an automatic rollback on the fallback runtime', () => {
    const { db } = openDatabase()
    hideNativeTransactionState(db)
    db.exec(`
      CREATE TABLE guarded (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE journal (value TEXT NOT NULL);
    `)
    db.run('INSERT INTO guarded (id, value) VALUES (?, ?)', 1, 'existing')

    expect(() =>
      db.transaction(() => {
        db.run('INSERT INTO journal (value) VALUES (?)', 'outer')
        try {
          db.transaction(() => {
            db.run('INSERT OR ROLLBACK INTO guarded (id, value) VALUES (?, ?)', 1, 'duplicate')
          })
        } catch {
          // Swallow the constraint failure; SQLite already rolled the transaction back.
        }
        expect(() => db.run('INSERT INTO journal (value) VALUES (?)', 'orphan')).toThrowError(
          /automatically rolled back/i
        )
      })
    ).toThrowError(/automatically rolled back|refusing to commit/i)
    expect(db.isTransaction).toBe(false)
    expect(db.all('SELECT value FROM journal')).toEqual([])

    db.transaction(() => {
      db.run('INSERT INTO journal (value) VALUES (?)', 'recovered')
    })
    expect(db.all('SELECT value FROM journal')).toEqual([{ value: 'recovered' }])
  })

  it('blocks autocommit writes after a top-level automatic rollback on the fallback runtime', () => {
    const { db } = openDatabase()
    hideNativeTransactionState(db)
    db.exec(`
      CREATE TABLE guarded (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE journal (value TEXT NOT NULL);
    `)
    db.run('INSERT INTO guarded (id, value) VALUES (?, ?)', 1, 'existing')

    expect(() =>
      db.transaction(() => {
        db.run('INSERT INTO journal (value) VALUES (?)', 'outer')
        try {
          // No nested savepoint: only the statement text reveals the automatic rollback.
          db.run('INSERT OR ROLLBACK INTO guarded (id, value) VALUES (?, ?)', 1, 'duplicate')
        } catch {
          // Swallow the constraint failure; SQLite already rolled the transaction back.
        }
        expect(() => db.run('INSERT INTO journal (value) VALUES (?)', 'orphan')).toThrowError(
          /automatically rolled back/i
        )
      })
    ).toThrowError(/automatically rolled back|refusing to commit/i)
    expect(db.isTransaction).toBe(false)
    expect(db.all('SELECT value FROM journal')).toEqual([])

    db.transaction(() => {
      db.run('INSERT INTO journal (value) VALUES (?)', 'recovered')
    })
    expect(db.all('SELECT value FROM journal')).toEqual([{ value: 'recovered' }])
  })

  it('probes the real state after a schema-level ON CONFLICT ROLLBACK (fallback runtime)', () => {
    const { db } = openDatabase()
    hideNativeTransactionState(db)
    db.exec(`
      CREATE TABLE guarded (id INTEGER PRIMARY KEY ON CONFLICT ROLLBACK, value TEXT NOT NULL);
      CREATE TABLE journal (value TEXT NOT NULL);
    `)
    db.run('INSERT INTO guarded (id, value) VALUES (?, ?)', 1, 'existing')

    expect(() =>
      db.transaction(() => {
        db.run('INSERT INTO journal (value) VALUES (?)', 'outer')
        try {
          // No OR ROLLBACK clause in this statement: only the schema declares the auto-rollback.
          db.run('INSERT INTO guarded (id, value) VALUES (?, ?)', 1, 'duplicate')
        } catch {
          // Swallow the constraint failure; SQLite already rolled the transaction back.
        }
        expect(() => db.run('INSERT INTO journal (value) VALUES (?)', 'orphan')).toThrowError(
          /automatically rolled back/i
        )
      })
    ).toThrowError(/automatically rolled back|refusing to commit/i)
    expect(db.isOpen).toBe(true)
    expect(db.isTransaction).toBe(false)
    expect(db.all('SELECT value FROM journal')).toEqual([])
    expect(db.all('SELECT id FROM guarded')).toEqual([{ id: 1 }])

    db.transaction(() => {
      db.run('INSERT INTO journal (value) VALUES (?)', 'recovered')
    })
    expect(db.all('SELECT value FROM journal')).toEqual([{ value: 'recovered' }])
  })

  it('keeps the real open transaction after an immediate FK error despite OR ROLLBACK (fallback runtime)', () => {
    const { db } = openDatabase()
    hideNativeTransactionState(db)
    db.exec(`
      CREATE TABLE parents (id INTEGER PRIMARY KEY);
      CREATE TABLE children (
        id INTEGER PRIMARY KEY,
        parent_id INTEGER NOT NULL REFERENCES parents(id)
      );
    `)

    expect(() =>
      db.transaction(() => {
        db.run('INSERT INTO parents (id) VALUES (?)', 1)
        // SQLite aborts only the statement here, so the transaction is still open.
        db.run('INSERT OR ROLLBACK INTO children (id, parent_id) VALUES (?, ?)', 1, 404)
      })
    ).toThrowError(/foreign key constraint failed/i)

    expect(db.isOpen).toBe(true)
    expect(db.isTransaction).toBe(false)
    expect(db.all('SELECT id FROM children')).toEqual([])
    expect(db.all('SELECT id FROM parents')).toEqual([])

    // The outer rollback unwound the still-open transaction, so the next BEGIN is not nested.
    db.transaction(() => {
      db.run('INSERT INTO parents (id) VALUES (?)', 404)
      db.run('INSERT INTO children (id, parent_id) VALUES (?, ?)', 1, 404)
    })
    expect(db.all('SELECT id FROM children')).toEqual([{ id: 1 }])
  })

  it('rejects raw transaction control through exec() on the fallback runtime', () => {
    const { db } = openDatabase()
    hideNativeTransactionState(db)
    db.exec('CREATE TABLE notes (value TEXT)')

    expect(db.isTransaction).toBe(false)
    expect(() => db.exec('BEGIN IMMEDIATE')).toThrowError(/use transaction\(\)/i)
    expect(() => db.exec('  -- leading comment\n BEGIN')).toThrowError(/use transaction\(\)/i)
    expect(() => db.exec('BEGIN IMMEDIATE; SELECT 1')).toThrowError(/use transaction\(\)/i)
    expect(() => db.exec('COMMIT')).toThrowError(/use transaction\(\)/i)
    expect(() => db.exec('ROLLBACK')).toThrowError(/use transaction\(\)/i)
    expect(db.isTransaction).toBe(false)

    // The rejected statements never desynced the tracked state, so wrapper transactions still work.
    db.transaction(() => {
      db.run('INSERT INTO notes (value) VALUES (?)', 'tracked')
    })
    expect(db.all('SELECT value FROM notes')).toEqual([{ value: 'tracked' }])
    expect(db.isTransaction).toBe(false)
  })

  it('rejects raw transaction control at any statement boundary of exec() on the fallback runtime', () => {
    const { db } = openDatabase()
    hideNativeTransactionState(db)
    db.exec('CREATE TABLE notes (value TEXT)')

    expect(() => db.exec('SELECT 1; BEGIN IMMEDIATE')).toThrowError(/use transaction\(\)/i)
    expect(() => db.exec('SELECT 1; /* comment */ COMMIT')).toThrowError(/use transaction\(\)/i)
    expect(() =>
      db.exec('SELECT 1; -- trailing comment\n ROLLBACK')
    ).toThrowError(/use transaction\(\)/i)
    expect(() => db.exec('SELECT 1; SAVEPOINT sp')).toThrowError(/use transaction\(\)/i)
    expect(() => db.exec('SELECT 1; RELEASE sp')).toThrowError(/use transaction\(\)/i)
    expect(() => db.exec('END')).toThrowError(/use transaction\(\)/i)
    expect(() => db.exec('SELECT 1; END')).toThrowError(/use transaction\(\)/i)
    expect(() => db.exec('SELECT 1; END;')).toThrowError(/use transaction\(\)/i)
    expect(db.isTransaction).toBe(false)

    // Quoted literals/identifiers and comments cannot spoof a statement boundary.
    expect(() => db.exec("SELECT 'BEGIN IMMEDIATE'")).not.toThrow()
    expect(() => db.exec('SELECT 1 AS [BEGIN]; SELECT 2 AS [COMMIT]')).not.toThrow()
    expect(() => db.exec('SELECT 1 /* ; BEGIN */')).not.toThrow()
    expect(() => db.exec("SELECT 'it''s; ROLLBACK'")).not.toThrow()
    expect(() => db.exec('SELECT 1; -- BEGIN IMMEDIATE\n SELECT 2')).not.toThrow()
    expect(db.isTransaction).toBe(false)
  })

  it('accepts trigger definitions in exec() batches on the fallback runtime', () => {
    const { db } = openDatabase()
    hideNativeTransactionState(db)

    // The body separators and the CASE ... END must not look like top-level control.
    db.exec(`
      CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL);
      CREATE TABLE audit (note TEXT NOT NULL);
      CREATE TRIGGER items_audit AFTER INSERT ON items
      BEGIN
        INSERT INTO audit (note)
        VALUES (CASE WHEN NEW.label = '' THEN 'empty' ELSE NEW.label END);
      END;
    `)

    db.run('INSERT INTO items (label) VALUES (?)', 'first')
    expect(db.all('SELECT note FROM audit')).toEqual([{ note: 'first' }])

    db.exec(`
      CREATE TEMP TRIGGER items_audit_update AFTER UPDATE ON items
      BEGIN
        INSERT INTO audit (note) VALUES (NEW.label || ' (updated)');
      END;
    `)
    db.run('UPDATE items SET label = ? WHERE id = ?', 'second', 1)
    expect(db.all('SELECT note FROM audit ORDER BY rowid')).toEqual([
      { note: 'first' },
      { note: 'second (updated)' }
    ])
    expect(db.isTransaction).toBe(false)
  })

  it('still rejects top-level END after a trigger definition on the fallback runtime', () => {
    const { db } = openDatabase()
    hideNativeTransactionState(db)
    db.exec('CREATE TABLE notes (value TEXT)')

    expect(() =>
      db.exec(`
        CREATE TRIGGER notes_guard AFTER INSERT ON notes
        BEGIN
          SELECT 1;
        END;
        END;
      `)
    ).toThrowError(/use transaction\(\)/i)
    expect(db.isTransaction).toBe(false)
  })

  it('accepts a trigger named `end` on the fallback runtime', () => {
    const { db } = openDatabase()
    hideNativeTransactionState(db)
    db.exec(`
      CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL);
      CREATE TABLE audit (note TEXT NOT NULL);
      CREATE TRIGGER end AFTER INSERT ON items
      BEGIN
        INSERT INTO audit (note) VALUES (NEW.label);
      END;
    `)

    db.run('INSERT INTO items (label) VALUES (?)', 'named-end')
    expect(db.all('SELECT note FROM audit')).toEqual([{ note: 'named-end' }])
    expect(db.isTransaction).toBe(false)
  })

  it('accepts `NEW.end` inside a trigger body on the fallback runtime', () => {
    const { db } = openDatabase()
    hideNativeTransactionState(db)
    db.exec(`
      CREATE TABLE items (id INTEGER PRIMARY KEY, end TEXT NOT NULL);
      CREATE TABLE audit (note TEXT NOT NULL);
      CREATE TRIGGER items_end AFTER INSERT ON items
      BEGIN
        INSERT INTO audit (note) VALUES (NEW.end);
      END;
    `)

    db.run('INSERT INTO items (end) VALUES (?)', 'qualified-end')
    expect(db.all('SELECT note FROM audit')).toEqual([{ note: 'qualified-end' }])
    expect(db.isTransaction).toBe(false)
  })

  it('still rejects top-level END statements on the fallback runtime', () => {
    const { db } = openDatabase()
    hideNativeTransactionState(db)
    db.exec('CREATE TABLE notes (value TEXT)')

    expect(() => db.exec('END')).toThrowError(/use transaction\(\)/i)
    expect(() => db.exec('SELECT 1; END;')).toThrowError(/use transaction\(\)/i)
    expect(() =>
      db.exec(`
        CREATE TRIGGER notes_guard AFTER INSERT ON notes
        BEGIN
          SELECT 1;
        END;
        END;
      `)
    ).toThrowError(/use transaction\(\)/i)
    expect(db.isTransaction).toBe(false)
  })

  it('rolls back cleanly when a deferred foreign key fails at COMMIT', () => {
    const { db } = openDatabase()
    db.exec(`
      CREATE TABLE parents (id INTEGER PRIMARY KEY);
      CREATE TABLE children (
        id INTEGER PRIMARY KEY,
        parent_id INTEGER NOT NULL REFERENCES parents(id) DEFERRABLE INITIALLY DEFERRED
      );
    `)

    expect(() =>
      db.transaction(() => {
        db.run('INSERT INTO children (id, parent_id) VALUES (?, ?)', 1, 404)
      })
    ).toThrowError(/foreign key constraint failed/i)
    expect(db.isTransaction).toBe(false)
    expect(db.isOpen).toBe(true)
    expect(db.all('SELECT id FROM children')).toEqual([])

    db.transaction(() => {
      db.run('INSERT INTO parents (id) VALUES (?)', 404)
      db.run('INSERT INTO children (id, parent_id) VALUES (?, ?)', 1, 404)
    })
    expect(db.all('SELECT id FROM children')).toEqual([{ id: 1 }])
  })

  it('enforces foreign keys and clears cached statements before DDL', () => {
    const { db } = openDatabase()
    db.exec(`
      CREATE TABLE parent (id TEXT PRIMARY KEY);
      CREATE TABLE child (parent_id TEXT REFERENCES parent(id));
      CREATE TABLE notes (title TEXT);
    `)
    expect(() => db.run('INSERT INTO child (parent_id) VALUES (?)', 'missing')).toThrow()

    expect(db.all('SELECT title FROM notes')).toEqual([])
    expect(db.cachedStatementCount).toBeGreaterThan(0)
    db.exec('ALTER TABLE notes ADD COLUMN body TEXT')
    expect(db.cachedStatementCount).toBe(0)

    db.run('INSERT INTO notes (title, body) VALUES (?, ?)', 'hello', 'world')
    expect(db.get('SELECT title, body FROM notes')).toEqual({ title: 'hello', body: 'world' })
  })

  it('bounds the prepared statement cache', () => {
    const { db } = openDatabase()
    for (let index = 0; index < 300; index += 1) {
      db.prepare(`SELECT ${index} AS value`).get()
    }
    expect(db.cachedStatementCount).toBeLessThanOrEqual(256)
  })

  it('exports a consistent snapshot and restores it over the live database', () => {
    const { db, directory, path } = openDatabase()
    db.exec('CREATE TABLE events (id INTEGER PRIMARY KEY, name TEXT)')
    db.run('INSERT INTO events (name) VALUES (?)', 'before-backup')
    const backupPath = join(directory, 'nested', 'backup.sqlite')
    db.exportTo(backupPath)
    expect(existsSync(backupPath)).toBe(true)

    db.run('INSERT INTO events (name) VALUES (?)', 'after-backup')
    db.run('DELETE FROM events WHERE name = ?', 'before-backup')
    expect(db.all('SELECT name FROM events')).toHaveLength(1)

    db.importFrom(backupPath)
    expect(db.all<{ name: string }>('SELECT name FROM events')).toEqual([
      { name: 'before-backup' }
    ])
    expect(existsSync(path)).toBe(true)
  })

  it('rejects invalid backup files and preserves the live database', () => {
    const { db, directory } = openDatabase()
    db.exec('CREATE TABLE survivors (value TEXT)')
    db.run('INSERT INTO survivors (value) VALUES (?)', 'still-here')
    const fakeBackup = join(directory, 'broken.sqlite')
    writeFileSync(fakeBackup, 'this is not a sqlite database at all')
    expect(() => db.importFrom(fakeBackup)).toThrowError(/readable SQLite database|integrity/i)
    expect(db.all<{ value: string }>('SELECT value FROM survivors')).toEqual([
      { value: 'still-here' }
    ])
  })

  it('refuses to export over its own file and respects read-only handles', () => {
    const { db, path } = openDatabase()
    expect(() => db.exportTo(path)).toThrowError(/differ from the live database/i)
    const readOnly = new SyncDatabase(path, { readOnly: true })
    openDatabases.push(readOnly)
    expect(() => readOnly.exportTo(join(tmpdir(), 'jimo-test-nope.sqlite'))).toThrowError(
      /read-only database/i
    )
  })

  it('vacuum clears cached statements and reclaims free pages after bulk deletes', () => {
    const { db } = openDatabase()
    db.exec('CREATE TABLE blobs (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)')
    db.transaction(() => {
      for (let index = 0; index < 300; index += 1) {
        db.run('INSERT INTO blobs (payload) VALUES (?)', 'x'.repeat(1024))
      }
    })
    db.run('DELETE FROM blobs')
    db.get('SELECT count(*) AS total FROM blobs')
    expect(db.cachedStatementCount).toBeGreaterThan(0)
    expect(Number(db.pragmaValue('freelist_count'))).toBeGreaterThan(0)

    db.vacuum()

    expect(db.cachedStatementCount).toBe(0)
    expect(Number(db.pragmaValue('freelist_count'))).toBe(0)
    expect(db.all('SELECT id FROM blobs')).toEqual([])
  })

  it('vacuum rejects read-only handles and open transactions', () => {
    const { db, path } = openDatabase()
    const readOnly = new SyncDatabase(path, { readOnly: true })
    openDatabases.push(readOnly)
    expect(() => readOnly.vacuum()).toThrowError(/read-only database/i)

    db.transaction(() => {
      expect(() => db.vacuum()).toThrowError(/while a transaction is open/i)
    })
    expect(db.isTransaction).toBe(false)
  })

  it('vacuum maps SQLITE_BUSY/locked errors to an actionable STORAGE_ERROR', () => {
    const { db, path } = openDatabase()
    db.exec('CREATE TABLE notes (value TEXT)')
    db.exec('PRAGMA busy_timeout = 0')
    const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')
    const blocker = new sqlite.DatabaseSync(path)
    try {
      blocker.exec('BEGIN EXCLUSIVE')
      let caught: unknown
      try {
        db.vacuum()
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(JimoError)
      expect(caught).toMatchObject({
        code: 'STORAGE_ERROR',
        message: expect.stringContaining('数据库正被其他进程占用')
      })
    } finally {
      try {
        blocker.exec('ROLLBACK')
      } catch {
        // The blocker may not have an open transaction if BEGIN failed.
      }
      blocker.close()
    }
  })

  it('vacuum refuses with STORAGE_ERROR while another connection holds a WAL read snapshot', () => {
    const { db, path } = openDatabase()
    db.exec('CREATE TABLE notes (value TEXT)')
    db.exec('PRAGMA busy_timeout = 0')
    db.run('INSERT INTO notes (value) VALUES (?)', 'held-in-wal')
    const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')
    const reader = new sqlite.DatabaseSync(path)
    try {
      reader.exec('BEGIN')
      expect(reader.prepare('SELECT count(*) AS total FROM notes').get()).toEqual({ total: 1 })

      let caught: unknown
      try {
        db.vacuum()
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(JimoError)
      expect(caught).toMatchObject({
        code: 'STORAGE_ERROR',
        message: expect.stringContaining('数据库正被其他进程占用'),
        details: { checkpoint: expect.objectContaining({ busy: 1 }) }
      })
      reader.exec('COMMIT')
    } finally {
      reader.close()
    }

    expect(() => db.vacuum()).not.toThrow()
    expect(db.all('SELECT value FROM notes')).toEqual([{ value: 'held-in-wal' }])
  })

  it('invalidates the statement cache from prepare/run DDL entrances', () => {
    const { db } = openDatabase()
    db.exec('CREATE TABLE notes (title TEXT)')
    db.get('SELECT title FROM notes')
    expect(db.cachedStatementCount).toBe(1)

    db.prepare('ALTER TABLE notes ADD COLUMN body TEXT').run()
    expect(db.cachedStatementCount).toBe(0)

    db.get('SELECT title FROM notes')
    expect(db.cachedStatementCount).toBe(1)
    db.run('CREATE TABLE more (value TEXT)')
    expect(db.cachedStatementCount).toBe(0)

    db.get('SELECT value FROM more')
    expect(db.cachedStatementCount).toBe(1)
    db.run('DROP TABLE more')
    expect(db.cachedStatementCount).toBe(0)

    db.run('VACUUM')
    expect(db.cachedStatementCount).toBe(0)
    db.run("ATTACH DATABASE ':memory:' AS probe_db")
    expect(db.cachedStatementCount).toBe(0)
    db.run('DETACH DATABASE probe_db')
    expect(db.cachedStatementCount).toBe(0)
  })

  it('clears the cache when a deferred prepared DDL executes', () => {
    const { db } = openDatabase()
    db.exec('CREATE TABLE notes (title TEXT)')
    const ddl = db.prepare('ALTER TABLE notes ADD COLUMN body TEXT')
    db.get('SELECT title FROM notes')
    expect(db.cachedStatementCount).toBe(1)

    ddl.run()
    expect(db.cachedStatementCount).toBe(0)

    db.run('INSERT INTO notes (title, body) VALUES (?, ?)', 'hello', 'world')
    expect(db.get('SELECT title, body FROM notes')).toEqual({ title: 'hello', body: 'world' })
  })

  it('creates a WAL-merged snapshot from a live source connection', () => {
    const directory = createTempDirectory()
    const sourcePath = join(directory, 'wal-source.sqlite')
    const stagingPath = join(directory, 'wal-staging.sqlite')
    const source = new SyncDatabase(sourcePath)
    openDatabases.push(source)
    source.exec('PRAGMA wal_autocheckpoint = 0; CREATE TABLE events (name TEXT)')
    source.run('INSERT INTO events (name) VALUES (?)', 'wal-only')

    source.createSnapshotFrom(sourcePath, stagingPath)
    expect(existsSync(`${stagingPath}-wal`)).toBe(false)
    const staging = new SyncDatabase(stagingPath)
    openDatabases.push(staging)
    expect(staging.all<{ name: string }>('SELECT name FROM events')).toEqual([
      { name: 'wal-only' }
    ])
  })

  it('imports a live WAL source without copying unmerged main-file bytes', () => {
    const directory = createTempDirectory()
    const sourcePath = join(directory, 'live-wal.sqlite')
    const source = new SyncDatabase(sourcePath)
    openDatabases.push(source)
    source.exec('PRAGMA wal_autocheckpoint = 0; CREATE TABLE events (name TEXT)')
    source.run('INSERT INTO events (name) VALUES (?)', 'wal-row')

    const target = new SyncDatabase(join(directory, 'target.sqlite'))
    openDatabases.push(target)
    target.exec('CREATE TABLE old_data (value TEXT)')
    target.importFrom(sourcePath)
    expect(target.all<{ name: string }>('SELECT name FROM events')).toEqual([
      { name: 'wal-row' }
    ])
    expect(source.all('SELECT name FROM events')).toHaveLength(1)
  })

  it('restores the previous database when post-open initialization fails', () => {
    const { db: source, directory } = openDatabase('source.sqlite')
    source.exec('CREATE TABLE incoming (value TEXT)')
    source.run('INSERT INTO incoming (value) VALUES (?)', 'from-backup')

    const targetPath = join(directory, 'target.sqlite')
    const target = new SyncDatabase(targetPath)
    openDatabases.push(target)
    target.exec('CREATE TABLE survivors (value TEXT)')
    target.run('INSERT INTO survivors (value) VALUES (?)', 'keep-me')

    expect(() =>
      target.importFrom(join(directory, 'source.sqlite'), () => {
        throw new JimoError('STORAGE_ERROR', 'initialization failed after swap')
      })
    ).toThrowError(/initialization failed after swap/i)
    expect(target.all<{ value: string }>('SELECT value FROM survivors')).toEqual([
      { value: 'keep-me' }
    ])
    target.run('INSERT INTO survivors (value) VALUES (?)', 'still-writable')
    expect(target.all('SELECT value FROM survivors')).toHaveLength(2)
  })

  it('refuses to import while another connection holds a live transaction', () => {
    const { db, directory, path } = openDatabase('target.sqlite')
    db.exec('CREATE TABLE survivors (value TEXT)')
    db.run('INSERT INTO survivors (value) VALUES (?)', 'keep-me')
    const backupPath = join(directory, 'backup.sqlite')
    db.exportTo(backupPath)

    const other = new SyncDatabase(path)
    openDatabases.push(other)
    // Use the wrapper instead of raw BEGIN so this test also covers runtimes without isTransaction.
    other.transaction(() => {
      other.get('SELECT value FROM survivors')
      expect(() => db.importFrom(backupPath)).toThrowError(/another connection/i)
    })
    other.close()
    expect(db.all<{ value: string }>('SELECT value FROM survivors')).toEqual([
      { value: 'keep-me' }
    ])
  })

  it('requires the file to exist when requested and closes idempotently', () => {
    const directory = createTempDirectory()
    const missing = join(directory, 'missing.sqlite')
    expect(() => new SyncDatabase(missing, { fileMustExist: true })).toThrowError(/does not exist/i)
    const db = new SyncDatabase(missing)
    openDatabases.push(db)
    db.close()
    db.close()
    expect(db.isOpen).toBe(false)
    expect(() => db.get('SELECT 1')).toThrowError(/closed/i)
  })
})
