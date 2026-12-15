/**
 * Changelog data for the dashboard bell and the "what's new" modal.
 *
 * Primary source is GET /api/changelog (rows maintained from /admin). The
 * bundled FALLBACK list keeps the bell useful when that request fails — a
 * fresh clone without the table yet, or an offline cache.
 *
 * Entry ids are stable: the modal and the bell remember the newest id they
 * showed, so publishing a new entry re-announces it to everyone.
 */

export const FALLBACK_CHANGELOG = [
  {
    id: '2026-12-15-media-and-lyrics',
    date: '15 Des 2026',
    title: 'Pemutar video & audio di playground',
    items: [
      'Hasil endpoint video/audio (brat v2, TTS, dan lainnya) kini diputar langsung di dashboard.',
      'Endpoint lirik disederhanakan: cukup satu field q — judul lagu, "artis - judul", atau link Spotify.',
      'Lirik otomatis ber-timestamp; tambahkan synced=false untuk lirik polos.',
    ],
  },
  {
    id: '2026-12-15-mlbb-spotify',
    date: '15 Des 2026',
    title: 'MLBB card, Spotify metadata, achievement',
    items: [
      'Generator kartu MLBB: 3 template, pilihan medal, hero by nama/skin.',
      'Spotify metadata bisa pakai URL atau nama artis/album/lagu.',
      'Achievement Minecraft dirender via skinmc, ikon dipilih dari 39 nama.',
    ],
  },
];

/** Kept for callers that only need the bundled list. */
export const CHANGELOG = FALLBACK_CHANGELOG;

function formatDate(row) {
  if (row.date) return row.date;
  if (!row.created_at) return '';
  try {
    return new Date(row.created_at).toLocaleDateString('id-ID', {
      day: 'numeric', month: 'short', year: 'numeric',
    });
  } catch { return ''; }
}

/** Map an API row onto the { id, date, title, items[] } the UI renders. */
function normalise(row) {
  return {
    id: row.id,
    date: formatDate(row),
    title: row.title,
    items: row.body ? [row.body] : [],
  };
}

/**
 * Live list with a bundled fallback. Resolves to an array, never throws, so the
 * dashboard can render the bell on first paint without waiting.
 */
export async function loadChangelog() {
  let rows = [];
  try {
    const res = await fetch('/api/changelog/?limit=20', {
      headers: { accept: 'application/json' },
    });
    if (res.ok) {
      const json = await res.json();
      rows = Array.isArray(json?.data) ? json.data : [];
    }
  } catch {
    /* offline or endpoint down — bundled entries below still render */
  }

  const live = rows.map(normalise);

  // Merge, don't replace. Bundled entries are history that was never migrated
  // into the table; dropping them the moment the DB has one row would make
  // older releases vanish. An API row with the same title supersedes the
  // bundled copy, so editing a note from /admin still wins.
  const liveTitles = new Set(live.map((e) => e.title.toLowerCase().trim()));
  const kept = FALLBACK_CHANGELOG.filter(
    (e) => !liveTitles.has(e.title.toLowerCase().trim()) && !live.some((l) => l.id === e.id),
  );

  return [...live, ...kept];
}

/** Newest id, used as the "seen" marker by the modal and the bell. */
export function latestId(entries) {
  return entries?.[0]?.id ?? '';
}

/** Back-compat constant for anything importing the bundled list directly. */
export const LATEST_CHANGELOG_ID = FALLBACK_CHANGELOG[0].id;
