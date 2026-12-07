import type { CatalogTable, TrashRecordItem, TrashTableItem } from '@shared/catalog/catalog-types'
import { JimoError } from '@shared/errors/jimo-error'
import { quoteSqliteIdentifier, toPhysicalTableName } from '@shared/identifiers/sql-identifier-guard'
import type { SyncDatabase, SyncDatabaseValue } from '../sqlite/sync-database'
import type { CatalogStore } from './catalog-store'
import { decodeRowFieldValues, getRelationConfig } from './field-value-codec'
import type { RecordMutationGateway } from './record-mutation-gateway'

type Row = Record<string, SyncDatabaseValue>

/** Trash listing plus irreversible purge operations. */
export class TrashPurgeService {
  constructor(
    private readonly db: SyncDatabase,
    private readonly catalog: CatalogStore,
    private readonly records: RecordMutationGateway
  ) {}

  listTrashTables(baseId: string): TrashTableItem[] {
    return this.catalog
      .listTables(baseId, { includeDeleted: true })
      .filter((table) => table.deletedAt !== null)
      .sort((left, right) => (right.deletedAt ?? '').localeCompare(left.deletedAt ?? ''))
      .map((table) => ({
        tableId: table.tableId,
        baseId: table.baseId,
        displayName: table.displayName,
        deletedAt: table.deletedAt as string
      }))
  }

  listTrashRecords(baseId: string, tableId?: string): TrashRecordItem[] {
    this.catalog.getBase(baseId)
    const tables: CatalogTable[] =
      tableId === undefined
        ? this.catalog.listTables(baseId, { includeDeleted: true })
        : [this.catalog.getTable(baseId, tableId, { includeDeleted: true })]
    const items: TrashRecordItem[] = []
    for (const table of tables) {
      const fields = this.catalog.listFields(table.tableId)
      const rows = this.db.all<Row>(
        `SELECT * FROM ${quoteSqliteIdentifier(toPhysicalTableName(table.tableId))}
         WHERE "_deleted_at" IS NOT NULL
         ORDER BY "_deleted_at" DESC, "_id" ASC`
      )
      for (const row of rows) {
        items.push({
          recordId: String(row._id),
          baseId,
          tableId: table.tableId,
          tableDisplayName: table.displayName,
          version: Number(row._version),
          fields: decodeRowFieldValues(fields, row),
          deletedAt: String(row._deleted_at)
        })
      }
    }
    return items.sort((left, right) => right.deletedAt.localeCompare(left.deletedAt))
  }

  purgeRecord(baseId: string, tableId: string, recordId: string): void {
    this.records.purgeRecord(baseId, tableId, recordId)
  }

  emptyBaseTrash(baseId: string): { purgedTables: number; purgedRecords: number } {
    this.catalog.getBase(baseId)
    let purgedTables = 0
    let purgedRecords = 0
    this.db.transaction(() => {
      const deletedTables = this.catalog
        .listTables(baseId, { includeDeleted: true })
        .filter((table) => table.deletedAt !== null)
      for (const table of this.orderDeletedTablesForPurge(deletedTables)) {
        this.catalog.purgeTable(baseId, table.tableId)
        purgedTables += 1
      }
      for (const table of this.catalog.listTables(baseId)) {
        const rows = this.db.all<{ _id: string }>(
          `SELECT "_id" FROM ${quoteSqliteIdentifier(toPhysicalTableName(table.tableId))}
           WHERE "_deleted_at" IS NOT NULL ORDER BY "_id" ASC`
        )
        for (const row of rows) {
          this.records.purgeRecord(baseId, table.tableId, row._id)
          purgedRecords += 1
        }
      }
    })
    return { purgedTables, purgedRecords }
  }

  /**
   * Purges relation source tables before their targets. `purgeTable` rejects inbound
   * dependencies, so trashed tables whose targets were also trashed need dependency order.
   */
  private orderDeletedTablesForPurge(tables: CatalogTable[]): CatalogTable[] {
    if (tables.length <= 1) {
      return tables
    }
    const byId = new Map(tables.map((table) => [table.tableId, table]))
    const edges = new Map<string, Set<string>>(tables.map((table) => [table.tableId, new Set()]))
    const indegree = new Map<string, number>(tables.map((table) => [table.tableId, 0]))
    for (const table of tables) {
      const outgoing = edges.get(table.tableId)
      if (!outgoing) {
        continue
      }
      for (const field of this.catalog.listFields(table.tableId)) {
        const config = getRelationConfig(field)
        if (!config || config.targetTableId === table.tableId) {
          continue
        }
        if (!byId.has(config.targetTableId) || outgoing.has(config.targetTableId)) {
          continue
        }
        outgoing.add(config.targetTableId)
        indegree.set(config.targetTableId, (indegree.get(config.targetTableId) ?? 0) + 1)
      }
    }
    const queue = tables
      .filter((table) => (indegree.get(table.tableId) ?? 0) === 0)
      .sort((left, right) => left.displayOrder - right.displayOrder)
    const ordered: CatalogTable[] = []
    while (queue.length > 0) {
      const next = queue.shift() as CatalogTable
      ordered.push(next)
      for (const targetId of edges.get(next.tableId) ?? []) {
        const remaining = (indegree.get(targetId) ?? 0) - 1
        indegree.set(targetId, remaining)
        if (remaining === 0) {
          const target = byId.get(targetId)
          if (target) {
            queue.push(target)
            queue.sort((left, right) => left.displayOrder - right.displayOrder)
          }
        }
      }
    }
    if (ordered.length !== tables.length) {
      throw new JimoError(
        'RELATION_RESTRICTED',
        'Trashed tables contain a cyclic relation and cannot be purged automatically'
      )
    }
    return ordered
  }
}
