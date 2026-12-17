/**
 * Rex API dashboard — Vue 3 entry (redesigned, tabbed workspace).
 *
 * Surfaces:
 *   Overview          — stat cards, quota meter, active key, Quick Start,
 *                       7-day activity chart, recent requests log
 *   Endpoints         — the existing searchable playground (groups grid,
 *                       schema-driven Try-It modal with auth-gate)
 *   API Keys          — view/copy the cached key, regenerate, revoke
 *   Shortlinks        — the existing ShortlinkManager
 *
 * Routing is tag-based (single `activeTag` ref), matching the original
 * architecture so all existing components stay untouched:
 *   '__overview__'            Overview tab
 *   ''                        Endpoints (all)
 *   '<tag>'                   Endpoints filtered by tag
 *   '__shortlinks__'          Shortlinks manager
 *   '__apikeys__'              API Keys tab
 *
 * PERFORMANCE: the default view is Endpoints, so its components
 * (EndpointBrowser, TryItModal) are static imports and load on
 * page start. The three other tabs are lazy-loaded (dynamic import())
 * the first time they are opened — their code never hits the network
 * unless the user navigates there. A lazy component renders a small
 * placeholder while the chunk downloads.
 *
 * Composables / child components:
 *   useAuth()          — login/logout/regenerate state, persisted in localStorage
 *   useOpenApi()       — fetches /internal/openapi/json once, exposes grouped operations
 *   UserMenu           — account menu in the topbar
 *   EndpointList       — searchable grid of operation cards
 *   TryItModal         — schema-driven form + result pane
 *   OverviewTab        — analytics cards + chart + recent log (lazy)
 *   ApiKeysTab         — key view/regenerate/revoke surface (lazy)
 *   ShortlinkManager   — the existing shortlink manager (lazy)
 *   Toasts             — non-blocking feedback
 *
 * The root component stays intentionally thin: it holds four pieces of
 * UI state (active tag, currently-open op, mobile drawer, recent-request
 * log) and wires the rest together. Everything domain-specific lives in
 * the composables / child components.
 */

import { createApp, h, ref, computed, onMounted, onBeforeUnmount, watch, defineAsyncComponent } from 'vue';
import UserMenu from './components/UserMenu.js';
import NotificationBell from './components/NotificationBell.js';
import EndpointList from './components/EndpointList.js';
import TryItModal from './components/TryItModal.js';
import EndpointBrowser from './components/EndpointBrowser.js';
import { useAuth } from './auth.js';
import { useOpenApi } from './openapi.js';
import { ApiClient } from './api.js';
import { loadChangelog, latestId } from './changelog.js';

// Lazy-only tabs: fetched on first navigation, not at page load.
// (OverviewTab: ~20 KB — has the usage poller + chart; it isn't needed
// until the user opens the Overview tab.)
const OverviewTab = defineAsyncComponent(() => import('./components/OverviewTab.js'));
const ApiKeysTab = defineAsyncComponent(() => import('./components/ApiKeysTab.js'));
const ShortlinkManager = defineAsyncComponent(() => import('./components/ShortlinkManager.js'));

// Shared placeholder shown while a lazy tab's chunk downloads. On
// typical mobile 4G this is rarely longer than one frame, but the
// placeholder keeps layout stable (same height band as a tab).
function renderLazyPlaceholder(label) {
  return h('div', { class: 'lazy-placeholder', role: 'status', 'aria-label': `Loading ${label}…` }, [
    h('span', { class: 'lazy-spinner' }),
    h('span', {}, `Loading ${label}…`),
  ]);
}

const LS_RECENT = 'rex.recent';
const LS_ONBOARDING = 'rex.onboardingSeen';
const LS_CHANGELOG = 'rex.changelogSeen';
const RECENT_MAX = 12;

/**
 * Read-only recent-request log, persisted in localStorage.
 *
 * The backend has no "request history" endpoint — usage is a single
 * daily counter (/api/me/usage). Recording each playground execution
 * client-side is what makes the Overview's "Recent Requests" log and
 * the 7-day chart possible without a schema change. A server-side
 * history API (an audit-log endpoint) is the right long-term fix; this
 * gives the UX today at zero backend cost.
 */
function loadRecent() {
  try {
    const raw = localStorage.getItem(LS_RECENT);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.slice(-RECENT_MAX) : [];
  } catch { return []; }
}

function pushRecent(entry) {
  try {
    const arr = loadRecent();
    arr.push({
      method: entry.method,
      path: entry.path,
      status: entry.status,
      elapsedMs: entry.elapsedMs,
      ts: Date.now(),
    });
    localStorage.setItem(LS_RECENT, JSON.stringify(arr.slice(-RECENT_MAX)));
  } catch { /* quota errors are fine — log is non-critical */ }
}

/**
 * Onboarding checklist — 3 activation steps shown once on first login.
 *
 * Stored server-side nowhere (localStorage flag), and each item's done
 * state derives from REAL runtime state rather than manual ticks:
 *   copyKey   — the device has a cached X-API-Key
 *   firstCall — at least one request has been recorded locally
 *   explored  — user clicked "View docs" from the checklist itself
 * Dismissing is also permanent per device.
 */
function checklistState(auth, recentCount) {
  return {
    seen: localStorage.getItem(LS_ONBOARDING) === '1',
    items: [
      { id: 'copyKey', title: 'Copy your API key', hint: 'Open the API Keys tab and copy your key to the clipboard.', done: !!auth.state.apiKey },
      { id: 'firstCall', title: 'Make your first request', hint: 'Try any endpoint from the playground — we\u2019ll log it here automatically.', done: recentCount > 0 },
      { id: 'explored', title: 'Explore the documentation', hint: 'Open the endpoint browser to see every parameter and example.', done: false, action: '/dashboard#endpoints' },
    ],
  };
}

const App = {
  name: 'App',
  setup() {
    const auth = useAuth();
    const openapi = useOpenApi();
    const client = new ApiClient(() => auth.snapshot());

    // Tab is addressable: /dashboard#overview links straight to it, which
    // the avatar menu relies on. Endpoints stays the default.
    const TAB_BY_HASH = {
      '#overview': '__overview__',
      '#endpoints': '',
      '#keys': '__apikeys__',
      '#shortlinks': '__shortlinks__',
    };
    const activeTag = ref(TAB_BY_HASH[window.location.hash] ?? '');
    const openOp = ref(null);
    const onboardingDismissed = ref(localStorage.getItem(LS_ONBOARDING) === '1');
    // Start empty. The server log is the source of truth; seeding this from
    // localStorage painted yesterday's playground clicks first and then got
    // replaced a moment later, which looked like the panel resetting itself on
    // every load. The local list is only a fallback for offline/anon.
    const recent = ref(auth.isAuthenticated.value ? [] : loadRecent());
    // Shown after mount, only when this release hasn't been acknowledged.
    const changelogOpen = ref(false);
    const changelogEntries = ref([]);

    const toasts = ref([]); // { id, kind:'ok'|'err', text }
    let toastSeq = 0;
    function toast(kind, text, ttl = 3500) {
      const id = ++toastSeq;
      toasts.value.push({ id, kind, text });
      setTimeout(() => {
        toasts.value = toasts.value.filter((t) => t.id !== id);
      }, ttl);
    }

    /** Record a request into the local log + Overview log + onboarding. */
    function recordRequest(entry) {
      pushRecent(entry);
      recent.value = loadRecent();
      // Pull the server row once the request has been written.
      setTimeout(() => void loadServerRecent(), 1200);
    }

    /**
     * Recent requests come from the server now.
     *
     * Until the request_log table existed, this panel was a localStorage
     * mirror of playground clicks — a request from a bot never appeared, which
     * read as the log being broken. /api/me/requests returns the real thing;
     * the local list stays as an instant optimistic entry so the panel reacts
     * the moment a request is sent, before the round-trip completes.
     */
    let recentTimer = null;
    const recentRefreshedAt = ref(0);

    async function loadServerRecent() {
      if (!auth.isAuthenticated.value) return;
      try {
        if (!auth.state.jwt) return;
        const res = await fetch('/api/me/requests/?limit=12', {
          headers: {
            accept: 'application/json',
            Authorization: `Bearer ${auth.state.jwt}`,
          },
        });
        if (!res.ok) return;
        const json = await res.json();
        const rows = Array.isArray(json?.data) ? json.data : [];
        if (!rows.length) return;

        recent.value = rows.map((r) => ({
          method: r.method,
          path: r.path,
          status: r.status,
          elapsedMs: r.durationMs,
          ts: Date.parse(r.createdAt) || Date.now(),
          server: true,
        }));
        recentRefreshedAt.value = Date.now();
      } catch {
        // Offline or the endpoint is not deployed yet: the local log still shows.
      }
    }

    // Auth resolves asynchronously; once a JWT exists the local list is stale
    // and must not be shown alongside server rows.
    watch(() => auth.isAuthenticated.value, (yes) => {
      if (yes) {
        recent.value = [];
        void loadServerRecent();
      }
    });

    onMounted(async () => {
      void loadServerRecent();
      // Poll every 30s: without this the panel only ever showed requests this
      // tab made, so traffic from a bot never appeared until a manual reload.
      if (!recentTimer) {
        recentTimer = window.setInterval(() => void loadServerRecent(), 30_000);
      }
      // Changelog: one modal per release. localStorage holds the last id the
      // visitor dismissed, so publishing a new entry re-opens it for everyone.
      changelogEntries.value = await loadChangelog();
      if (localStorage.getItem(LS_CHANGELOG) !== latestId(changelogEntries.value)) {
        changelogOpen.value = true;
      }
      await openapi.load();
      // init() is no-op when there's no JWT in localStorage; otherwise
      // confirms the token + pulls fresh user/usage. Kicked off after
      // openapi.load so the spec is ready by the time the user clicks
      // a card (avoids a small race on slow connections).
      auth.init();
    });


    const HASH_BY_TAB = {
      '__overview__': '#overview',
      '': '#endpoints',
      '__apikeys__': '#keys',
      '__shortlinks__': '#shortlinks',
    };

    function onSelectTag(t) {
      activeTag.value = t;
      const hash = HASH_BY_TAB[t];
      if (hash && window.location.hash !== hash) {
        history.replaceState(null, '', hash);
      }
    }

    // Clicking an in-page link like /dashboard#overview never reloads, so
    // the tab has to react to the hash change itself.
    function onHashChange() {
      const t = TAB_BY_HASH[window.location.hash];
      if (t !== undefined) activeTag.value = t;
    }
    onMounted(() => window.addEventListener('hashchange', onHashChange));
    onBeforeUnmount(() => {
      window.removeEventListener('hashchange', onHashChange);
      if (recentTimer) clearInterval(recentTimer);
    });

    // --- Onboarding ---------------------------------------------------

    function onboardingMarkExplored() {
      const state = checklistState(auth, recent.value.length);
      const explored = state.items.find((i) => i.id === 'explored');
      if (explored) explored.done = true;
    }

    function dismissOnboarding() {
      onboardingDismissed.value = true;
      localStorage.setItem(LS_ONBOARDING, '1');
    }

    // --- Derived tab labels -------------------------------------------

    const tabLabels = computed(() => ({
      '__overview__': 'Overview',
      '': 'Endpoints',
      '__apikeys__': 'API Keys',
      '__shortlinks__': 'Shortlinks',
    }));

    // --- Render -------------------------------------------------------

    function renderTopbar() {
      // Now shown at every width: it carries the account menu that used
      // to live at the foot of the sidebar.
      return h('header', { class: 'topbar-mobile' }, [
        h('a', { class: 'brand', href: '/', style: 'text-decoration:none' }, [
          h('span', { class: 'brand-mark' }, '//'),
          h('span', { class: 'brand-name' }, 'Rex API'),
        ]),
        h('div', { class: 'topbar-right' }, [
          auth.isAuthenticated.value && auth.state.usage && h('span', { class: 'topbar-quota' }, [
            h('span', { class: 'topbar-quota-dot' }),
            (auth.state.usage.used ?? 0) + ' / ' + (auth.state.usage.limit ?? 0),
          ]),
          h(NotificationBell, { onOpenChangelog: openChangelog }),
          h(UserMenu),
        ]),
      ]);
    }

    /**
     * Tab bar — replaces the previous implicit "sidebar is the nav" model
     * with an explicit workspace navigator. The Overview tab is the new
     * entry point (analytics), Endpoints keeps the existing playground,
     * API Keys moves key management out of /profile, Shortlinks keeps
     * the existing manager.
     */
    function renderTabBar() {
      const tabs = ['__overview__', '', '__apikeys__', '__shortlinks__'];
      return h('nav', { class: 'tabbar', 'aria-label': 'Dashboard tabs' }, [
        ...tabs.map((t) => {
          const active = activeTag.value === t;
          return h('button', {
            class: ['tab-btn', active && 'active'],
            'aria-current': active ? 'page' : undefined,
            onClick: () => onSelectTag(t),
          }, tabLabels.value[t]);
        }),
      ]);
    }

    /** Onboarding checklist banner — shown once until dismissed. */
    function renderOnboarding() {
      if (onboardingDismissed.value) return null;
      if (!auth.isAuthenticated.value) return null;

      const state = checklistState(auth, recent.value.length);
      const allDone = state.items.every((i) => i.done);
      if (allDone && !state.items.some((i) => i.action)) return null;

      return h('section', { class: 'onboarding', 'aria-label': 'Getting started checklist' }, [
        h('div', { class: 'onboarding-head' }, [
          h('div', { class: 'onboarding-title' }, [
            h('span', { class: 'onboarding-icon' }, '☑'),
            h('strong', {}, 'Welcome, @' + (auth.state.user?.username ?? 'there') + ' — finish setting up in 3 steps'),
          ]),
          h('button', {
            class: 'onboarding-dismiss',
            'aria-label': 'Dismiss checklist',
            onClick: dismissOnboarding,
          }, '✕'),
        ]),
        h('ol', { class: 'onboarding-list' }, state.items.map((item, idx) =>
          h('li', { class: 'onboarding-item' }, [
            h('span', { class: ['onboarding-step', item.done && 'done'] }, item.done ? '✓' : String(idx + 1)),
            h('div', { class: 'onboarding-copy' }, [
              h('span', { class: ['onboarding-title-text', item.done && 'done'] }, item.title),
              h('span', { class: 'onboarding-hint' }, item.hint),
            ]),
            item.action
              ? h('button', {
                  class: 'btn sm primary',
                  onClick: () => {
                    onboardingMarkExplored();
                    onSelectTag('');
                  },
                }, 'Explore endpoints')
              : h('span', { class: 'onboarding-action' }, item.done ? 'Done' : ''),
          ]),
        )),
      ]);
    }

    function dismissChangelog() {
      changelogOpen.value = false;
      localStorage.setItem(LS_CHANGELOG, latestId(changelogEntries.value));
    }

    /** Opened from the bell — refreshes first so a new post is included. */
    async function openChangelog() {
      changelogEntries.value = await loadChangelog();
      changelogOpen.value = true;
    }

    /**
     * Release-notes modal. One entry per version, newest first; the whole list
     * is shown so someone returning after a few weeks sees what they missed.
     * Uses the shared .overlay/.modal classes from the endpoint playground.
     */
    function renderChangelog() {
      if (!changelogOpen.value) return null;

      return h('div', {
        class: 'overlay',
        role: 'presentation',
        onClick: (e) => { if (e.target === e.currentTarget) dismissChangelog(); },
      }, [
        h('div', {
          class: 'modal changelog-modal',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': 'changelog-title',
        }, [
          h('div', { class: 'modal-head' }, [
            h('div', { class: 'title' }, [
              h('h2', { id: 'changelog-title' }, 'Yang baru di Rex API'),
              h('div', { class: 'desc' }, 'Ringkasan pembaruan terbaru. Muncul sekali per rilis.'),
            ]),
            h('button', {
              class: 'modal-close',
              'aria-label': 'Tutup',
              onClick: dismissChangelog,
            }, '\u2715'),
          ]),
          h('div', { class: 'modal-body changelog-body' },
            changelogEntries.value.map((entry) => h('section', { class: 'changelog-entry', key: entry.id }, [
              h('div', { class: 'changelog-head' }, [
                h('strong', { class: 'changelog-title' }, entry.title),
                h('span', { class: 'changelog-date' }, entry.date),
              ]),
              h('ul', { class: 'changelog-list' },
                entry.items.map((line, i) => h('li', { key: i }, line)),
              ),
            ])),
          ),
          h('div', { class: 'modal-foot' }, [
            h('button', {
              class: 'btn',
              onClick: () => {
                // Same tab: dismiss the modal (which also records the release
                // as seen), then switch to the endpoint tab in place. Opening
                // a second tab left the modal sitting open behind it.
                dismissChangelog();
                onSelectTag('');
              },
            }, 'Jelajahi endpoint'),
            h('button', { class: 'btn primary', onClick: dismissChangelog }, 'Mengerti'),
          ]),
        ]),
      ]);
    }

    function renderMain() {
      if (openapi.state.loading) {
        return h('div', { class: 'empty' }, 'Loading API spec…');
      }
      // NOTE: a failed spec load no longer blocks the whole dashboard.
      // Overview, API Keys and Shortlinks don't need the OpenAPI spec at
      // all, so we only show the error on the Endpoints tab (the one
      // consumer). The banner doubles as a retry — click it to reload.
      if (openapi.state.error && activeTag.value === '') {
        return h('div', { class: 'empty' }, [
          'Failed to load the API spec: ' + openapi.state.error + ' — if you just updated the dashboard, do a hard refresh (Ctrl+Shift+R). ',
          ' ',
          h('a', { href: '#', onClick: (e) => { e.preventDefault(); void openapi.load(); }, style: 'color:var(--accent)' }, 'Retry'),
        ]);
      }
      if (activeTag.value === '__overview__') {
        return h(OverviewTab, {
          auth,
          client,
          recent: recent.value,
          openapi,
          onToast: ({ kind, text }) => toast(kind, text),
          onSelectTag,
        });
      }
      if (activeTag.value === '__apikeys__') {
        return h(ApiKeysTab, {
          auth,
          onToast: ({ kind, text }) => toast(kind, text),
        });
      }
      if (activeTag.value === '__shortlinks__') {
        return h(ShortlinkManager, {
          onToast: ({ kind, text }) => toast(kind, text),
        });
      }
      // Tree + inline detail replaces the card grid; the modal path is
      // kept below but no longer reachable, so reverting is one line.
      return h(EndpointBrowser, {
        groups: openapi.groups.value,
        activeTag: activeTag.value,
        securitySchemes: openapi.securitySchemes.value,
        apiClient: client,
        onResult: (entry) => recordRequest(entry),
      });
    }

    // The endpoint tree already lists every category, so the nav sidebar
    // would repeat it. Hide the sidebar on that tab only — the other tabs
    // still need it for Shortlinks and the account card.
    return () =>
      // Single-column everywhere: the topbar carries navigation and the
      // account menu, so there is no sidebar left to lay out.
      h('div', { class: 'layout layout-no-sidebar' }, [
        renderTopbar(),


        h('main', { class: 'main' }, [
          renderTabBar(),
          renderOnboarding(),
          renderMain(),
        ]),

        // Modal — keyed on op so re-opening a different endpoint cleanly
        // remounts (clears form + result without manual reset wiring).
        openOp.value && h(TryItModal, {
          key: openOp.value.method + ' ' + openOp.value.path,
          op: openOp.value,
          securitySchemes: openapi.securitySchemes.value,
          apiClient: client,
          onResult: (entry) => recordRequest(entry),
          onClose: () => (openOp.value = null),
        }),

        // Release notes (once per changelog id)
        renderChangelog(),

        // Toasts
        h('div', { class: 'toasts' }, toasts.value.map((t) =>
          h('div', { class: 'toast ' + t.kind, key: t.id }, t.text),
        )),
      ]);
  },
};

createApp(App).mount('#app');
