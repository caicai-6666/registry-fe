<script setup>
import { useWorkspacePage } from '../composables/useWorkspacePage.js'
import { computed, inject, reactive, ref, shallowRef, watch } from 'vue'
import ContentState from '../components/ContentState.vue'
import { REGISTRY_API_BASE_PATH } from '../services/registryApi.js'
import { PLATFORM_DIRECTORY_KEY } from '../services/platformDirectory.js'
import { useReviewApplications } from '../composables/useReviewApplications.js'
import ReviewApplicationList from '../components/ReviewApplicationList.vue'
import ReviewApplicationDetail from '../components/ReviewApplicationDetail.vue'
import RegistryFilePreview from '../components/RegistryFilePreview.vue'
import RefreshButton from '../components/RefreshButton.vue'
import OperationToast from '../components/OperationToast.vue'
import FileLevelAdjustmentPanel from '../components/FileLevelAdjustmentPanel.vue'
import ReviewTypeNavigation from '../components/ReviewTypeNavigation.vue'
import { useOperationToast } from '../composables/useOperationToast.js'
const emit = defineEmits(['initial-ready'])
const { active, pageRoot } = useWorkspacePage('review-square')
const toast = useOperationToast(() => active.value)
const isAuthStatus = status => status === 401 || status === 403
const previewFile = ref(null)
function previewApplication(application) {
  previewFile.value = { id: `${reviewKind.value}-${application.id}`, name: application.name, summary: application.summary, ...(reviewKind.value === 'deletion' ? { passport: application.passport, fileLevel: application.fileLevel } : {}), url: `${REGISTRY_API_BASE_PATH}/resource/${reviewKind.value === 'deletion' ? `file/${application.resourceId}` : `ingestion/${application.id}`}` }
}
watch(() => active.value, active => { if (!active) previewFile.value = null })
const reviewKind = ref('ingestion')
const platformSnapshot = inject(PLATFORM_DIRECTORY_KEY)
const ingestionActive = computed(() => active.value && reviewKind.value === 'ingestion')
const reviewActive = computed(() => active.value)
const reviews = {
  ingestion: useReviewApplications(ingestionActive, 'ingestion'),
  deletion: useReviewApplications(computed(() => active.value && reviewKind.value === 'deletion'), 'deletion'),
}
const state = computed(() => reviews[reviewKind.value] || reviews.ingestion)
const applications = computed(() => reviewKind.value === 'file-level' ? [] : state.value.applications.value)
const options = computed(() => state.value.options.value)
const loading = computed(() => state.value.loading.value)
const loaded = computed(() => state.value.loaded.value)
const error = computed(() => state.value.error.value)
watch([loaded, error, loading], ([loaded, error, loading]) => {
  if (active.value && !loading && (loaded || error)) emit('initial-ready')
}, { flush: 'post' })
const passportError = computed(() => state.value.passportError.value)
const decisions = computed(() => state.value.decisions)
const recommendationsPending = computed(() => state.value.recommending.value)
async function refreshApplications() {
  const currentKind = reviewKind.value
  const reviewState = reviews[currentKind]
  if (!reviewState) return
  const result = await reviewState.load()
  if (!result || reviewKind.value !== currentKind) return
  if (result.ok) toast.show(currentKind === 'ingestion' ? '入库申请已刷新' : '删除申请已刷新')
  else if (!isAuthStatus(result.status)) toast.show(result.error || '申请列表刷新失败，请稍后重试', 'error')
}
async function submit(id, input) {
  const currentKind = reviewKind.value
  const reviewState = reviews[currentKind]
  if (!reviewState) return
  const result = await reviewState.submit(id, input)
  if (!result || reviewKind.value !== currentKind) return
  if (result.ok) {
    toast.show(currentKind === 'deletion' ? (result.approved ? '已批准删除申请' : '已拒绝删除申请') : (result.approved ? '已通过入库申请' : '已拒绝入库申请'))
  } else if (!isAuthStatus(result.status)) {
    toast.show(result.uncertain ? `${result.error}，请点击“重试原审核决定”` : result.error, 'error')
  }
}
async function regenerateRecommendations(id) {
  const targetName = reviews.ingestion.applications.value.find(item => item.id === id)?.name || ''
  const result = await reviews.ingestion.regenerateRecommendations(id)
  if (!result || reviewKind.value !== 'ingestion') return
  const prefix = selectedId.value !== id && targetName ? `「${targetName}」` : ''
  if (result.ok) toast.show(`${prefix}${result.count ? '通行证建议已更新' : '生成完成，本次未返回有效建议'}`)
  else if (!isAuthStatus(result.status)) toast.show(`${prefix}${result.error}`, 'error')
}
const selectedIds = reactive({ ingestion: '', deletion: '' })
const selectedId = computed({ get: () => selectedIds[reviewKind.value], set: id => { selectedIds[reviewKind.value] = id } })
watch(applications, rows => { if (!rows.some(row => row.id === selectedId.value)) selectedId.value = rows[0]?.id || '' })
const selectedApplication = computed(() => applications.value.find(application => application.id === selectedId.value))
const displayedApplication = shallowRef(null)
const detailVisible = ref(true)
watch(selectedApplication, application => {
  if (Boolean(displayedApplication.value) !== Boolean(application) || displayedApplication.value && !applications.value.some(row => row.id === displayedApplication.value.id)) detailVisible.value = false
  else if (detailVisible.value) displayedApplication.value = application || null
})
function finishDetailLeave() {
  displayedApplication.value = selectedApplication.value || null
  detailVisible.value = true
}
watch(reviewActive, active => { if (!active) finishDetailLeave() })
watch(reviewKind, () => { toast.clear(); finishDetailLeave() }, { flush: 'sync' })
const submitting = computed(() => Object.values(reviews).some(review => Object.values(review.decisions).some(item => item.pending)))
const reviewLabel = computed(() => reviewKind.value === 'ingestion' ? '文件入库审核' : '文件删除审核')
</script>

<template>
  <section ref="pageRoot" class="workspace-route-panel" :inert="!active" :aria-hidden="!active">
    <section :class="{ 'is-level-adjustment': reviewKind === 'file-level' }" class="review-square" aria-label="审核广场">
      <ReviewTypeNavigation v-model="reviewKind" :active="active" />
      <FileLevelAdjustmentPanel v-show="reviewKind === 'file-level'" :active="active && reviewKind === 'file-level'" :platforms="platformSnapshot.platforms" :sub-management-platforms="platformSnapshot.subManagementPlatforms" @toast="(message, tone) => toast.show(message, tone)" />
      <div v-show="reviewKind !== 'file-level'" class="review-square__panes" :aria-busy="loading">
        <section class="review-square__list" :aria-label="`${reviewLabel}申请列表`">
          <header class="review-square__header"><h2>申请列表</h2><RefreshButton class="review-square__refresh" :label="reviewKind === 'ingestion' ? '刷新入库申请' : '刷新删除申请'" :loading="loading" :disabled="submitting || recommendationsPending || !detailVisible" :active="active" @refresh="refreshApplications" /></header>
          <Transition name="review-square-content" mode="out-in" @before-leave="element => { element.inert = true }">
            <div :key="reviewKind" class="review-square__list-body">
              <p v-if="error && !loaded" class="review-square__status" role="alert">{{ error }}<button type="button" :disabled="loading || submitting || recommendationsPending" @click="refreshApplications">重试</button></p>
              <ContentState :loading="loading" :empty="loaded && !applications.length" hide-spinner loading-label="正在加载申请列表"><div class="review-square__list-scroll"><ReviewApplicationList :applications="applications" :recommendations="state.recommendations" :selected-id="selectedId" :platforms="platformSnapshot.platforms" :disabled="submitting || !detailVisible || loading" @select="selectedId = $event" /></div></ContentState>
            </div>
          </Transition>
        </section>
        <section class="review-square__detail" :aria-label="`${reviewLabel}申请详情`">
          <header class="review-square__header"><h2>申请详情</h2></header>
          <Transition name="review-square-content" mode="out-in" @after-enter="finishDetailLeave" @before-leave="element => { element.inert = true }">
            <div :key="reviewKind" class="review-square__detail-body"><ContentState :loading="loading" :empty="!selectedApplication && (loaded || !error)" detail hide-spinner loading-label="正在加载申请详情"><Transition name="review-square-detail" @before-leave="element => { element.inert = true }" @before-enter="element => { element.inert = false }" @leave-cancelled="element => { element.inert = false }" @after-leave="finishDetailLeave"><div v-show="detailVisible" class="review-square__detail-content"><ReviewApplicationDetail v-if="displayedApplication" :kind="reviewKind" :application="displayedApplication" :platforms="platformSnapshot.platforms" :active="active" :passport-options="options" :passport-error="passportError" :catalog-refreshing="state.catalogRefreshing.value" :decision="decisions[displayedApplication.id]" :recommendation-state="state.recommendations[displayedApplication.id]" :recommendations-pending="recommendationsPending" @regenerate-recommendations="regenerateRecommendations(displayedApplication.id)" :busy="submitting || !detailVisible" @reload-passports="refreshApplications" @refresh-passports="state.refreshCatalog" @decide="submit(selectedId, $event)" @retry="submit(selectedId)" @preview="previewApplication(displayedApplication)" /></div></Transition></ContentState></div>
          </Transition>
        </section>
        <Transition name="content-state" appear>
          <div v-if="loading" class="review-square__loading" role="status" :aria-label="`正在加载${reviewLabel}`">
            <i class="review-square__spinner" aria-hidden="true"></i>
          </div>
        </Transition>
      </div>
    </section>
    <RegistryFilePreview :file="previewFile" @close="previewFile = null" />
    <Teleport to="body">
      <OperationToast :message="toast.message.value" :tone="toast.tone.value" :revision="toast.revision.value" />
    </Teleport>
  </section>
</template>

<style scoped>
.review-square { display: grid; grid-template-columns: clamp(224px, 18vw, 254px) clamp(250px, 23vw, 320px) minmax(0, 1fr); gap: 18px; height: 100%; min-height: 560px; padding: 24px; }
.review-square.is-level-adjustment { grid-template-columns: clamp(224px, 18vw, 254px) clamp(280px, 25vw, 340px) minmax(0, 1fr); }
.review-square__panes { position: relative; grid-column: 2 / 4; display: grid; grid-template-columns: subgrid; gap: inherit; min-width: 0; min-height: 0; }
.review-square__loading { position: absolute; inset: 0; z-index: 2; display: flex; align-items: center; justify-content: center; border-radius: 27px; background: #f8fbfaa8; backdrop-filter: blur(3px); }
.review-square__spinner { width: 30px; height: 30px; flex: none; border: 2.5px solid #e0e6e2; border-top-color: #9388b8; border-radius: 50%; animation: review-square-spin .8s linear infinite; }
@keyframes review-square-spin { to { transform: rotate(360deg); } }
.review-square__list, .review-square__detail { position: relative; display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; border: 1px solid #ffffffeb; border-radius: 27px; background: #fafcfcdb; box-shadow: inset 0 1px #ffffffdb, 0 18px 40px #34424e0d; }
.review-square__detail { background: radial-gradient(circle at 90% 8%, #7468d50a, transparent 30%), radial-gradient(circle at 7% 92%, #3da2870a, transparent 28%), #fafcfcd9; }
.review-square__header { position: relative; display: flex; flex-direction: column; justify-content: center; gap: 7px; min-height: 88px; flex: none; padding: 20px 22px; border-bottom: 1px solid #668b7017; }
.review-square__header h2 { margin: 0; color: #354f40; font-size: 15px; font-weight: 600; }
.review-square__header > span { color: #89968e; font-size: 11px; }
.review-square__detail-content { display: flex; flex: 1; flex-direction: column; min-height: 0; }
.review-square__detail-body { position: relative; z-index: 1; display: flex; flex: 1; min-height: 0; flex-direction: column; }
.review-square__detail-body :deep(.content-state__content) { overflow: visible; }
.review-square__refresh { position: absolute; right: 22px; }
.review-square__status { padding: 12px 20px; color: #89988e; font-size: 12px; line-height: 1.8; overflow-wrap: anywhere; }
.review-square__status button { margin-left: 8px; border: 0; background: transparent; color: #807197; cursor: pointer; }
.review-square__list-body { position: relative; display: flex; flex-direction: column; flex: 1; min-height: 0; overflow: hidden; }
.review-square__list-scroll { flex: 1; min-height: 0; overflow: auto; }
.review-square-content-enter-active, .review-square-content-leave-active { transition: opacity 320ms ease, transform 420ms cubic-bezier(.16, 1, .3, 1); }
.review-square-content-enter-from { opacity: 0; transform: translate3d(16px, 0, 0); }
.review-square-content-leave-to { opacity: 0; transform: translate3d(-10px, 0, 0); }
.review-square-detail-enter-active { transition: opacity .34s ease; }
.review-square-detail-leave-active { transition: opacity .26s ease; pointer-events: none; }
.review-square-detail-enter-from, .review-square-detail-leave-to { opacity: 0; }
@media (max-width: 1100px) and (min-width: 761px) { .review-square { grid-template-columns: 224px 240px minmax(0, 1fr); gap: 12px; padding: 18px; } }
@media (max-width: 760px) { .review-square { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); height: auto; min-height: 100%; gap: 14px; padding: 16px; } .review-square.is-level-adjustment { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto auto; } .review-square__panes { grid-column: 1; grid-template-columns: minmax(0, 1fr); grid-template-rows: 200px minmax(300px, 1fr); gap: 14px; } .review-square__loading { border-radius: 20px; } .review-square__list, .review-square__detail { border-radius: 20px; } .review-square__header { min-height: 68px; padding: 16px 18px; } }
@media (prefers-reduced-motion: reduce) { .review-square-content-enter-active, .review-square-content-leave-active, .review-square-detail-enter-active, .review-square-detail-leave-active { transition: none; } .review-square__spinner { animation: none; } }
</style>
