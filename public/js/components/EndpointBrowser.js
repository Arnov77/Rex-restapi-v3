/**
 * EndpointBrowser — tree + detail, replacing the card grid and modal.
 *
 * Keeps the selected operation here so the tree and the detail pane stay
 * in sync, and auto-picks the first endpoint so the pane is never blank
 * on arrival.
 */

import { h, ref, watch, onMounted } from 'vue';
import EndpointTree from './EndpointTree.js';
import EndpointDetail from './EndpointDetail.js';

export default {
  name: 'EndpointBrowser',
  props: {
    groups: { type: Array, required: true },
    activeTag: { type: String, default: '' },
    securitySchemes: { type: Object, required: true },
    apiClient: { type: Object, required: true },
  },
  emits: ['result'],
  setup(props, { emit }) {
    const selected = ref(null);
    const mobileView = ref('tree'); // 'tree' | 'detail'

    function visibleGroups() {
      return props.activeTag
        ? props.groups.filter((g) => g.tag === props.activeTag)
        : props.groups;
    }

    /**
     * The open endpoint survives a reload.
     *
     * The selection lives in the URL hash (`#endpoints?op=GET /api/x`), so a
     * refresh, a shared link and the back button all land on the same endpoint
     * instead of snapping back to the first one. Array order everywhere, so
     * lookups are safe even when the spec reloads.
     */
    function opKey(op) {
      return op ? `${op.method} ${op.path}` : '';
    }

    /**
     * Readable URL form: /api/maker/achievement/ with GET becomes
     * `#endpoints/get/api/maker/achievement`. Slashes stay as they are instead
     * of turning into %2F, and the method is lowercase, so a pasted link looks
     * like a path rather than an encoded blob.
     *
     * The last segment is ambiguous (a path can end without a trailing slash),
     * so the method is the FIRST segment and the rest is the path verbatim.
     */
    function opSlug(op) {
      if (!op) return '';
      const path = (op.path || '').replace(/^\/+/, '').replace(/\/+$/, '');
      return `${op.method.toLowerCase()}/${path}`;
    }

    function opFromSlug(slug) {
      if (!slug) return null;
      const clean = slug.replace(/^\/+/, '');
      const firstSlash = clean.indexOf('/');
      const method = (firstSlash === -1 ? clean : clean.slice(0, firstSlash)).toUpperCase();
      const rest = firstSlash === -1 ? '' : clean.slice(firstSlash + 1);

      return visibleGroups()
        .flatMap((g) => g.ops)
        .find((o) => {
          if (o.method !== method) return false;
          const p = (o.path || '').replace(/^\/+/, '').replace(/\/+$/, '');
          return p === rest;
        }) ?? null;
    }

    function readOpFromHash() {
      const h = window.location.hash;
      const at = h.indexOf('?op=');
      if (at === -1) return null;
      // Supports the readable slug and the older percent-encoded "GET /path"
      // form, so links already shared keep working.
      const raw = decodeURIComponent(h.slice(at + 4));
      return opFromSlug(raw) ?? (() => {
        const byKey = visibleGroups().flatMap((g) => g.ops).find((o) => opKey(o) === raw);
        return byKey ?? null;
      })();
    }

    function writeOpToHash(op) {
      const base = window.location.hash.split('?')[0] || '#endpoints';
      const next = op ? `${base}?op=${opSlug(op)}` : base;
      if (window.location.hash !== next) {
        history.replaceState(null, '', next);
      }
    }

    // Land on the endpoint from the URL, else the first op of the first folder.
    function pickDefault() {
      const fromHash = readOpFromHash();
      if (fromHash) { selected.value = fromHash; return; }

      const g = visibleGroups()[0];
      const first = g && g.ops[0];
      if (!first) { selected.value = null; return; }

      const stillThere = selected.value
        && visibleGroups().some((grp) => grp.ops.some(
          (o) => opKey(o) === opKey(selected.value)));
      if (!stillThere) selected.value = first;
    }
    watch(() => [props.activeTag, props.groups.length], pickDefault, { immediate: true });

    // Back/forward within the dashboard, or a pasted link.
    function onHashChange() {
      const fromHash = readOpFromHash();
      if (fromHash) { selected.value = fromHash; mobileView.value = 'detail'; }
    }
    onMounted(() => window.addEventListener('hashchange', onHashChange));

    function onSelect(op) {
      selected.value = op;
      mobileView.value = 'detail';
      writeOpToHash(op);
    }

    return () =>
      h('div', { class: 'browser' + (mobileView.value === 'detail' ? ' show-detail' : '') }, [
        h('div', { class: 'browser-tree' }, [
          h(EndpointTree, {
            groups: props.groups,
            activeTag: props.activeTag,
            selected: selected.value,
            onSelect,
          }),
        ]),

        h('div', { class: 'browser-detail' }, [
          h('button', {
            type: 'button',
            class: 'browser-back',
            onClick: () => (mobileView.value = 'tree'),
          }, '← Daftar endpoint'),

          selected.value
            ? h(EndpointDetail, {
                key: selected.value.method + ' ' + selected.value.path,
                op: selected.value,
                securitySchemes: props.securitySchemes,
                apiClient: props.apiClient,
                onResult: (entry) => emit('result', entry),
              })
            : h('div', { class: 'empty' }, 'Pilih endpoint di sebelah kiri.'),
        ]),
      ]);
  },
};
