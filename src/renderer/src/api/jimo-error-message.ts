import { JimoError } from '@shared/errors/jimo-error'

/** Maps stable backend error codes to concise actions the operator can understand. */
export function readableJimoErrorMessage(error: unknown): string {
  if (error instanceof JimoError) {
    switch (error.code) {
      case 'VERSION_CONFLICT':
        return '记录已被其他操作更新，请刷新后重试'
      case 'UNIQUE_VIOLATION':
        return '唯一字段值冲突：该值已存在'
      case 'RELATION_RESTRICTED':
        return '存在关联引用或依赖，无法执行该操作'
      case 'UNAUTHORIZED_LAN':
        return '局域网访问口令无效或已更改'
      case 'INVALID_PAYLOAD':
      case 'INVALID_SCHEMA':
      case 'INVALID_QUERY':
        return error.message
      case 'NOT_FOUND':
        return '数据不存在或已被删除'
      case 'STORAGE_ERROR':
        return error.message
          ? `本地服务或存储异常：${error.message}`
          : '本地存储操作失败，请检查数据目录权限'
      default:
        return error.message
    }
  }
  return error instanceof Error ? error.message : String(error)
}
