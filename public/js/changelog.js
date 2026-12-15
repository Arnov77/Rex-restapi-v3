/**
 * "What's new" changelog shown once per release as a modal on the dashboard.
 *
 * Entries are newest-first. Keep `id` stable between edits — it is only used
 * to remember what the visitor has already seen, and an id changes only when a
 * brand-new entry is added. Adding an entry therefore re-shows the modal, while
 * fixing a typo in an existing one does not.
 */
export const CHANGELOG = [
  {
    id: '2026-12-15-media-and-lyrics',
    date: '15 Des 2026',
    title: 'Pemutar video & audio di playground',
    items: [
      'Hasil endpoint video/audio (brat v2, TTS, dan lainnya) kini diputar langsung di dashboard — tidak perlu URL lagi.',
      'Endpoint lirik disederhanakan: cukup satu field q, bisa judul lagu, "artis - judul", atau link Spotify.',
      'Lirik otomatis ber-timestamp; tambahkan synced=false untuk lirik polos.',
    ],
  },
  {
    id: '2026-12-15-mlbb-spotify',
    date: '15 Des 2026',
    title: 'MLBB card, Spotify metadata, achievement',
    items: [
      'Generator kartu MLBB: 3 template, pilihan medal (MVP, gold, silver, bronze), hero by nama/skin.',
      'Spotify metadata bisa pakai URL atau nama artis/album/lagu.',
      'Achievement Minecraft dirender via skinmc, ikon dipilih dari 39 nama.',
    ],
  },
];

/** Highest id the visitor should be considered to have seen. */
export const LATEST_CHANGELOG_ID = CHANGELOG[0].id;
