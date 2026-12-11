<script setup>
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { readPersistedUserAvatar, USER_AVATAR_STORAGE_KEY } from '../services/userAvatarCache.js'

const props = defineProps({
  user: {
    type: Object,
    default: null,
  },
})

const imageUrl = ref('')
let failedDataUrl = ''
let listenersAttached = false

const currentUserId = computed(() => {
  const raw = props.user?.userid || props.user?.userId || ''
  return typeof raw === 'string' ? raw.trim() : ''
})

const currentAvatarFilename = computed(() => props.user?.avatar_url ?? props.user?.avatarUrl)

const displayName = computed(
  () => props.user?.username || props.user?.userName || props.user?.name || currentUserId.value || '用户',
)

function refreshAvatar() {
  if (!currentUserId.value) {
    imageUrl.value = ''
    return
  }
  const options =
    currentAvatarFilename.value !== undefined ? { avatarUrl: currentAvatarFilename.value } : {}
  const cached = readPersistedUserAvatar(currentUserId.value, options)
  const nextUrl = cached?.data_url || ''
  if (nextUrl && nextUrl === failedDataUrl) {
    imageUrl.value = ''
    return
  }
  imageUrl.value = nextUrl
}

function handleImageLoad(event) {
  const element = event?.currentTarget
  if (!element || element.naturalWidth <= 0 || element.naturalHeight <= 0) {
    handleImageError(event)
  }
}

function handleImageError(event) {
  const source = event?.currentTarget?.getAttribute('src') || imageUrl.value
  if (source) {
    failedDataUrl = source
  }
  imageUrl.value = ''
}

function handleStorageChange(event) {
  if (event?.key !== USER_AVATAR_STORAGE_KEY && event?.key !== null) {
    return
  }
  // 共享缓存发生变更时允许重新尝试加载新字节。
  failedDataUrl = ''
  refreshAvatar()
}

function attachListeners() {
  if (listenersAttached || typeof window === 'undefined') {
    return
  }
  window.addEventListener('storage', handleStorageChange)
  window.addEventListener('focus', refreshAvatar)
  listenersAttached = true
}

function detachListeners() {
  if (!listenersAttached || typeof window === 'undefined') {
    return
  }
  window.removeEventListener('storage', handleStorageChange)
  window.removeEventListener('focus', refreshAvatar)
  listenersAttached = false
}

watch(
  [currentUserId, currentAvatarFilename],
  () => {
    failedDataUrl = ''
    refreshAvatar()
  },
  { immediate: true },
)

onMounted(() => {
  refreshAvatar()
  attachListeners()
})

onActivated(() => {
  refreshAvatar()
  attachListeners()
})

onDeactivated(detachListeners)
onBeforeUnmount(detachListeners)
</script>

<template>
  <span
    class="user-avatar"
    role="img"
    :aria-label="`${displayName}的头像`"
  >
    <img
      v-if="imageUrl"
      :key="imageUrl"
      :src="imageUrl"
      alt=""
      draggable="false"
      @load="handleImageLoad"
      @error="handleImageError"
    />
    <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5 21v-2a7 7 0 0 1 14 0v2" stroke-linecap="round" />
    </svg>
  </span>
</template>

<style scoped>
.user-avatar {
  position: relative;
  display: grid;
  place-items: center;
  flex: none;
  width: 44px;
  height: 44px;
  overflow: hidden;
  color: #87988e;
  background: linear-gradient(145deg, #f3f7f4, #dbe7df);
  border: 3px solid #ffffff;
  border-radius: 50%;
  box-shadow:
    0 7px 16px #294b3926,
    0 2px 5px #253e3314;
}

.user-avatar::after {
  position: absolute;
  inset: 0;
  content: '';
  pointer-events: none;
  border-radius: inherit;
  box-shadow: inset 0 1px 2px #ffffff70, inset 0 0 0 1px #243d3210;
}

img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

svg {
  width: 26px;
  height: 26px;
}

@media (max-width: 640px) {
  .user-avatar {
    width: 38px;
    height: 38px;
  }

  svg {
    width: 22px;
    height: 22px;
  }
}
</style>
