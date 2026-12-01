/**
 * Current date and time in WIB (Asia/Jakarta, UTC+7) for prompts.
 *
 * The container runs in UTC, so `new Date().toLocaleString()` would hand the
 * model a time that is 7 hours off and a date that is wrong for part of the
 * evening. Formatting through `timeZone` keeps it correct all year round
 * (Indonesia has no DST, but this stays right if that ever changes).
 */
const TIME_ZONE = 'Asia/Jakarta';
const DAY_NAMES = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const MONTH_NAMES = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

export function wibNow(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONE,
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    year: 'numeric',
    hour12: false,
  }).formatToParts(date);

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));

  const day = get('day');
  const month = MONTH_NAMES[Number(get('month')) - 1];
  const hour = get('hour') === '24' ? '00' : get('hour');

  return `${DAY_NAMES[weekday] ?? ''}, ${day} ${month} ${get('year')} pukul ${hour}.${get('minute')} WIB`;
}
