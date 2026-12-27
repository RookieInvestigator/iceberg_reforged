<script setup lang="ts">
import BaseModal from '../modals/BaseModal.vue'
import { useI18n } from '../../lib/useI18n'

const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()

const GROUPS = [
  {
    labelKey: 'scGroupGlobal',
    rows: [
      { keys: ['/'], descKey: 'scFocusSearch' },
      { keys: ['⌘/Ctrl', 'F'], descKey: 'scFocusSearch' },
      { keys: ['⌘', 'K'], descKey: 'scQuickLookup' },
      { keys: ['F'], descKey: 'scToggleFilter' },
      { keys: ['N'], descKey: 'scNextMatch' },
      { keys: ['Shift', 'N'], descKey: 'scPrevMatch' },
      { keys: ['R'], descKey: 'scRandomV4' },
      { keys: ['Shift', 'R'], descKey: 'scQuickRandomOpen' },
      { keys: ['M'], descKey: 'scToggleMinimap' },
      { keys: ['?'], descKey: 'scShowHelp' },
      { keys: ['Esc'], descKey: 'scCloseOrBlur' },
    ],
  },
  {
    labelKey: 'scGroupWall',
    rows: [
      { keys: ['←', '→'], descKey: 'scWallLR' },
      { keys: ['↑', '↓'], descKey: 'scWallUD' },
      { keys: ['↵'], descKey: 'scWallEnter' },
    ],
  },
  {
    labelKey: 'scGroupDetail',
    rows: [
      { keys: ['←'], descKey: 'scPrevEntry' },
      { keys: ['→'], descKey: 'scNextEntry' },
      { keys: ['R'], descKey: 'scRandomV4' },
      { keys: ['Shift', 'R'], descKey: 'scQuickRandomNoScroll' },
      { keys: ['F'], descKey: 'scToggleFav' },
      { keys: ['Esc'], descKey: 'scCloseDetail' },
    ],
  },
  {
    labelKey: 'scGroupSearch',
    rows: [
      { keys: ['↑', '↓'], descKey: 'scSearchMove' },
      { keys: ['↵'], descKey: 'scSearchOpen' },
    ],
  },
] as const
</script>

<template>
  <BaseModal :title="t('shortcutsTitle')" size="md" @close="emit('close')">
    <div class="v4-sc-body">
      <section v-for="g in GROUPS" :key="g.labelKey" class="v4-sc-group">
        <h3 class="v4-sc-h">{{ t(g.labelKey) }}</h3>
        <dl class="v4-sc-list">
          <template v-for="r in g.rows" :key="r.descKey">
            <dt class="v4-sc-keys">
              <template v-for="(k, i) in r.keys" :key="i">
                <span v-if="i > 0" class="v4-sc-plus" aria-hidden="true">+</span>
                <kbd class="v4-sc-kbd">{{ k }}</kbd>
              </template>
            </dt>
            <dd class="v4-sc-desc">{{ t(r.descKey) }}</dd>
          </template>
        </dl>
      </section>
    </div>
  </BaseModal>
</template>

<style scoped>
.v4-sc-body { display: flex; flex-direction: column; gap: 1rem; }
.v4-sc-group { display: flex; flex-direction: column; gap: 0.5rem; }
.v4-sc-group + .v4-sc-group {
  padding-top: 0.875rem;
  border-top: 1px solid var(--white-05);
}
.v4-sc-h {
  margin: 0;
  font-size: var(--font-tiny);
  font-weight: 400;
  text-transform: uppercase;
  letter-spacing: 0.14em;
  color: var(--white-30);
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.v4-sc-h::before {
  content: '';
  width: 3px; height: 3px;
  border-radius: 50%;
  background: var(--color-accent);
  flex: none;
}
.v4-sc-list {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.45rem 0.875rem;
  margin: 0;
  align-items: center;
}
.v4-sc-keys { display: flex; align-items: center; gap: 0.25rem; }
.v4-sc-kbd {
  display: inline-block;
  min-width: 1.6em;
  padding: 0.125rem 0.4rem;
  border: 1px solid var(--white-15);
  border-radius: 5px;
  background: var(--white-05);
  font-family: ui-monospace, monospace;
  font-size: var(--font-tiny);
  color: var(--white-85);
  text-align: center;
}
.v4-sc-plus { color: var(--white-20); font-size: var(--font-micro); }
.v4-sc-desc { margin: 0; font-size: var(--font-xs); color: var(--white-60); }
</style>
