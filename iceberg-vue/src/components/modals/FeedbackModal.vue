<script setup lang="ts">
// FeedbackModal：
//   - 站点反馈：纯匿名提交（每日最多 3 条 + 60 秒冷却）
//   - 词条纠错：需要登录账号，关联提交者 user_id
// 成功态常驻"已发送"（不自动关，给用户确认感）。
import { computed, defineAsyncComponent, inject, onMounted, onUnmounted, ref } from 'vue';
import BaseModal from './BaseModal.vue';
import { useI18n } from '../../lib/useI18n';
import { user as userAtom, isSupabaseReady } from '../../lib/userState';
import { CATEGORY_COLORS_KEY, TAG_MAP_KEY } from '../../lib/injectionKeys';
import {
  FEEDBACK_LIMITS,
  SITE_FEEDBACK_ID,
  diffFeedback,
  getAnonymousFeedbackStatus,
  isSafeFeedbackLink,
  postFeedback,
  type AnonymousFeedbackStatus,
} from '../../lib/feedbackData';

const UserModal = defineAsyncComponent(() => import('./UserModal.vue'));

export interface FeedbackSource {
  id: string
  title: string
  desc: string
  category: string
  tags?: string[]
  link?: string
}

const props = defineProps<{ item?: FeedbackSource }>();
const emit = defineEmits(['close']);

const { t } = useI18n();
const u = userAtom;
const supReady = isSupabaseReady();
const showLogin = ref(false);

const isSiteFeedback = computed(() => !props.item || props.item.id === SITE_FEEDBACK_ID);
const needsLogin = computed(() => !isSiteFeedback.value && !u.value);
const modalTitle = computed(() => (isSiteFeedback.value ? t('feedbackSiteTitle') : t('feedbackTitle')));

const SITE_TOPICS = [
  { value: '新版 v4 体验', labelKey: 'feedbackTopicV4' },
  { value: 'Bug / 显示异常', labelKey: 'feedbackTopicBug' },
  { value: '功能建议', labelKey: 'feedbackTopicFeature' },
  { value: '其他反馈', labelKey: 'feedbackTopicOther' },
] as const;
const siteTopic = ref<string>(SITE_TOPICS[0].value);

// 分类下拉 / 标签多选的数据源（弹窗挂在词条视图树内，inject 必中；缺省空对象降级）
const categoryColors = inject(CATEGORY_COLORS_KEY, {} as Record<string, string>);
const tagMap = inject(TAG_MAP_KEY, {} as Record<string, string>);
const categoryOpts = computed(() => {
  const names = Object.keys(categoryColors || {});
  if (props.item?.category && !names.includes(props.item.category)) return [props.item.category, ...names];
  return names;
});
const tagOpts = computed(() => Object.entries(tagMap || {}));

const fTitle = ref(props.item?.title || '');
const fDesc = ref(props.item?.desc || '');
const fCategory = ref(props.item?.category || '');
const fTags = ref<string[]>([...(props.item?.tags || [])]);
function toggleFTag(name: string) {
  fTags.value = fTags.value.includes(name)
    ? fTags.value.filter((e) => e !== name)
    : [...fTags.value, name];
}
const fLink = ref(props.item?.link || '');
const note = ref('');
const honeypot = ref('');
const sending = ref(false);
const sent = ref(false);
const errorMsg = ref('');

const anonStatus = ref<AnonymousFeedbackStatus>(getAnonymousFeedbackStatus());
let cooldownTimer = 0;

function syncAnonStatus() {
  anonStatus.value = getAnonymousFeedbackStatus();
}

onMounted(() => {
  syncAnonStatus();
  cooldownTimer = window.setInterval(() => {
    if (anonStatus.value.cooldownSec > 0) syncAnonStatus();
  }, 1000);
});

onUnmounted(() => {
  window.clearInterval(cooldownTimer);
});

const anonQuotaText = computed(() =>
  t('feedbackAnonQuota')
    .replace('{remain}', String(anonStatus.value.remainingToday))
    .replace('{max}', String(anonStatus.value.dailyMax)),
);

const submitDisabled = computed(() => {
  if (sending.value) return true;
  if (!isSiteFeedback.value) return false;
  return anonStatus.value.cooldownSec > 0 || anonStatus.value.remainingToday <= 0;
});

const submitLabel = computed(() => {
  if (sending.value) return t('feedbackSending');
  if (isSiteFeedback.value) {
    if (anonStatus.value.cooldownSec > 0) {
      return t('feedbackCooldownBtn').replace('{sec}', String(anonStatus.value.cooldownSec));
    }
    if (anonStatus.value.remainingToday <= 0) {
      return t('feedbackDailyExhausted');
    }
  }
  return t('feedbackSubmit');
});

const changedCount = computed(() => {
  if (isSiteFeedback.value || !props.item) return 0;
  return Object.keys(diffFeedback(
    {
      title: props.item.title, desc: props.item.desc, link: props.item.link || '',
      category: props.item.category, tags: props.item.tags || [],
    },
    {
      title: fTitle.value, desc: fDesc.value, link: fLink.value.trim(),
      category: fCategory.value, tags: [...fTags.value],
    },
  )).length;
});

async function submit() {
  errorMsg.value = '';
  if (honeypot.value.trim()) {
    errorMsg.value = t('errorGeneric');
    return;
  }
  const cleanNote = note.value.trim();
  if (!cleanNote) {
    errorMsg.value = t('feedbackNoteRequired');
    return;
  }
  if (cleanNote.length > FEEDBACK_LIMITS.MAX_NOTE_LENGTH) {
    errorMsg.value = t('feedbackNoteTooLong').replace('{max}', String(FEEDBACK_LIMITS.MAX_NOTE_LENGTH));
    return;
  }
  if (!isSiteFeedback.value && fLink.value.trim() && !isSafeFeedbackLink(fLink.value)) {
    errorMsg.value = t('feedbackLinkInvalid');
    return;
  }

  sending.value = true;
  try {
    if (isSiteFeedback.value || !props.item) {
      const payloadNote = `【${siteTopic.value}】${cleanNote}`;
      await postFeedback(SITE_FEEDBACK_ID, {}, payloadNote);
    } else {
      await postFeedback(
        props.item.id,
        diffFeedback(
          {
            title: props.item.title, desc: props.item.desc, link: props.item.link || '',
            category: props.item.category, tags: props.item.tags || [],
          },
          {
            title: fTitle.value, desc: fDesc.value, link: fLink.value.trim(),
            category: fCategory.value, tags: [...fTags.value],
          },
        ),
        cleanNote,
      );
    }
    syncAnonStatus();
    sent.value = true;
  } catch (e: unknown) {
    syncAnonStatus();
    errorMsg.value = e instanceof Error ? e.message : String(e);
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <BaseModal :title="modalTitle" size="md" @close="emit('close')">
    <!-- 已发送 -->
    <template v-if="sent">
      <p class="text-sm text-white-85 text-center py-4">{{ t('feedbackSent') }}</p>
      <button @click="emit('close')"
        class="w-full py-2 rounded-md text-xs font-medium bg-white-10 text-white hover:bg-white-20 transition-colors cursor-pointer">
        {{ t('close') }}
      </button>
    </template>

    <!-- 词条反馈未登录提示 -->
    <template v-else-if="needsLogin">
      <div class="py-4 text-center space-y-4">
        <p class="text-sm text-white-70 leading-relaxed">{{ t('feedbackEntryLoginRequired') }}</p>
        <div class="flex items-center justify-center gap-2.5">
          <button
            v-if="supReady"
            type="button"
            class="px-4 py-2 rounded-md text-xs font-medium bg-white text-black hover:bg-white-85 transition-colors cursor-pointer"
            @click="showLogin = true"
          >
            {{ t('loginRegister') }}
          </button>
          <button
            type="button"
            class="px-4 py-2 rounded-md text-xs font-medium bg-white-10 text-white hover:bg-white-20 transition-colors cursor-pointer"
            @click="emit('close')"
          >
            {{ t('close') }}
          </button>
        </div>
      </div>
    </template>

    <!-- 表单：站点反馈纯匿名 / 词条纠错需登录 -->
    <template v-else>
      <div class="space-y-3.5">
        <div v-if="isSiteFeedback" class="rounded-lg border border-white-10 bg-white-03 px-3 py-2 text-xs text-white-60 flex items-center justify-between gap-2">
          <span>{{ t('feedbackAnonNotice') }}</span>
          <span class="shrink-0 text-[11px] text-white-45 tabular-nums">{{ anonQuotaText }}</span>
        </div>

        <!-- 防自动脚本蜜罐字段（对正常用户隐藏） -->
        <div class="fb-hp" aria-hidden="true">
          <label>Website <input v-model="honeypot" type="text" tabindex="-1" autocomplete="off" /></label>
        </div>

        <!-- 整站反馈主题选择 -->
        <div v-if="isSiteFeedback">
          <span class="fb-label">{{ t('feedbackSiteTopicLabel') }}</span>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="topic in SITE_TOPICS"
              :key="topic.value"
              type="button"
              @click="siteTopic = topic.value"
              :class="['px-2.5 py-1 rounded-full text-xs border transition-colors cursor-pointer',
                siteTopic === topic.value
                  ? 'bg-white text-black border-transparent font-medium'
                  : 'bg-transparent text-white-60 border-white-10 hover:text-white-90 hover:bg-white-05']"
            >
              {{ t(topic.labelKey) }}
            </button>
          </div>
        </div>

        <!-- 词条纠错字段 -->
        <template v-else>
          <label class="block">
            <span class="fb-label">{{ t('feedbackFieldTitle') }}</span>
            <input v-model="fTitle" class="fb-input" />
          </label>
          <label class="block">
            <span class="fb-label">{{ t('feedbackFieldDesc') }}</span>
            <textarea v-model="fDesc" rows="4" class="fb-input resize-y"></textarea>
          </label>
          <div class="grid grid-cols-2 gap-2.5">
            <label class="block">
              <span class="fb-label">{{ t('feedbackFieldCategory') }}</span>
              <select v-model="fCategory" class="fb-input">
                <option v-for="c in categoryOpts" :key="c" :value="c">{{ c }}</option>
              </select>
            </label>
            <label class="block">
              <span class="fb-label">{{ t('feedbackFieldLink') }}</span>
              <input v-model="fLink" placeholder="https://" class="fb-input" />
            </label>
          </div>
          <div>
            <span class="fb-label">{{ t('feedbackFieldTags') }}</span>
            <div class="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto no-scrollbar">
              <button v-for="[emoji, name] in tagOpts" :key="emoji" type="button" @click="toggleFTag(name)"
                :class="['inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs border transition-colors cursor-pointer',
                  fTags.includes(name)
                    ? 'bg-white text-black border-transparent'
                    : 'bg-transparent text-white-60 border-white-10 hover:text-white-90 hover:bg-white-05']">
                <span>{{ emoji }}</span><span>{{ name }}</span>
              </button>
            </div>
          </div>
        </template>

        <label class="block">
          <span class="fb-label flex items-center justify-between">
            <span>{{ t('feedbackNote') }} · {{ t('required') }}</span>
            <span class="tabular-nums font-normal tracking-normal text-white-30">{{ note.trim().length }} / {{ FEEDBACK_LIMITS.MAX_NOTE_LENGTH }}</span>
          </span>
          <textarea
            v-model="note"
            :rows="isSiteFeedback ? 4 : 3"
            :maxlength="FEEDBACK_LIMITS.MAX_NOTE_LENGTH"
            :placeholder="isSiteFeedback ? t('feedbackSiteNoteHint') : t('feedbackNoteHint')"
            class="fb-input resize-y"
          ></textarea>
        </label>
        <p v-if="!isSiteFeedback && changedCount === 0" class="text-xs text-white-30">{{ t('feedbackNoteOnly') }}</p>
        <p v-if="errorMsg" class="text-xs text-danger" role="alert">{{ errorMsg }}</p>
        <div class="pt-1">
          <button @click="submit" :disabled="submitDisabled"
            class="w-full py-2 rounded-md text-xs font-medium bg-white text-black hover:bg-white-85 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
            {{ submitLabel }}
          </button>
        </div>
      </div>
    </template>
  </BaseModal>
  <UserModal v-if="showLogin" @close="showLogin = false" />
</template>

<style scoped>
.fb-hp {
  position: absolute;
  left: -9999px;
  width: 1px;
  height: 1px;
  overflow: hidden;
  opacity: 0;
  pointer-events: none;
}
.fb-label {
  display: flex; margin-bottom: 5px;
  font-size: var(--font-micro); font-weight: 700;
  text-transform: uppercase; letter-spacing: 0.12em; color: var(--white-45);
}
.fb-input {
  width: 100%; padding: 8px 10px; font-size: var(--font-sm);
  background: var(--white-03); border: 1px solid var(--white-10); border-radius: 8px;
  color: var(--white-85);
}
.fb-input:focus { outline: none; border-color: var(--white-30); background: var(--white-05); }
.fb-input::placeholder { color: var(--white-25); }
</style>
