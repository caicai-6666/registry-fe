import { getCurrentInstance, onDeactivated, onScopeDispose, ref, watch } from 'vue'

export function useOperationToast(active = () => true) {
  const message = ref('')
  const tone = ref('success')
  const revision = ref(0)
  let timer
  function clear() {
    clearTimeout(timer)
    timer = undefined
    message.value = ''
  }
  function show(value, type = 'success') {
    const text = typeof value === 'string' ? value.trim() : ''
    if (!text || !active()) return
    clear()
    tone.value = type
    message.value = text
    revision.value++
    timer = setTimeout(clear, type === 'error' ? 4500 : 3000)
  }
  watch(active, available => { if (!available) clear() })
  if (getCurrentInstance()) onDeactivated(clear)
  onScopeDispose(clear)
  return { message, tone, revision, show, clear }
}
