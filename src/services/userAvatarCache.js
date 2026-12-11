export const USER_AVATAR_STORAGE_KEY = 'user_avatar'

const MAX_PERSISTED_DATA_URL_LENGTH = 1024 * 1024
const AVATAR_FILENAME_PATTERN = /^[a-f0-9]{32}\.webp$/
const PERSISTED_DATA_URL_PATTERN = /^data:image\/(?:webp|png|jpeg|gif);base64,[A-Za-z0-9+/=]+$/

export function isAvatarFilename(filename) {
  return typeof filename === 'string' && AVATAR_FILENAME_PATTERN.test(filename)
}

export function isPersistedAvatarDataUrl(value) {
  return (
    typeof value === 'string' &&
    value.length <= MAX_PERSISTED_DATA_URL_LENGTH &&
    PERSISTED_DATA_URL_PATTERN.test(value)
  )
}

function normalizeUserid(userid) {
  return typeof userid === 'string' && userid.trim() ? userid.trim() : ''
}

function resolveStorage(storage) {
  if (storage !== undefined) {
    return storage || null
  }
  try {
    return globalThis.window?.localStorage ?? globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/**
 * 只读读取统一入口持久化的同源 `localStorage['user_avatar']` 缓存。
 * 校验用户标识、头像文件名格式、安全图片 Data URL 与更新时间戳；任意异常返回 null。
 */
export function readPersistedUserAvatar(userid, { storage, avatarUrl } = {}) {
  const normalizedUserid = normalizeUserid(userid)
  if (!normalizedUserid) {
    return null
  }

  const targetStorage = resolveStorage(storage)
  if (!targetStorage || typeof targetStorage.getItem !== 'function') {
    return null
  }

  try {
    const raw = targetStorage.getItem(USER_AVATAR_STORAGE_KEY)
    if (typeof raw !== 'string' || !raw) {
      return null
    }

    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    if (parsed.userid !== normalizedUserid) {
      return null
    }
    if (!isAvatarFilename(parsed.avatar_url)) {
      return null
    }
    if (!isPersistedAvatarDataUrl(parsed.data_url)) {
      return null
    }
    if (!Number.isFinite(parsed.updated_at) || parsed.updated_at <= 0) {
      return null
    }
    if (avatarUrl !== undefined && parsed.avatar_url !== avatarUrl) {
      return null
    }

    return {
      userid: parsed.userid,
      avatar_url: parsed.avatar_url,
      data_url: parsed.data_url,
      updated_at: parsed.updated_at,
    }
  } catch {
    return null
  }
}
