/**
 * NotificationBell — topbar bell that opens a dropdown of recent notices.
 *
 * Notices come from the same CHANGELOG the dashboard modal uses, so a release
 * is announced once through the modal and stays readable here afterwards. The
 * unread dot clears when the panel is opened; the "what's new" modal keeps its
 * own dismissed state, so the two never fight over one localStorage key.
 */

import { h, ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { loadChangelog } from '../changelog.js';

const LS_BELL_SEEN = 'rex.bellSeen';

export default {
  name: 'NotificationBell',
  setup() {
    const open = ref(false);
    const seenId = ref(localStorage.getItem(LS_BELL_SEEN) || '');
    let rootEl = null;

    const entries = ref([]);

    const notices = computed(() => entries.value.map((e) => ({
      id: e.id,
      date: e.date,
      title: e.title,
      body: e.items[0] ?? '',
      extra: Math.max(0, e.items.length - 1),
    })));

    // Loaded on mount so the dot is accurate before the panel is opened.
    onMounted(async () => {
      entries.value = await loadChangelog();
    });

    const hasUnread = computed(() => notices.value.some((n) => n.id !== seenId.value));

    async function toggle() {
      open.value = !open.value;
      if (!open.value) return;

      // Refresh on open: an admin may have published while this tab sat idle.
      const fresh = await loadChangelog();
      if (fresh.length) entries.value = fresh;

      if (notices.value[0]) {
        // Opening clears the dot: the list is in front of them now.
        seenId.value = notices.value[0].id;
        localStorage.setItem(LS_BELL_SEEN, seenId.value);
      }
    }

    function onDocClick(e) {
      if (rootEl && !rootEl.contains(e.target)) open.value = false;
    }
    function onEsc(e) {
      if (e.key === 'Escape') open.value = false;
    }
    onMounted(() => {
      document.addEventListener('click', onDocClick);
      document.addEventListener('keydown', onEsc);
    });
    onBeforeUnmount(() => {
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onEsc);
    });

    return () => h('div', { class: 'notif', ref: (el) => (rootEl = el) }, [
      h('button', {
        type: 'button',
        class: ['notif-btn', hasUnread.value && 'has-unread'],
        'aria-haspopup': 'dialog',
        'aria-expanded': String(open.value),
        'aria-label': hasUnread.value ? 'Notifikasi (ada yang baru)' : 'Notifikasi',
        onClick: (e) => { e.stopPropagation(); toggle(); },
      }, [
        h('i', { class: 'bi bi-bell', 'aria-hidden': 'true' }),
        hasUnread.value && h('span', { class: 'notif-dot', 'aria-hidden': 'true' }),
      ]),

      open.value && h('div', {
        class: 'notif-pop',
        role: 'dialog',
        'aria-label': 'Notifikasi',
      }, [
        h('div', { class: 'notif-head' }, [
          h('strong', {}, 'Notifikasi'),
          h('span', { class: 'notif-count' }, notices.value.length + ' pesan'),
        ]),
        h('div', { class: 'notif-list' },
          notices.value.map((n) => h('article', { class: 'notif-item', key: n.id }, [
            h('div', { class: 'notif-item-top' }, [
              h('span', { class: 'notif-item-title' }, n.title),
              h('span', { class: 'notif-item-date' }, n.date),
            ]),
            h('p', { class: 'notif-item-body' }, n.body),
            n.extra > 0 && h('span', { class: 'notif-item-more' }, '+' + n.extra + ' perubahan lain'),
          ])),
        ),
        h('a', {
          class: 'notif-foot',
          href: '/docs',
          target: '_blank',
          rel: 'noopener',
        }, 'Lihat dokumentasi'),
      ]),
    ]);
  },
};
