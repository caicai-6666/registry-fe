<script setup>
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, reactive, ref, watch } from 'vue'
import CenteredLoading from './CenteredLoading.vue'
import EmptyState from './EmptyState.vue'
import {
  FEEDBACK_ACCEPT,
  FEEDBACK_CATEGORIES,
  FEEDBACK_DESCRIPTION_MAX_LENGTH,
  FEEDBACK_MAX_FILES,
  FEEDBACK_RESULT_LABELS,
  FEEDBACK_SUGGESTION_MAX_LENGTH,
  createFeedbackFileCache,
  formatFeedbackFileSize,
  normalizeFeedbackUploadFile,
} from '../models/feedback.js'
import { formatReviewTime } from '../models/reviewHistory.js'
import { clipboardFiles } from '../services/clipboardFiles.js'
import { getFeedbackChannelStatus, getFeedbackFileBlob, listFeedbacks, markFeedbackRead, submitFeedback } from '../services/feedbackApi.js'
import { getAccessToken } from '../services/registryApi.js'

defineOptions({ name: 'FeedbackPanel' })

const props = defineProps({
  open: Boolean,
  active: Boolean,
  pageContext: { type: Object, default: () => ({ pageUrl: '/', pageTitle: '注册中心' }) },
})
const emit = defineEmits(['unread-count-change', 'total-change', 'loading-change', 'toast'])

const PAGE_LIMIT = 50
const items = ref([])
const total = ref(0)
const unreadCount = ref(0)
const selectedId = ref('')
const loading = ref(false)
const loadingMore = ref(false)
const listError = ref('')
const loaded = ref(false)

const channelStatus = ref(null)
const channelLoading = ref(false)
const channelError = ref('')

const composing = ref(false)
const unifiedLoading = computed(() => loading.value && !composing.value)
const draftCategory = ref('bug')
const draftDescription = ref('')
const draftSuggestion = ref('')
const draftFiles = ref([])
const draftError = ref('')
const submitting = ref(false)
const confirming = ref(false)
const draftRequestId = ref('')
const fileInput = ref(null)
let confirmationTimer

const readRetryBusy = ref(false)
const inFlightReadIds = new Set()

const fileCache = createFeedbackFileCache({ maxEntries: 30, maxBytes: 50 * 1024 * 1024 })
const fileUrls = reactive({})
const fileLoading = reactive({})
const fileErrors = reactive({})
const fileControllers = new Map()
const lightboxFile = ref(null)

const listElement = ref(null)
let savedScrollTop = 0
let disposed = false
let listController = null
let channelController = null
let cachedToken = getAccessToken()

const isAuthStatus = status => status === 401 || status === 403
const selected = computed(() => items.value.find(item => item.feedbackId === selectedId.value) || null)
const hasMore = computed(() => items.value.length < total.value)
const descriptionLength = computed(() => draftDescription.value.trim().length)
const suggestionLength = computed(() => draftSuggestion.value.trim().length)
const canSubmitForm = computed(() => (
  !submitting.value
  && Boolean(channelStatus.value?.enabled)
  && !channelStatus.value?.hasSubmitted
  && descriptionLength.value > 0
  && descriptionLength.value <= FEEDBACK_DESCRIPTION_MAX_LENGTH
  && suggestionLength.value <= FEEDBACK_SUGGESTION_MAX_LENGTH
))
const channelAction = computed(() => {
  if (channelLoading.value) {
    return { key: 'loading', label: '正在确认反馈通道', title: '正在确认反馈通道', disabled: true, tone: 'loading', action: null }
  }
  if (channelError.value) {
    return { key: 'error', label: '通道查询失败 · 点击重试', title: channelError.value, disabled: false, tone: 'error', action: () => void retryChannelStatus() }
  }
  if (channelStatus.value?.enabled && !channelStatus.value?.hasSubmitted) {
    return { key: 'compose', label: '＋ 发起反馈', title: '发起意见反馈', disabled: submitting.value, tone: 'primary', action: startComposing }
  }
  if (channelStatus.value?.enabled && channelStatus.value?.hasSubmitted) {
    const canLocate = Boolean(channelStatus.value.feedbackId && items.value.some(item => item.feedbackId === channelStatus.value.feedbackId))
    return canLocate
      ? { key: 'submitted-link', label: '本批次已提交 · 查看', title: '查看本批次已提交反馈', disabled: false, tone: 'submitted', action: locateSubmittedFeedback }
      : { key: 'submitted', label: '当前批次已提交反馈', title: '当前批次已提交反馈', disabled: true, tone: 'submitted', action: null }
  }
  return { key: 'closed', label: '当前反馈通道未开启', title: '当前反馈通道未开启', disabled: true, tone: 'closed', action: null }
})

watch(total, value => emit('total-change', value), { immediate: true })
watch(unreadCount, value => emit('unread-count-change', value), { immediate: true })
watch(loading, value => emit('loading-change', value), { immediate: true })

function feedbackKey(feedbackId, fileId) {
  return `${feedbackId}:${fileId}`
}

function abortBackgroundLoads() {
  listController?.abort()
  listController = null
  channelController?.abort()
  channelController = null
  loading.value = false
  loadingMore.value = false
  channelLoading.value = false
  for (const controller of fileControllers.values()) controller.abort()
  fileControllers.clear()
  for (const key of Object.keys(fileLoading)) fileLoading[key] = false
}

function revokeScreenshotUrls() {
  for (const key of Object.keys(fileUrls)) {
    URL.revokeObjectURL(fileUrls[key])
    delete fileUrls[key]
  }
}

function revokeDraftPreviews() {
  for (const item of draftFiles.value) URL.revokeObjectURL(item.previewUrl)
}

function resetDraftRequestId() {
  draftRequestId.value = ''
  confirming.value = false
}

function syncCredential() {
  const token = getAccessToken()
  if (token === cachedToken) return
  cachedToken = token
  abortBackgroundLoads()
  revokeScreenshotUrls()
  fileCache.clear()
  for (const key of Object.keys(fileErrors)) delete fileErrors[key]
  inFlightReadIds.clear()
  readRetryBusy.value = false
  items.value = []
  total.value = 0
  unreadCount.value = 0
  selectedId.value = ''
  loaded.value = false
  listError.value = ''
  channelStatus.value = null
  channelError.value = ''
  revokeDraftPreviews()
  draftFiles.value = []
  draftCategory.value = 'bug'
  draftDescription.value = ''
  draftSuggestion.value = ''
  draftError.value = ''
  composing.value = false
  submitting.value = false
  lightboxFile.value = null
  resetDraftRequestId()
}

watch(confirming, value => {
  window.clearTimeout(confirmationTimer)
  if (value) confirmationTimer = window.setTimeout(() => { confirming.value = false }, 3000)
}, { flush: 'sync' })

watch([draftCategory, draftDescription, draftSuggestion], resetDraftRequestId, { flush: 'sync' })

async function loadChannelStatus() {
  syncCredential()
  channelController?.abort()
  const controller = new AbortController()
  const token = cachedToken
  channelController = controller
  channelLoading.value = true
  channelError.value = ''
  try {
    const status = await getFeedbackChannelStatus({ signal: controller.signal })
    if (getAccessToken() !== token) { syncCredential(); return null }
    if (disposed || channelController !== controller) return null
    channelStatus.value = status
    return { ok: true }
  } catch (error) {
    if (getAccessToken() !== token) { syncCredential(); return null }
    if (disposed || channelController !== controller || error?.name === 'AbortError') return null
    const message = error?.message || '反馈通道状态查询失败'
    channelError.value = message
    return { ok: false, error: message, status: error?.status ?? 0 }
  } finally {
    if (!disposed && channelController === controller) {
      channelLoading.value = false
      channelController = null
    }
  }
}

async function retryChannelStatus() {
  const result = await loadChannelStatus()
  if (!result || !props.open || !props.active) return
  if (result.ok) emit('toast', { message: '反馈通道状态已更新', tone: 'success' })
  else if (!isAuthStatus(result.status)) emit('toast', { message: result.error, tone: 'error' })
}

async function loadList({ reset = true } = {}) {
  syncCredential()
  if (reset) {
    listController?.abort()
    loadingMore.value = false
    loading.value = true
  } else {
    if (loading.value || loadingMore.value || !hasMore.value) return null
    loadingMore.value = true
  }
  const controller = new AbortController()
  const token = cachedToken
  listController = controller
  listError.value = ''
  const offset = reset ? 0 : items.value.length
  try {
    const result = await listFeedbacks({ limit: PAGE_LIMIT, offset, signal: controller.signal })
    if (getAccessToken() !== token) { syncCredential(); return null }
    if (disposed || listController !== controller) return null
    total.value = result.total
    unreadCount.value = result.unreadCount
    if (reset) {
      items.value = result.items
      if (!items.value.some(item => item.feedbackId === selectedId.value)) {
        selectedId.value = items.value[0]?.feedbackId || ''
      }
    } else {
      const existingIds = new Set(items.value.map(item => item.feedbackId))
      const appended = result.items.filter(item => !existingIds.has(item.feedbackId))
      items.value = [...items.value, ...appended]
    }
    loaded.value = true
    return { ok: true }
  } catch (error) {
    if (getAccessToken() !== token) { syncCredential(); return null }
    if (disposed || listController !== controller || error?.name === 'AbortError') return null
    const message = error?.message || '反馈列表读取失败，请重试'
    listError.value = message
    return { ok: false, error: message, status: error?.status ?? 0 }
  } finally {
    if (!disposed && listController === controller) {
      loading.value = false
      loadingMore.value = false
      listController = null
    }
  }
}

async function loadMore() {
  const result = await loadList({ reset: false })
  if (!result || !props.open || !props.active) return
  if (!result.ok && !isAuthStatus(result.status)) {
    emit('toast', { message: result.error, tone: 'error' })
  }
}

async function refresh() {
  syncCredential()
  const [listResult, channelResult] = await Promise.all([loadList({ reset: true }), loadChannelStatus()])
  if (!listResult && !channelResult) return null
  if (listResult && !listResult.ok) return listResult
  if (channelResult && !channelResult.ok) return channelResult
  return { ok: true }
}

async function ensureScreenshotLoaded(feedbackId, fileId, { force = false } = {}) {
  const key = feedbackKey(feedbackId, fileId)
  if (!force && (fileUrls[key] || fileLoading[key])) return
  if (force) {
    fileCache.remove(key)
    if (fileUrls[key]) {
      URL.revokeObjectURL(fileUrls[key])
      delete fileUrls[key]
    }
  }
  const cached = fileCache.get(key)
  if (cached) {
    fileUrls[key] = URL.createObjectURL(cached)
    delete fileErrors[key]
    return
  }
  fileControllers.get(key)?.abort()
  const controller = new AbortController()
  const token = cachedToken
  fileControllers.set(key, controller)
  fileLoading[key] = true
  delete fileErrors[key]
  try {
    const blob = await getFeedbackFileBlob(feedbackId, fileId, { signal: controller.signal })
    if (getAccessToken() !== token) { syncCredential(); return }
    if (disposed || fileControllers.get(key) !== controller) return
    fileCache.set(key, blob)
    fileUrls[key] = URL.createObjectURL(blob)
  } catch (error) {
    if (getAccessToken() !== token) { syncCredential(); return }
    if (!disposed && fileControllers.get(key) === controller && error?.name !== 'AbortError') {
      const message = error?.message || '截图加载失败'
      fileErrors[key] = message
      if (force && props.open && props.active && !isAuthStatus(error?.status)) {
        emit('toast', { message, tone: 'error' })
      }
    }
  } finally {
    if (fileControllers.get(key) === controller) {
      fileControllers.delete(key)
      fileLoading[key] = false
    }
  }
}

async function markFeedbackReadById(feedbackId, { manual = false } = {}) {
  if (!feedbackId || inFlightReadIds.has(feedbackId)) return
  const token = cachedToken
  inFlightReadIds.add(feedbackId)
  if (manual) readRetryBusy.value = true
  try {
    const result = await markFeedbackRead(feedbackId)
    if (getAccessToken() !== token) { syncCredential(); return }
    if (disposed) return
    const target = items.value.find(item => item.feedbackId === feedbackId)
    if (target) {
      if (target.isUnread && !result.isUnread) {
        unreadCount.value = Math.max(0, unreadCount.value - 1)
      }
      target.resultReadAt = result.resultReadAt
      target.isUnread = result.isUnread
    }
    if (manual && props.open && props.active) {
      emit('toast', { message: '已标记为已读', tone: 'success' })
    }
  } catch (error) {
    if (getAccessToken() !== token) { syncCredential(); return }
    if (!disposed && error?.name !== 'AbortError') {
      const message = error?.message || '标记已读失败，请重试'
      if (manual && props.open && props.active && !isAuthStatus(error?.status)) {
        emit('toast', { message, tone: 'error' })
      }
    }
  } finally {
    inFlightReadIds.delete(feedbackId)
    if (manual) readRetryBusy.value = false
  }
}

function maybeAutoMarkRead() {
  if (!props.open || !props.active || composing.value) return
  const current = selected.value
  if (current?.isUnread) void markFeedbackReadById(current.feedbackId)
}

watch([() => props.open, () => props.active, composing, selected], () => {
  maybeAutoMarkRead()
  if (props.open && props.active && !composing.value && selected.value?.files?.length) {
    for (const file of selected.value.files) {
      void ensureScreenshotLoaded(selected.value.feedbackId, file.fileId)
    }
  }
}, { flush: 'post' })

watch(() => props.open, open => {
  if (!open) {
    confirming.value = false
    window.clearTimeout(confirmationTimer)
    lightboxFile.value = null
    abortBackgroundLoads()
  } else {
    syncCredential()
    if (props.active && !loaded.value && !loading.value) void refresh()
  }
})

function selectFeedback(item) {
  confirming.value = false
  lightboxFile.value = null
  composing.value = false
  selectedId.value = item.feedbackId
}

function locateSubmittedFeedback() {
  const targetId = channelStatus.value?.feedbackId
  if (!targetId) return
  const existing = items.value.find(item => item.feedbackId === targetId)
  if (existing) selectFeedback(existing)
}

function startComposing() {
  if (!channelStatus.value?.enabled || channelStatus.value?.hasSubmitted) return
  confirming.value = false
  lightboxFile.value = null
  draftError.value = ''
  composing.value = true
}

function cancelComposing() {
  if (submitting.value) return
  confirming.value = false
  composing.value = false
  draftError.value = ''
}

function triggerFileSelect() {
  if (submitting.value || draftFiles.value.length >= FEEDBACK_MAX_FILES) return
  fileInput.value?.click()
}

function addDraftFiles(rawFiles) {
  if (submitting.value) return
  draftError.value = ''
  const incoming = Array.from(rawFiles || [])
  if (!incoming.length) return
  for (const rawFile of incoming) {
    if (draftFiles.value.length >= FEEDBACK_MAX_FILES) {
      draftError.value = `最多上传 ${FEEDBACK_MAX_FILES} 张截图`
      break
    }
    try {
      const normalized = normalizeFeedbackUploadFile(rawFile, draftFiles.value.length)
      const previewUrl = URL.createObjectURL(normalized.file)
      draftFiles.value.push({
        id: crypto.randomUUID(),
        file: normalized.file,
        uploadName: normalized.uploadName,
        sizeBytes: normalized.file.size,
        previewUrl,
      })
      resetDraftRequestId()
    } catch (error) {
      draftError.value = error?.message || '截图文件无法添加'
    }
  }
}

function handleFileInputChange(event) {
  addDraftFiles(event.target.files)
  event.target.value = ''
}

function handleFormPaste(event) {
  const files = clipboardFiles(event.clipboardData)
  if (!files.length) return
  if (!event.clipboardData.getData('text/plain')) event.preventDefault()
  addDraftFiles(files)
}

function removeDraftFile(index) {
  if (submitting.value) return
  const [removed] = draftFiles.value.splice(index, 1)
  if (removed) URL.revokeObjectURL(removed.previewUrl)
  resetDraftRequestId()
}

async function handleSubmit() {
  if (!canSubmitForm.value) return
  draftError.value = ''
  if (!confirming.value) { confirming.value = true; return }
  confirming.value = false
  if (!draftRequestId.value) draftRequestId.value = crypto.randomUUID()
  const token = cachedToken
  submitting.value = true
  try {
    const result = await submitFeedback({
      pageUrl: props.pageContext?.pageUrl || '/',
      pageTitle: props.pageContext?.pageTitle || null,
      category: draftCategory.value,
      description: draftDescription.value,
      suggestion: draftSuggestion.value,
      requestId: draftRequestId.value,
      files: draftFiles.value.map(item => item.file),
    })
    if (getAccessToken() !== token) { syncCredential(); return }
    if (disposed) return
    const record = result.feedback
    const existed = items.value.some(item => item.feedbackId === record.feedbackId)
    items.value = [record, ...items.value.filter(item => item.feedbackId !== record.feedbackId)]
    if (!existed) total.value += 1
    if (channelStatus.value) {
      channelStatus.value = { ...channelStatus.value, hasSubmitted: true, feedbackId: record.feedbackId }
    }
    revokeDraftPreviews()
    draftFiles.value = []
    draftCategory.value = 'bug'
    draftDescription.value = ''
    draftSuggestion.value = ''
    draftRequestId.value = ''
    composing.value = false
    selectedId.value = record.feedbackId
    emit('toast', { message: '意见反馈已提交', tone: 'success' })
  } catch (error) {
    if (getAccessToken() !== token) { syncCredential(); return }
    if (disposed) return
    const message = error?.message || '提交反馈失败，请重试'
    if (error?.status === 409) {
      void refresh()
    }
    if (error?.name !== 'AbortError' && !isAuthStatus(error?.status)) {
      emit('toast', { message, tone: 'error' })
    }
  } finally {
    submitting.value = false
  }
}

function openLightbox(feedbackId, file) {
  const url = fileUrls[feedbackKey(feedbackId, file.fileId)]
  if (!url) return
  lightboxFile.value = {
    feedbackId,
    fileId: file.fileId,
    url,
    name: `${file.fileId}.${file.fileExtension}`,
    sizeBytes: file.sizeBytes,
  }
}

function closeOverlay() {
  if (lightboxFile.value) {
    lightboxFile.value = null
    return true
  }
  return false
}

function isSubmitting() {
  return submitting.value
}

function isComposing() {
  return composing.value
}

onMounted(() => {
  if (props.open && props.active && !loaded.value && !loading.value) void refresh()
})

onActivated(async () => {
  syncCredential()
  emit('total-change', total.value)
  emit('unread-count-change', unreadCount.value)
  emit('loading-change', loading.value)
  await nextTick()
  if (listElement.value) listElement.value.scrollTop = savedScrollTop
  if (props.open && !loaded.value && !loading.value) void refresh()
  else maybeAutoMarkRead()
})

onDeactivated(() => {
  if (listElement.value) savedScrollTop = listElement.value.scrollTop
  confirming.value = false
  window.clearTimeout(confirmationTimer)
  lightboxFile.value = null
  abortBackgroundLoads()
  emit('loading-change', false)
})

onBeforeUnmount(() => {
  disposed = true
  window.clearTimeout(confirmationTimer)
  abortBackgroundLoads()
  revokeScreenshotUrls()
  revokeDraftPreviews()
  fileCache.clear()
})

defineExpose({ refresh, closeOverlay, isSubmitting, isComposing })
</script>

<template>
  <div class="feedback-panel">
    <div class="feedback-panel__body" :aria-busy="unifiedLoading">
      <aside class="feedback-panel__sidebar" :inert="unifiedLoading" aria-label="意见反馈列表">
        <div class="feedback-panel__channel">
          <button
            type="button"
            class="feedback-panel__channel-btn"
            :class="[`is-${channelAction.tone}`, { 'is-active': composing && channelAction.key === 'compose' }]"
            :disabled="channelAction.disabled"
            :aria-busy="channelAction.key === 'loading'"
            :aria-label="channelAction.label"
            :title="channelAction.title"
            @click="channelAction.action?.()"
          >
            <Transition name="feedback-submit-label" mode="out-in">
              <span :key="channelAction.key" class="feedback-panel__channel-btn-inner">
                <span v-if="channelAction.key === 'loading'" class="feedback-panel__channel-spinner" aria-hidden="true"></span>
                <template v-else>{{ channelAction.label }}</template>
              </span>
            </Transition>
          </button>
        </div>

        <nav ref="listElement" class="feedback-panel__list" :class="{ 'is-empty': !items.length }" aria-label="我的意见反馈" :aria-busy="loading && composing">
          <div v-if="items.length" class="feedback-panel__rows">
            <button
              v-for="item in items"
              :key="item.feedbackId"
              type="button"
              class="feedback-panel__item"
              :class="{ 'is-selected': !composing && selectedId === item.feedbackId, 'is-unread': item.isUnread }"
              :aria-pressed="!composing && selectedId === item.feedbackId"
              @click="selectFeedback(item)"
            >
              <div class="feedback-panel__item-top">
                <span class="feedback-panel__category">{{ FEEDBACK_CATEGORIES[item.category] }}</span>
                <span v-if="item.isUnread" class="feedback-panel__unread-dot" title="有未读处理结果" aria-label="未读处理结果"></span>
              </div>
              <strong class="feedback-panel__item-desc">{{ item.description || '（无文字描述）' }}</strong>
              <span class="feedback-panel__item-meta">
                {{ formatReviewTime(item.createdAt) }}
                <template v-if="item.files.length"> · {{ item.files.length }} 张图</template>
              </span>
              <span class="feedback-panel__badge" :class="`is-${item.resultStatus}`">
                {{ FEEDBACK_RESULT_LABELS[item.resultStatus] }}
              </span>
            </button>
          </div>

          <button v-if="hasMore && items.length" type="button" class="feedback-panel__load-more" :disabled="loadingMore || loading" @click="loadMore">
            {{ loadingMore ? '正在加载更多…' : `加载更多（已显示 ${items.length} / ${total}）` }}
          </button>

          <Transition name="content-state" mode="out-in" appear>
            <CenteredLoading v-if="!items.length && loading && composing" key="loading" label="正在读取意见反馈" />
            <div v-else-if="!items.length && !loading && listError" key="error" class="feedback-panel__list-error" role="alert">
              <p>{{ listError }}</p>
              <button type="button" :disabled="loading" @click="loadList({ reset: true })">重试</button>
            </div>
            <EmptyState v-else-if="!items.length && !loading" key="empty" />
          </Transition>
        </nav>
      </aside>

      <section class="feedback-panel__detail" :inert="unifiedLoading" :aria-label="composing ? '发起意见反馈' : '意见反馈详情'">
        <div class="feedback-panel__detail-body">
          <Transition name="content-state" mode="out-in" appear>
            <form v-if="composing" key="compose" class="feedback-panel__form" @submit.prevent="handleSubmit" @paste="handleFormPaste">
              <header class="feedback-panel__form-header">
                <h3>发起意见反馈</h3>
              </header>

              <div class="feedback-panel__context">
                <span>当前页面</span>
                <strong :title="pageContext?.pageUrl || '/'">{{ pageContext?.pageTitle || pageContext?.pageUrl || '/' }}</strong>
                <code>{{ pageContext?.pageUrl || '/' }}</code>
              </div>

              <fieldset class="feedback-panel__field" :disabled="submitting">
                <legend>反馈类别 <b>必填</b></legend>
                <div class="feedback-panel__categories" role="radiogroup" aria-label="反馈类别">
                  <label v-for="(label, key) in FEEDBACK_CATEGORIES" :key="key" class="feedback-panel__cat-option" :class="{ 'is-selected': draftCategory === key }">
                    <input v-model="draftCategory" type="radio" name="feedback-category" :value="key" />
                    <span>{{ label }}</span>
                  </label>
                </div>
              </fieldset>

              <label class="feedback-panel__field">
                <span>问题描述或需求说明 <b>必填</b></span>
                <textarea
                  v-model="draftDescription"
                  rows="4"
                  placeholder="请清晰描述遇到的问题、复现步骤或希望新增的能力…"
                  :disabled="submitting"
                  :aria-invalid="descriptionLength > FEEDBACK_DESCRIPTION_MAX_LENGTH"
                  @input="draftError = ''"
                ></textarea>
                <small :class="{ 'is-invalid': descriptionLength > FEEDBACK_DESCRIPTION_MAX_LENGTH }">
                  {{ descriptionLength }} / {{ FEEDBACK_DESCRIPTION_MAX_LENGTH }}
                </small>
              </label>

              <label class="feedback-panel__field">
                <span>建议方案 <em>选填</em></span>
                <textarea
                  v-model="draftSuggestion"
                  rows="3"
                  placeholder="如有期望的交互方式或解决思路，可在此补充…"
                  :disabled="submitting"
                  :aria-invalid="suggestionLength > FEEDBACK_SUGGESTION_MAX_LENGTH"
                  @input="draftError = ''"
                ></textarea>
                <small :class="{ 'is-invalid': suggestionLength > FEEDBACK_SUGGESTION_MAX_LENGTH }">
                  {{ suggestionLength }} / {{ FEEDBACK_SUGGESTION_MAX_LENGTH }}
                </small>
              </label>

              <div class="feedback-panel__field">
                <span>相关截图 <em>选填，支持粘贴，最多 {{ FEEDBACK_MAX_FILES }} 张（单张 ≤ 10 MiB）</em></span>
                <div class="feedback-panel__upload-grid">
                  <div v-for="(item, index) in draftFiles" :key="item.id" class="feedback-panel__draft-tile" :title="`${item.uploadName}（${formatFeedbackFileSize(item.sizeBytes)}）`">
                    <img :src="item.previewUrl" :alt="item.uploadName" />
                    <button type="button" class="feedback-panel__draft-remove" aria-label="移除截图" title="移除截图" :disabled="submitting" @click="removeDraftFile(index)">×</button>
                  </div>
                  <button
                    v-if="draftFiles.length < FEEDBACK_MAX_FILES"
                    type="button"
                    class="feedback-panel__upload-tile"
                    :disabled="submitting"
                    :aria-label="`添加截图（${draftFiles.length} / ${FEEDBACK_MAX_FILES}）`"
                    :title="`添加截图（${draftFiles.length} / ${FEEDBACK_MAX_FILES}）`"
                    @click="triggerFileSelect"
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                  </button>
                </div>
                <input ref="fileInput" type="file" :accept="FEEDBACK_ACCEPT" multiple hidden @change="handleFileInputChange" />
              </div>

              <p v-if="draftError" class="feedback-panel__form-error" role="alert">{{ draftError }}</p>

              <footer class="feedback-panel__form-actions">
                <button type="button" class="feedback-panel__ghost-btn" :disabled="submitting" @click="cancelComposing">取消</button>
                <button
                  type="submit"
                  class="feedback-panel__submit-btn"
                  :class="{ 'is-confirming': confirming }"
                  :disabled="!canSubmitForm"
                  :aria-busy="submitting"
                  :aria-label="submitting ? '正在提交…' : confirming ? '确认提交' : '提交反馈'"
                >
                  <Transition name="feedback-submit-label" mode="out-in">
                    <span :key="submitting ? 'submitting' : confirming ? 'confirming' : 'idle'" class="feedback-panel__submit-label" aria-hidden="true">
                      <span v-if="submitting" class="feedback-panel__spinner"></span>
                      {{ submitting ? '正在提交…' : confirming ? '确认提交' : '提交反馈' }}
                    </span>
                  </Transition>
                </button>
              </footer>
            </form>

            <div v-else-if="selected" :key="selected.feedbackId" class="feedback-panel__content">
              <header class="feedback-panel__detail-header">
                <div>
                  <div class="feedback-panel__detail-tags">
                    <span class="feedback-panel__category">{{ FEEDBACK_CATEGORIES[selected.category] }}</span>
                    <span class="feedback-panel__badge" :class="`is-${selected.resultStatus}`">{{ FEEDBACK_RESULT_LABELS[selected.resultStatus] }}</span>
                    <span v-if="selected.isUnread" class="feedback-panel__unread-tag">未读结果</span>
                  </div>
                  <h3>{{ selected.pageTitle || '意见反馈' }}</h3>
                  <span class="feedback-panel__time">{{ formatReviewTime(selected.createdAt) }} 提交</span>
                </div>
              </header>

              <section class="feedback-panel__result-card" :class="`is-${selected.resultStatus}`">
                <div class="feedback-panel__result-head">
                  <h4>处理结果</h4>
                  <span v-if="selected.resultReadAt" class="feedback-panel__read-time">已读于 {{ formatReviewTime(selected.resultReadAt) }}</span>
                  <button
                    v-else-if="selected.isUnread"
                    type="button"
                    class="feedback-panel__mark-read"
                    :disabled="readRetryBusy"
                    @click="markFeedbackReadById(selected.feedbackId, { manual: true })"
                  >
                    {{ readRetryBusy ? '标记中…' : '标记已读' }}
                  </button>
                </div>
                <p v-if="selected.resultStatus === 'pending'" class="feedback-panel__muted">已提交至反馈平台，正在等待处理结果回传。</p>
                <p v-else class="selectable-content">{{ selected.resultDescription || '处理人未填写具体说明。' }}</p>
                <dl v-if="selected.resultReceivedAt" class="feedback-panel__submeta">
                  <div><dt>结果回传时间</dt><dd>{{ formatReviewTime(selected.resultReceivedAt) }}</dd></div>
                </dl>
              </section>

              <section class="feedback-panel__block">
                <h4>反馈内容</h4>
                <p class="selectable-content">{{ selected.description || '（无文字描述）' }}</p>
              </section>

              <section v-if="selected.suggestion" class="feedback-panel__block">
                <h4>建议方案</h4>
                <p class="selectable-content">{{ selected.suggestion }}</p>
              </section>

              <section v-if="selected.files.length" class="feedback-panel__block">
                <h4>反馈截图 <small>{{ selected.files.length }} 张</small></h4>
                <div class="feedback-panel__shots">
                  <div v-for="file in selected.files" :key="file.fileId" class="feedback-panel__shot">
                    <button
                      v-if="fileUrls[feedbackKey(selected.feedbackId, file.fileId)]"
                      type="button"
                      class="feedback-panel__shot-btn"
                      :title="`查看大图（${formatFeedbackFileSize(file.sizeBytes)}）`"
                      @click="openLightbox(selected.feedbackId, file)"
                    >
                      <img :src="fileUrls[feedbackKey(selected.feedbackId, file.fileId)]" :alt="`反馈截图 ${file.fileId}`" />
                    </button>
                    <div v-else-if="fileLoading[feedbackKey(selected.feedbackId, file.fileId)]" class="feedback-panel__shot-state">
                      <CenteredLoading label="正在加载截图" style="--loading-min-height: 88px; --loading-size: 18px" />
                    </div>
                    <div v-else class="feedback-panel__shot-state is-error">
                      <span role="alert">{{ fileErrors[feedbackKey(selected.feedbackId, file.fileId)] || '截图暂不可用' }}</span>
                      <button type="button" @click="ensureScreenshotLoaded(selected.feedbackId, file.fileId, { force: true })">重试</button>
                    </div>
                  </div>
                </div>
              </section>

              <dl class="feedback-panel__identifiers">
                <div><dt>来源页面</dt><dd class="selectable-content">{{ selected.pageUrl || '—' }}</dd></div>
                <div><dt>所属批次</dt><dd>{{ selected.batchId || '—' }}</dd></div>
                <div><dt>反馈编号</dt><dd class="selectable-content">{{ selected.feedbackId }}</dd></div>
                <div><dt>最近更新</dt><dd>{{ formatReviewTime(selected.updatedAt) }}</dd></div>
              </dl>
            </div>

            <p v-else-if="!loading && listError && !items.length" key="detail-error" class="feedback-panel__detail-empty" role="status">反馈列表暂时不可用</p>
            <EmptyState v-else-if="!loading" key="detail-empty" variant="detail" />
          </Transition>
        </div>
      </section>
      <Transition name="content-state" appear>
        <div v-if="unifiedLoading" class="feedback-panel__loading" role="status" aria-label="正在读取意见反馈">
          <i class="feedback-panel__loading-spinner" aria-hidden="true"></i>
        </div>
      </Transition>
    </div>

    <Transition name="content-state">
      <div v-if="lightboxFile" class="feedback-lightbox" role="dialog" aria-modal="true" :aria-label="`查看截图 ${lightboxFile.name}`" @click.self="lightboxFile = null">
        <div class="feedback-lightbox__card">
          <header class="feedback-lightbox__header">
            <span>{{ lightboxFile.name }} · {{ formatFeedbackFileSize(lightboxFile.sizeBytes) }}</span>
            <button type="button" aria-label="关闭截图预览" title="关闭预览" @click="lightboxFile = null">×</button>
          </header>
          <div class="feedback-lightbox__stage">
            <img :src="lightboxFile.url" :alt="lightboxFile.name" />
          </div>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.feedback-panel { position: relative; display: flex; flex-direction: column; flex: 1; min-height: 0; }
.feedback-panel button, .feedback-panel textarea { font: inherit; }
.feedback-panel__body { position: relative; display: grid; grid-template-columns: 290px minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); flex: 1; min-height: 0; }
.feedback-panel__loading { position: absolute; inset: 0; z-index: 2; display: flex; align-items: center; justify-content: center; background: #f4f8f5b8; backdrop-filter: blur(3px); }
.feedback-panel__loading-spinner { width: 30px; height: 30px; flex: none; border: 2.5px solid #e0e6e2; border-top-color: #9388b8; border-radius: 50%; animation: feedback-spin .8s linear infinite; }
.feedback-panel__sidebar { display: flex; flex-direction: column; min-height: 0; border-right: 1px solid #668b701f; background: #eaf0ec70; }
.feedback-panel__channel { flex: none; padding: 14px 12px 10px; border-bottom: 1px solid #668b7017; }
.feedback-panel__channel-btn { display: grid; place-items: center; width: 100%; height: 38px; padding: 0 12px; box-sizing: border-box; overflow: hidden; border: 1px solid #d4dfd7; border-radius: 10px; background: #ffffffd6; color: #5b7163; font-size: 12px; font-weight: 500; cursor: pointer; transition: background-color .18s ease, border-color .18s ease, color .18s ease; }
.feedback-panel__channel-btn-inner { display: inline-flex; align-items: center; justify-content: center; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.feedback-panel__channel-btn.is-primary { border-color: #486955; background: #486955; color: #fff; }
.feedback-panel__channel-btn.is-primary:hover:not(:disabled) { background: #3b5846; border-color: #3b5846; }
.feedback-panel__channel-btn.is-primary.is-active { background: #2f4939; border-color: #2f4939; }
.feedback-panel__channel-btn.is-loading { border-color: #dce5de; background: linear-gradient(110deg, #f2f6f3 25%, #ffffff 50%, #f2f6f3 75%); background-size: 200% 100%; animation: feedback-channel-shimmer 1.4s ease-in-out infinite; }
.feedback-panel__channel-btn.is-submitted { border-color: #c9d9cd; background: #edf5ef; color: #3d634b; }
.feedback-panel__channel-btn.is-submitted:hover:not(:disabled) { background: #e3efe6; border-color: #9cb9a4; }
.feedback-panel__channel-btn.is-error { border-color: #e9c4c1; background: #fff4f3; color: #a84e45; }
.feedback-panel__channel-btn.is-error:hover:not(:disabled) { background: #ffe9e7; border-color: #dba7a2; }
.feedback-panel__channel-btn.is-closed { border-color: #dde3de; background: #f3f6f4; color: #7f8f84; }
.feedback-panel .feedback-panel__channel-btn:disabled { opacity: 1; cursor: default; }
.feedback-panel .feedback-panel__channel-btn.is-loading:disabled { cursor: wait; }
.feedback-panel__channel-spinner { width: 15px; height: 15px; border: 2px solid #cbd9cf; border-top-color: #537660; border-radius: 50%; animation: feedback-spin .75s linear infinite; }
@keyframes feedback-channel-shimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
.feedback-panel__list { flex: 1; min-height: 0; overflow: auto; padding: 12px; }
.feedback-panel__list.is-empty { display: flex; flex-direction: column; }
.feedback-panel__rows { display: grid; gap: 9px; }
.feedback-panel__item { display: grid; gap: 8px; width: 100%; padding: 14px; border: 1px solid transparent; border-radius: 14px; background: transparent; color: #314b3d; text-align: left; cursor: pointer; transition: background .2s, border-color .2s; }
.feedback-panel__item:hover { background: #ffffffa8; }
.feedback-panel__item.is-selected { background: #fff; border-color: #91b29c6b; box-shadow: 0 4px 14px #4c6c5910; }
.feedback-panel__item-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.feedback-panel__category { display: inline-flex; padding: 2px 7px; border-radius: 6px; background: #e1ece4; color: #3e604b; font-size: 10px; font-weight: 500; }
.feedback-panel__unread-dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: #d44d57; box-shadow: 0 0 0 2px #fff; }
.feedback-panel__item-desc { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; font-size: 12px; font-weight: 500; line-height: 1.6; overflow-wrap: anywhere; }
.feedback-panel__item-meta { font-size: 10px; color: #7d8d82; font-variant-numeric: tabular-nums; }
.feedback-panel__badge { justify-self: start; padding: 3px 8px; border-radius: 6px; background: #e8eeea; color: #5b7263; font-size: 11px; }
.feedback-panel__badge.is-resolved { background: #e5f3eb; color: #347a57; }
.feedback-panel__badge.is-rejected { background: #ffeaec; color: #c52d38; box-shadow: inset 0 0 0 1px #e3485433; }
.feedback-panel__badge.is-deferred { background: #fbf0de; color: #9c7132; }
.feedback-panel__load-more { width: 100%; margin-top: 12px; padding: 8px 12px; border: 1px solid #668b702c; border-radius: 10px; background: #ffffffcf; color: #486955; font-size: 11px; cursor: pointer; }
.feedback-panel__list-error { padding: 28px 12px; text-align: center; color: #a55c4e; font-size: 12px; line-height: 1.7; }
.feedback-panel__list-error button { margin-top: 10px; padding: 6px 12px; border: 1px solid #668b702c; border-radius: 8px; background: #fff; color: #436851; font-size: 12px; cursor: pointer; }

.feedback-panel__detail { display: flex; flex-direction: column; min-width: 0; overflow: auto; padding: 26px 28px; background: #ffffff91; }
/* 补偿左侧顶部通道栏导致的空态垂直偏移，使左右空态图标处于同一高度。 */
.feedback-panel__detail-body { display: flex; flex-direction: column; flex: 1 0 auto; --empty-padding: 54px 12px 24px; }
.feedback-panel__content, .feedback-panel__form { display: grid; gap: 20px; }
.feedback-panel__detail-header h3, .feedback-panel__form-header h3 { margin: 0; font-size: 18px; font-weight: 600; color: #2b4437; overflow-wrap: anywhere; }
.feedback-panel__detail-tags { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 10px; }
.feedback-panel__unread-tag { padding: 2px 7px; border-radius: 6px; background: #ffeaec; color: #c52d38; font-size: 10px; font-weight: 600; }
.feedback-panel__time { display: inline-block; margin-top: 6px; font-size: 11px; color: #84948b; font-variant-numeric: tabular-nums; }
.feedback-panel__result-card { padding: 16px 18px; border-radius: 14px; border: 1px solid #668b7024; background: #eef5f09c; display: grid; gap: 10px; }
.feedback-panel__result-card.is-resolved { background: #ebf6ef; border-color: #5ca27b3b; }
.feedback-panel__result-card.is-rejected { background: #fff4f5; border-color: #e3485433; }
.feedback-panel__result-card.is-deferred { background: #fdf7eb; border-color: #c89b4938; }
.feedback-panel__result-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.feedback-panel__result-head h4, .feedback-panel__block h4 { margin: 0; font-size: 12px; font-weight: 600; color: #365042; }
.feedback-panel__block h4 small { margin-left: 6px; font-weight: 400; color: #7e9084; }
.feedback-panel__read-time { font-size: 11px; color: #7b8e81; font-variant-numeric: tabular-nums; }
.feedback-panel__mark-read { padding: 4px 10px; border: 1px solid #668b7038; border-radius: 7px; background: #fff; color: #3b5f49; font-size: 11px; cursor: pointer; }
.feedback-panel__result-card p, .feedback-panel__block > p { margin: 0; font-size: 13px; line-height: 1.8; white-space: pre-wrap; overflow-wrap: anywhere; color: #314b3d; }
.feedback-panel__block { display: grid; gap: 8px; }
.feedback-panel__muted { color: #697f72 !important; }
.feedback-panel__submeta, .feedback-panel__identifiers { margin: 0; display: grid; gap: 8px; font-size: 11px; }
.feedback-panel__identifiers { padding-top: 14px; border-top: 1px solid #668b701c; }
.feedback-panel__submeta > div, .feedback-panel__identifiers > div { display: flex; gap: 16px; }
.feedback-panel__submeta dt, .feedback-panel__identifiers dt { flex: 0 0 84px; color: #84948b; }
.feedback-panel__submeta dd, .feedback-panel__identifiers dd { margin: 0; overflow-wrap: anywhere; color: #435c4e; }

.feedback-panel__shots { display: grid; grid-template-columns: repeat(auto-fill, minmax(128px, 1fr)); gap: 12px; }
.feedback-panel__shot { aspect-ratio: 4 / 3; border-radius: 10px; border: 1px solid #668b7024; background: #f4f7f5; overflow: hidden; }
.feedback-panel__shot-btn { width: 100%; height: 100%; padding: 0; border: 0; background: transparent; cursor: zoom-in; display: block; }
.feedback-panel__shot-btn img { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform .2s ease; }
.feedback-panel__shot-btn:hover img { transform: scale(1.03); }
.feedback-panel__shot-state { width: 100%; height: 100%; padding: 10px; box-sizing: border-box; display: grid; place-items: center; text-align: center; font-size: 11px; color: #7b8e81; gap: 6px; }
.feedback-panel__shot-state.is-error { color: #a55c4e; }
.feedback-panel__shot-state button { padding: 3px 9px; border: 1px solid #668b7033; border-radius: 6px; background: #fff; color: #436851; font-size: 11px; cursor: pointer; }

.feedback-panel__form-header { display: flex; align-items: center; }
.feedback-panel__context { display: grid; gap: 4px; padding: 12px 14px; border-radius: 11px; background: #f2f6f3; border: 1px solid #dce6df; font-size: 12px; }
.feedback-panel__context span { font-size: 11px; color: #7c8e82; }
.feedback-panel__context strong { color: #30493b; font-weight: 500; overflow-wrap: anywhere; }
.feedback-panel__context code { font-size: 11px; color: #6c8074; overflow-wrap: anywhere; }
.feedback-panel__field { display: grid; gap: 8px; margin: 0; padding: 0; border: 0; font-size: 12px; }
.feedback-panel__field > span, .feedback-panel__field > legend { font-weight: 600; color: #365042; padding: 0; }
.feedback-panel__field b { font-size: 10px; font-weight: 400; color: #b1525a; }
.feedback-panel__field em { font-style: normal; font-size: 10px; font-weight: 400; color: #7e8e83; }
.feedback-panel__categories { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.feedback-panel__cat-option { position: relative; padding: 7px 14px; border: 1px solid #ced9d0; border-radius: 9px; background: #fff; color: #566d5f; cursor: pointer; transition: border-color .18s, background .18s, color .18s; }
.feedback-panel__cat-option input { position: absolute; opacity: 0; pointer-events: none; }
.feedback-panel__cat-option.is-selected { border-color: #486955; background: #e8f1eb; color: #2b4837; font-weight: 600; }
.feedback-panel__field textarea { box-sizing: border-box; width: 100%; resize: vertical; padding: 10px 12px; border: 1px solid #cad6c9; border-radius: 10px; background: #ffffffde; color: #30443a; font: inherit; font-size: 13px; line-height: 1.7; }
.feedback-panel__field textarea:focus { outline: none; border-color: #71957d; }
.feedback-panel__field small { text-align: right; font-size: 10px; color: #829287; }
.feedback-panel__field small.is-invalid, .feedback-panel__form-error { color: #b5454e; font-size: 12px; margin: 0; }
.feedback-panel__upload-grid { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 4px; }
.feedback-panel__draft-tile { position: relative; width: 88px; height: 88px; border-radius: 10px; border: 1px solid #d7e1d9; background: #fff; overflow: hidden; }
.feedback-panel__draft-tile img { display: block; width: 100%; height: 100%; object-fit: cover; }
.feedback-panel__draft-remove { position: absolute; top: 4px; right: 4px; display: grid; place-items: center; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 50%; background: #18271fcc; color: #fff; font-size: 14px; line-height: 1; cursor: pointer; }
.feedback-panel__draft-remove:hover:not(:disabled) { background: #a83e48; }
.feedback-panel__upload-tile { display: grid; place-items: center; width: 88px; height: 88px; padding: 0; border: 1.5px dashed #b9c9bc; border-radius: 10px; background: #f6faf7; color: #5b7865; cursor: pointer; transition: border-color .18s, background .18s, color .18s; }
.feedback-panel__upload-tile:hover:not(:disabled) { border-color: #6b8e78; background: #edf4ef; color: #365743; }
.feedback-panel__upload-tile svg { width: 24px; height: 24px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
.feedback-panel__form-actions { display: flex; justify-content: flex-end; gap: 10px; }
.feedback-panel__ghost-btn { height: 34px; padding: 0 14px; border: 1px solid #d1dcd3; border-radius: 9px; background: #f4f7f5; color: #4c6455; font-size: 12px; cursor: pointer; }
.feedback-panel__submit-btn { display: inline-flex; align-items: center; justify-content: center; width: 112px; height: 34px; box-sizing: border-box; overflow: hidden; padding: 0 12px; border: 1px solid #476552; border-radius: 9px; background: #476552; color: #fff; font-size: 12px; cursor: pointer; transition: background-color .14s ease, border-color .14s ease, color .14s ease; }
.feedback-panel__submit-btn.is-confirming { background: #edb34b; border-color: #dda039; color: #503809; }
.feedback-panel__submit-label { display: inline-flex; align-items: center; justify-content: center; gap: 7px; white-space: nowrap; }
.feedback-submit-label-enter-active { animation: feedback-label-rise-in .12s ease-out both; }
.feedback-submit-label-leave-active { animation: feedback-label-rise-out .08s ease-in both; }
@keyframes feedback-label-rise-in { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
@keyframes feedback-label-rise-out { from { opacity: 1; transform: translateY(0); } to { opacity: 0; transform: translateY(-10px); } }
.feedback-panel__spinner { width: 12px; height: 12px; border: 2px solid #ffffff55; border-top-color: #fff; border-radius: 50%; animation: feedback-spin .7s linear infinite; }
@keyframes feedback-spin { to { transform: rotate(360deg); } }
.feedback-panel__detail-empty { margin: auto; padding: 50px 12px; text-align: center; color: #8c9c90; font-size: 12px; }

.feedback-lightbox { position: absolute; inset: 0; z-index: 20; display: grid; place-items: center; padding: 24px; background: #10251da6; backdrop-filter: blur(8px); }
.feedback-lightbox__card { display: flex; flex-direction: column; max-width: 100%; max-height: 100%; border-radius: 16px; overflow: hidden; background: #1c2923; border: 1px solid #ffffff2b; box-shadow: 0 24px 70px #00000066; }
.feedback-lightbox__header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 14px; color: #e2ece6; font-size: 12px; background: #17231d; }
.feedback-lightbox__header button { width: 28px; height: 28px; border: 0; border-radius: 50%; background: #ffffff1a; color: #fff; font-size: 18px; line-height: 1; cursor: pointer; }
.feedback-lightbox__stage { overflow: auto; display: grid; place-items: center; padding: 12px; max-height: calc(100% - 48px); }
.feedback-lightbox__stage img { display: block; max-width: min(860px, 80vw); max-height: 68dvh; object-fit: contain; border-radius: 8px; }

.feedback-panel button:disabled { opacity: .48; cursor: not-allowed; }
.feedback-panel button:focus-visible { outline: 2px solid #608a73; outline-offset: 2px; }

@media (max-width: 700px) {
  .feedback-panel__body { grid-template-columns: 1fr; grid-template-rows: 220px minmax(0, 1fr); }
  .feedback-panel__sidebar { border-right: 0; border-bottom: 1px solid #668b701f; }
  .feedback-panel__list { --empty-min-height: 0px; --empty-padding: 10px; --empty-image-size: 56px; }
  .feedback-panel__detail { padding: 20px 16px; }
  .feedback-panel__detail-body { --empty-padding: 24px 12px; }
}
@media (prefers-reduced-motion: reduce) {
  .feedback-panel__spinner, .feedback-panel__loading-spinner, .feedback-panel__channel-spinner, .feedback-panel__channel-btn.is-loading { animation: none; }
  .feedback-panel__shot-btn img { transition: none; }
  .feedback-panel__submit-btn, .feedback-panel__channel-btn { transition: none; }
  .feedback-submit-label-enter-active, .feedback-submit-label-leave-active { animation: none; }
}
</style>
