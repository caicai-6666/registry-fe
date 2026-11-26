import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { fetchPendingIngestionReviews, submitIngestionDecision, regenerateIngestionRecommendations } from '../services/ingestionReviewApi.js'
import { fetchPendingDeletionReviews, submitDeletionDecision } from '../services/deletionReviewApi.js'
import { attachDeletionResources, createDeletionDecision } from '../models/deletionReview.js'
import { fetchCatalog } from '../services/catalogApi.js'
import { createIngestionDecision } from '../models/ingestionReview.js'
import { getAccessToken } from '../services/registryApi.js'
import { passportOptions } from '../models/passportSelection.js'

export function useReviewApplications(active, kind = 'ingestion') {
  const records = shallowRef([]), catalog = shallowRef([]), options = shallowRef([])
  const applications = computed(() => kind === 'deletion' ? attachDeletionResources(records.value, catalog.value) : records.value)
  const fetchPending = kind === 'deletion' ? fetchPendingDeletionReviews : fetchPendingIngestionReviews
  const sendDecision = kind === 'deletion' ? submitDeletionDecision : submitIngestionDecision
  const createDecision = kind === 'deletion' ? createDeletionDecision : createIngestionDecision
  const loading = ref(false), loaded = ref(false), error = ref(''), passportError = ref(''), catalogRefreshing = ref(false)
  const decisions = reactive({})
  const recommendations = reactive({})
  const recommending = computed(() => Object.values(recommendations).some(item => item.pending))
  let request = null, catalogRequest = null, disposed = false, initialized = false, cachedToken = getAccessToken()
  function stop() { request?.abort(); request = null; catalogRequest?.abort(); catalogRequest = null; loading.value = false; catalogRefreshing.value = false }
  function syncCredential() {
    const token = getAccessToken()
    if (token === cachedToken) return
    stop(); cachedToken = token; initialized = false
    records.value = []; catalog.value = []; options.value = []; loaded.value = false
    error.value = ''; passportError.value = ''
    Object.keys(decisions).forEach(id => delete decisions[id])
    Object.keys(recommendations).forEach(id => delete recommendations[id])
  }
  async function refreshCatalog() {
    syncCredential()
    if (!active.value || document.visibilityState === 'hidden' || disposed || catalogRequest || request) return
    const current = new AbortController(), token = cachedToken
    catalogRequest = current; catalogRefreshing.value = true; passportError.value = ''
    try {
      const rows = await fetchCatalog({ signal: current.signal })
      if (getAccessToken() !== token) { syncCredential(); return }
      if (catalogRequest !== current) return
      catalog.value = rows; options.value = passportOptions(rows.flatMap(row => row.passport || []))
    } catch (cause) {
      if (getAccessToken() === token && catalogRequest === current && cause.name !== 'AbortError') passportError.value = cause.message || '文件目录加载失败'
    } finally {
      if (catalogRequest === current) { catalogRequest = null; catalogRefreshing.value = false }
    }
  }
  async function load() {
    syncCredential()
    if (!active.value || document.visibilityState === 'hidden' || request || recommending.value || Object.values(decisions).some(item => item.pending)) return null
    const current = new AbortController(), token = cachedToken
    request = current; loading.value = true; error.value = ''; passportError.value = ''
    let pendingError = '', pendingStatus = 0, catalogLoadError = '', catalogStatus = 0
    await Promise.all([
      fetchPending({ signal: current.signal }).then(rows => {
        if (request === current && getAccessToken() === token) {
          records.value = rows; loaded.value = true
          Object.keys(recommendations).forEach(id => { delete recommendations[id] })
        }
      }).catch(cause => {
        if (request === current && getAccessToken() === token && cause.name !== 'AbortError') {
          pendingError = cause.message || '申请列表加载失败，请重试'
          pendingStatus = cause.status ?? 0
          error.value = pendingError
        }
      }),
      fetchCatalog({ signal: current.signal }).then(rows => {
        if (request === current && getAccessToken() === token) { catalog.value = rows; options.value = passportOptions(rows.flatMap(row => row.passport || [])) }
      }).catch(cause => {
        if (request === current && getAccessToken() === token && cause.name !== 'AbortError') {
          catalogLoadError = cause.message || '文件目录加载失败'
          catalogStatus = cause.status ?? 0
          passportError.value = catalogLoadError
        }
      }),
    ])
    if (getAccessToken() !== token) { syncCredential(); return null }
    if (request !== current) return null
    initialized = initialized || (loaded.value && !error.value && !passportError.value)
    request = null; loading.value = false
    if (pendingError) return { ok: false, error: pendingError, status: pendingStatus }
    if (catalogLoadError) return { ok: false, error: catalogLoadError, status: catalogStatus }
    return { ok: true }
  }
  async function regenerateRecommendations(id) {
    if (getAccessToken() !== cachedToken) { syncCredential(); void load(); return null }
    if (kind !== 'ingestion' || !active.value || request || disposed || recommendations[id]?.pending || recommendations[id]?.needsRefresh || decisions[id]?.body || !records.value.some(row => row.id === id)) return null
    const token = cachedToken
    const operation = reactive({ pending: true, startedAt: Date.now(), error: '', completed: false, needsRefresh: false })
    recommendations[id] = operation
    const isCurrent = () => !disposed && cachedToken === token && getAccessToken() === token && recommendations[id] === operation
    try {
      const result = await regenerateIngestionRecommendations(id)
      if (!isCurrent() || decisions[id]?.body) return null
      // 只更新对应申请的建议；不触碰表单草稿，也不重新插入已审核的申请。
      records.value = records.value.map(row => row.id === id ? Object.freeze({ ...row, passportRecommendations: result.passportRecommendations }) : row)
      operation.completed = true
      return { ok: true, count: result.passportRecommendations.length, id }
    } catch (cause) {
      if (!isCurrent() || decisions[id]?.body) return null
      operation.needsRefresh = [0, 200, 404, 409].includes(cause.status) || cause.status >= 500
      let message = cause.message || '通行证建议生成失败，请稍后重试。'
      if (cause.status === 0 || cause.status === 200 || cause.status >= 500) message += ' 请求结果尚未确认，后台可能仍在生成或已保存；请先刷新申请列表核实。'
      else if (operation.needsRefresh) message += ' 请刷新申请列表核实当前状态。'
      operation.error = message
      return { ok: false, error: message, status: cause.status ?? 0, needsRefresh: operation.needsRefresh, id }
    } finally {
      if (isCurrent()) operation.pending = false
    }
  }
  async function submit(id, input) {
    if (getAccessToken() !== cachedToken) { syncCredential(); void load(); return null }
    if (decisions[id]?.pending || Object.values(decisions).some(item => item.pending)) return null
    const body = decisions[id]?.body || createDecision(input.approved, input.note, input.passport, input.file_level, input.generate_new_passport)
    const token = cachedToken
    stop()
    decisions[id] = { pending: true, body }
    try {
      const result = await sendDecision(id, body)
      if (kind === 'deletion' && result.resourceId !== records.value.find(row => row.id === id)?.resourceId) throw new Error('删除审核结果与申请资源不一致')
      if (disposed || cachedToken !== token || getAccessToken() !== token) return null
      records.value = records.value.filter(row => row.id !== id)
      delete decisions[id]
      delete recommendations[id]
      return { ok: true, approved: body.approved }
    } catch (cause) {
      if (disposed || cachedToken !== token || getAccessToken() !== token) return null
      // 超时及服务失败可能发生在决定已落库之后，重试必须保留原始请求。
      const uncertain = !cause.status || cause.status >= 500
      const message = cause.message || '审核提交失败，请重试'
      decisions[id] = { pending: false, body: uncertain ? body : null }
      return { ok: false, error: message, status: cause.status ?? 0, uncertain }
    }
  }
  function sync() {
    syncCredential()
    if (!active.value || document.visibilityState === 'hidden') stop()
    else if (!initialized) void load()
  }
  watch(active, sync)
  onMounted(() => { document.addEventListener('visibilitychange', sync); sync() })
  onBeforeUnmount(() => { disposed = true; stop(); document.removeEventListener('visibilitychange', sync) })
  return { applications, options, loading, loaded, error, passportError, catalogRefreshing, decisions, recommendations, recommending, load, refreshCatalog, submit, regenerateRecommendations }
}
