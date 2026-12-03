import { RegistryApiError, registryApiFileRequest, registryApiRequest } from './registryApi.js'
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_DESCRIPTION_MAX_LENGTH,
  FEEDBACK_MAX_FILES,
  FEEDBACK_PAGE_TITLE_MAX_LENGTH,
  FEEDBACK_PAGE_URL_MAX_LENGTH,
  FEEDBACK_SUGGESTION_MAX_LENGTH,
  modelFeedbackChannelStatus,
  modelFeedbackList,
  modelFeedbackPublish,
  modelFeedbackRead,
  modelFeedbackRecord,
  normalizeFeedbackUploadFile,
} from '../models/feedback.js'

const ACCEPTED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp'])
const SUBMIT_TIMEOUT_MS = 60000

function hasStringDetail(detail) {
  return (typeof detail === 'string' && detail.trim().length > 0)
    || (typeof detail?.message === 'string' && detail.message.trim().length > 0)
}

function wrapFeedbackError(error, fallback, overrides = {}, networkFallback = '') {
  if (error?.name === 'AbortError') throw error
  if (error instanceof RegistryApiError) {
    if (error.status === 401 || error.status === 403) throw error
    let message = error.message
    if (error.status === 0) {
      message = networkFallback || error.message || fallback
    } else if (!hasStringDetail(error.detail)) {
      message = overrides[error.status] || (error.status ? `${fallback}（${error.status}）` : fallback)
    }
    const wrapped = new RegistryApiError(message, error.status)
    if (error.detail !== undefined) wrapped.detail = error.detail
    if (typeof error.detail?.feedback_id === 'string') wrapped.existingFeedbackId = error.detail.feedback_id
    throw wrapped
  }
  throw new RegistryApiError(fallback)
}

export async function getFeedbackChannelStatus({ signal } = {}) {
  let payload
  try {
    payload = await registryApiRequest('/feedbacks/channel-status', { method: 'GET', signal })
  } catch (error) {
    wrapFeedbackError(error, '反馈通道状态查询失败', {
      503: '反馈通道服务暂不可用，请稍后重试',
    }, '无法连接反馈通道服务，请稍后重试')
  }
  try {
    return modelFeedbackChannelStatus(payload)
  } catch {
    throw new RegistryApiError('反馈通道状态响应格式无效，请重试', 200)
  }
}

export async function listFeedbacks({ limit = 50, offset = 0, signal } = {}) {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) })
  let payload
  try {
    payload = await registryApiRequest(`/feedbacks?${params.toString()}`, { method: 'GET', signal })
  } catch (error) {
    wrapFeedbackError(error, '反馈列表读取失败', {}, '无法连接意见反馈服务，请稍后重试')
  }
  try {
    return modelFeedbackList(payload)
  } catch {
    throw new RegistryApiError('反馈列表响应格式无效，请刷新重试', 200)
  }
}

export async function getFeedbackDetail(feedbackId, { signal } = {}) {
  if (typeof feedbackId !== 'string' || !feedbackId.trim()) {
    throw new RegistryApiError('反馈编号格式无效', 422)
  }
  let payload
  try {
    payload = await registryApiRequest(`/feedbacks/${encodeURIComponent(feedbackId.trim())}`, { method: 'GET', signal })
  } catch (error) {
    wrapFeedbackError(error, '反馈详情读取失败', {
      404: '反馈记录不存在或无权查看',
    }, '无法连接意见反馈服务，请稍后重试')
  }
  try {
    return modelFeedbackRecord(payload)
  } catch {
    throw new RegistryApiError('反馈详情响应格式无效，请刷新重试', 200)
  }
}

export async function submitFeedback({ pageUrl, pageTitle = null, category, description, suggestion = null, requestId = null, files = [] }) {
  const normalizedUrl = typeof pageUrl === 'string' ? pageUrl.trim() : ''
  if (!normalizedUrl || normalizedUrl.length > FEEDBACK_PAGE_URL_MAX_LENGTH) {
    throw new RegistryApiError(`来源页面地址须为 1–${FEEDBACK_PAGE_URL_MAX_LENGTH} 个字符`, 422)
  }
  const normalizedTitle = typeof pageTitle === 'string' ? pageTitle.trim() || null : null
  if (normalizedTitle && normalizedTitle.length > FEEDBACK_PAGE_TITLE_MAX_LENGTH) {
    throw new RegistryApiError(`页面标题不能超过 ${FEEDBACK_PAGE_TITLE_MAX_LENGTH} 个字符`, 422)
  }
  if (!Object.hasOwn(FEEDBACK_CATEGORIES, category)) {
    throw new RegistryApiError('请选择有效的反馈类别', 422)
  }
  const normalizedDescription = typeof description === 'string' ? description.trim() : ''
  if (!normalizedDescription || normalizedDescription.length > FEEDBACK_DESCRIPTION_MAX_LENGTH) {
    throw new RegistryApiError(`问题描述须为 1–${FEEDBACK_DESCRIPTION_MAX_LENGTH} 个字符`, 422)
  }
  const normalizedSuggestion = typeof suggestion === 'string' ? suggestion.trim() || null : null
  if (normalizedSuggestion && normalizedSuggestion.length > FEEDBACK_SUGGESTION_MAX_LENGTH) {
    throw new RegistryApiError(`建议方案不能超过 ${FEEDBACK_SUGGESTION_MAX_LENGTH} 个字符`, 422)
  }
  const normalizedRequestId = typeof requestId === 'string' ? requestId.trim() || null : null
  if (normalizedRequestId && normalizedRequestId.length > 128) {
    throw new RegistryApiError('幂等请求编号长度无效', 422)
  }
  if (!Array.isArray(files) || files.length > FEEDBACK_MAX_FILES) {
    throw new RegistryApiError(`最多上传 ${FEEDBACK_MAX_FILES} 张截图`, 422)
  }

  let preparedFiles
  try {
    preparedFiles = files.map((file, index) => normalizeFeedbackUploadFile(file, index))
  } catch (error) {
    throw new RegistryApiError(error.message, 422)
  }

  const requestInit = { method: 'POST', timeoutMs: SUBMIT_TIMEOUT_MS }
  if (!preparedFiles.length) {
    requestInit.headers = { 'Content-Type': 'application/json' }
    requestInit.body = JSON.stringify({
      page_url: normalizedUrl,
      page_title: normalizedTitle,
      category,
      description: normalizedDescription,
      suggestion: normalizedSuggestion,
      request_id: normalizedRequestId,
    })
  } else {
    const formData = new FormData()
    formData.append('page_url', normalizedUrl)
    if (normalizedTitle) formData.append('page_title', normalizedTitle)
    formData.append('category', category)
    formData.append('description', normalizedDescription)
    if (normalizedSuggestion) formData.append('suggestion', normalizedSuggestion)
    if (normalizedRequestId) formData.append('request_id', normalizedRequestId)
    for (const item of preparedFiles) {
      formData.append('files', item.file, item.uploadName)
    }
    requestInit.body = formData
  }

  let payload
  try {
    payload = await registryApiRequest('/feedbacks', requestInit)
  } catch (error) {
    wrapFeedbackError(error, '提交反馈失败', {
      409: '当前不可重复提交反馈，请刷新通道状态后核对',
      413: '上传截图超出大小限制',
      415: '仅支持 png、jpg、jpeg、webp 格式截图',
      422: '反馈内容或附件格式不符合要求，请检查后重试',
      429: '提交过于频繁，请稍后重试',
      503: '反馈服务暂不可用，请稍后重试',
    }, '连接中断，反馈提交结果未确认，请刷新反馈列表核对后再试')
  }
  try {
    return modelFeedbackPublish(payload)
  } catch {
    throw new RegistryApiError('反馈已提交，但返回数据格式无效，请刷新列表确认', 200)
  }
}

export async function markFeedbackRead(feedbackId) {
  if (typeof feedbackId !== 'string' || !feedbackId.trim()) {
    throw new RegistryApiError('反馈编号格式无效', 422)
  }
  const normalizedId = feedbackId.trim()
  let payload
  try {
    payload = await registryApiRequest(`/feedbacks/${encodeURIComponent(normalizedId)}/read`, { method: 'POST' })
  } catch (error) {
    wrapFeedbackError(error, '标记已读失败', {
      404: '反馈记录不存在或无权操作',
      409: '反馈尚未收到处理结果，暂不可标记已读',
    }, '无法连接意见反馈服务，标记已读失败')
  }
  try {
    return modelFeedbackRead(payload, normalizedId)
  } catch {
    throw new RegistryApiError('标记已读响应格式无效，请刷新重试', 200)
  }
}

export async function getFeedbackFileBlob(feedbackId, fileId, { signal } = {}) {
  if (typeof feedbackId !== 'string' || !feedbackId.trim() || typeof fileId !== 'string' || !fileId.trim()) {
    throw new RegistryApiError('反馈截图标识无效', 422)
  }
  let resource
  try {
    resource = await registryApiFileRequest(
      `/resource/feedbacks/${encodeURIComponent(feedbackId.trim())}/files/${encodeURIComponent(fileId.trim())}`,
      { method: 'GET', signal },
    )
  } catch (error) {
    wrapFeedbackError(error, '截图读取失败', {
      404: '截图不存在或无权查看',
      409: '截图本地副本校验失败，暂无法查看',
    }, '无法连接反馈截图资源服务，请重试')
  }
  const contentType = resource.blob?.type?.split(';')[0].trim().toLowerCase() || ''
  if (!ACCEPTED_IMAGE_MIME.has(contentType)) {
    throw new RegistryApiError('反馈截图响应类型不受支持', 200)
  }
  return resource.blob
}
