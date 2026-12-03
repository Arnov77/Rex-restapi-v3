"""
Service internal (localhost-only) yang membungkus logic downloader
DeezLoad (Telethon userbot) jadi HTTP endpoint, supaya bisa dipanggil
dari Fastify (Rex REST API v3) tanpa perlu spawn proses Python baru
tiap request.

Endpoint:
    POST /download          -> cari lagu lewat inline query (query + artist)
    POST /download/spotify  -> kirim link Spotify (track) langsung ke bot
    POST /download/spotify/collection -> album/playlist Spotify (klik GET ALL)
    GET  /file/{token}      -> ambil file hasil unduhan (token signed 1 jam)
    GET  /health

Jalankan dengan:
    uvicorn deezload_service:app --host 127.0.0.1 --port 8001

WAJIB di-bind ke 127.0.0.1 saja (jangan 0.0.0.0) — service ini TIDAK
dirancang untuk diakses langsung dari internet. Fastify di VPS yang
sama yang jadi satu-satunya pemanggil, lewat header X-Internal-Secret.
"""

import asyncio
import base64
import hashlib
import hmac
import logging
import mimetypes
import os
import re
import time
from contextlib import asynccontextmanager
from difflib import SequenceMatcher
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel
from telethon import TelegramClient, events

from dotenv import load_dotenv
load_dotenv(Path(__file__).resolve().parent / '.env')

# ==========================================
# KONFIGURASI
# ==========================================
API_ID = int(os.environ.get('TG_API_ID', '12345678'))
API_HASH = os.environ.get('TG_API_HASH', 'xxxxxxxx')
BOT_USERNAME = '@deezload2bot'
SESSION_NAME = os.environ.get('TG_SESSION_NAME', 'sesi_scraper')
DOWNLOAD_DIR = Path(os.environ.get('DEEZLOAD_DOWNLOAD_DIR', '/root/rex-api/downloads'))

INTERNAL_SECRET = os.environ.get('DEEZLOAD_INTERNAL_SECRET')

MAX_CONCURRENT_TELEGRAM_OPS = int(os.environ.get('DEEZLOAD_MAX_CONCURRENT', '3'))

# Batas jumlah lagu per album/playlist (GET ALL). Playlist yang
# "Total tracks"-nya lebih dari ini ditolak sebelum tombol diklik.
MAX_TRACK_KOLEKSI = int(os.environ.get('DEEZLOAD_MAX_TRACKS', '30'))

# Jumlah file yang diunduh bersamaan (album/playlist). Naikkan pelan-pelan,
# kalau terlalu tinggi Telegram bisa kena FloodWait.
MAX_UNDUH_PARALEL = int(os.environ.get('DEEZLOAD_PARALLEL_DOWNLOAD', '2'))

# Download berpart (gaya IDM): satu file dipecah jadi N part yang ditarik
# bersamaan. Total koneksi aktif kira-kira MAX_UNDUH_PARALEL x JUMLAH_PART.
JUMLAH_PART = int(os.environ.get('DEEZLOAD_PARTS', '6'))
MIN_UKURAN_BERPART = int(os.environ.get('DEEZLOAD_MIN_PART_SIZE', str(4 * 1024 * 1024)))
PART_CHUNK = 512 * 1024  # ukuran satu request; batas offset part dibuat kelipatan ini

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(levelname)s] %(message)s',
    datefmt='%H:%M:%S',
)
log = logging.getLogger('deezload-service')

client = TelegramClient(SESSION_NAME, API_ID, API_HASH)
semaphore = asyncio.Semaphore(MAX_CONCURRENT_TELEGRAM_OPS)
semaphore_unduh = asyncio.Semaphore(MAX_UNDUH_PARALEL)

# Path yang sedang ditulis, supaya dua file bernama sama (saat paralel)
# tidak saling menimpa.
_sedang_diunduh: set[Path] = set()

SPOTIFY_RE = re.compile(
    r'https?://open\.spotify\.com/(?:intl-[a-z]+/)?(track|album|playlist)/([A-Za-z0-9]+)'
)

_RE_GET_ALL = re.compile(r'get\s*all', re.IGNORECASE)

# Flow Spotify dikirim sebagai pesan biasa ke chat bot, jadi balasan
# tidak bisa dipisah per-request. Serialize supaya balasan gak ketuker.
spotify_lock = asyncio.Lock()

_verifikasi_terakhir: float = 0.0


# ==========================================
# FILE TOKEN (signed, 1 jam TTL)
# ==========================================
def _buat_file_token(file_path: str) -> str:
    exp = int(time.time()) + 3600
    encoded_path = base64.urlsafe_b64encode(file_path.encode()).decode()
    payload = f"{encoded_path}:{exp}"
    sig = hmac.new(INTERNAL_SECRET.encode(), payload.encode(), hashlib.sha256).hexdigest()
    return f"{encoded_path}.{exp}.{sig}"


def _verifikasi_file_token(token: str) -> str | None:
    try:
        parts = token.rsplit('.', 2)
        if len(parts) != 3:
            return None
        encoded_path, exp_str, sig = parts
        exp = int(exp_str)
        if time.time() > exp:
            return None
        payload = f"{encoded_path}:{exp}"
        expected_sig = hmac.new(INTERNAL_SECRET.encode(), payload.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected_sig):
            return None
        file_path = base64.urlsafe_b64decode(encoded_path.encode()).decode()
        return file_path
    except Exception:
        return None


# ==========================================
# LOGIC DOWNLOADER (INLINE QUERY)
# ==========================================
def _skor_kemiripan(teks: str, query: str) -> float:
    return SequenceMatcher(None, teks.lower(), query.lower()).ratio()


def _kemungkinan_album(item) -> bool:
    """Deteksi album/playlist dari suffix di TITLE, bukan tebak-tebakan
    dari description. Terbukti dari observasi langsung: hasil album
    judulnya diakhiri "(Album)", misal "Komang (Album)" — sedangkan
    track individual judulnya polos tanpa suffix itu.

    Sekalian jaga-jaga buat suffix serupa yang mungkin dipakai bot ini
    untuk tipe non-track lain (Playlist/EP/dst) — kalau ternyata ada
    pola lain yang kelewat, kabari biar ditambahin ke daftar ini.
    """
    title = (item.title or '').lower()
    return bool(re.search(r'\((album|playlist|ep)\)\s*$', title))


def _skor_kandidat(item, query: str, artist: str | None = None) -> float:
    query_lower = query.lower()
    kata_query = set(query_lower.split())

    title = (item.title or '').lower()
    desc = (item.description or '').lower()
    teks_gabung = f'{title} {desc}'

    title_coverage = len(kata_query & set(title.split())) / max(len(kata_query), 1)
    ratio = _skor_kemiripan(teks_gabung, query_lower)

    artist_bonus = 0.0
    if artist:
        kata_artist = artist.lower().split()
        cocok = sum(1 for k in kata_artist if k in desc)
        artist_bonus = (cocok / max(len(kata_artist), 1)) * 0.8

    return (title_coverage * 0.5) + (ratio * 0.2) + artist_bonus


def pilih_hasil_audio(hasil, query: str, artist: str | None = None):
    if not hasil:
        return None

    kandidat_media = [item for item in hasil if item.type in ('audio', 'document', 'file')]
    target = kandidat_media if kandidat_media else hasil

    # Buang hasil yang title-nya kelihatan album/playlist/EP — filter
    # ini reliable (bukan tebakan) karena bot ini konsisten nambahin
    # suffix "(Album)" dkk di title untuk tipe non-track.
    non_album = [item for item in target if not _kemungkinan_album(item)]
    if non_album:
        target = non_album

    target.sort(key=lambda item: _skor_kandidat(item, query, artist), reverse=True)
    terbaik = target[0]
    log.info(f'    -> Dipilih: "{terbaik.title}" - {terbaik.description} (artist: {artist})')
    return terbaik


def _punya_audio(msg) -> bool:
    return bool(msg and (msg.document or msg.audio))


def _durasi(pesan) -> int | None:
    """Durasi audio (detik) dari metadata file Telegram."""
    try:
        d = getattr(pesan.file, 'duration', None)
        return int(d) if d else None
    except Exception:
        return None


async def tunggu_pesan_audio(pesan_klik, timeout: int = 90):
    loop = asyncio.get_event_loop()
    fut: asyncio.Future = loop.create_future()

    async def handler(event):
        msg = event.message
        if msg.id != pesan_klik.id:
            return
        if _punya_audio(msg) and not fut.done():
            fut.set_result(msg)

    client.add_event_handler(handler, events.NewMessage(chats=BOT_USERNAME))
    client.add_event_handler(handler, events.MessageEdited(chats=BOT_USERNAME))

    try:
        if _punya_audio(pesan_klik):
            return pesan_klik

        async def poll_manual():
            while True:
                await asyncio.sleep(2)
                msg = await client.get_messages(BOT_USERNAME, ids=pesan_klik.id)
                if msg and _punya_audio(msg):
                    if not fut.done():
                        fut.set_result(msg)
                    return

        poll_task = asyncio.ensure_future(poll_manual())
        try:
            return await asyncio.wait_for(fut, timeout=timeout)
        finally:
            poll_task.cancel()
    except asyncio.TimeoutError:
        return None
    finally:
        client.remove_event_handler(handler, events.NewMessage(chats=BOT_USERNAME))
        client.remove_event_handler(handler, events.MessageEdited(chats=BOT_USERNAME))


class HasilUnduhan(BaseModel):
    file_path: str
    file_name: str
    title: str | None = None
    description: str | None = None
    duration: int | None = None  # detik


async def _unduh_berpart(pesan_audio, dest_path: Path, ukuran: int) -> None:
    """Download satu file dalam beberapa part paralel, tiap part ditulis
    langsung ke offset-nya (os.pwrite) di file tujuan."""
    total_chunk = -(-ukuran // PART_CHUNK)
    jumlah = min(JUMLAH_PART, total_chunk)
    per_part = -(-total_chunk // jumlah)

    fd = os.open(dest_path, os.O_RDWR | os.O_CREAT | os.O_TRUNC, 0o644)
    ditulis = 0
    try:
        os.ftruncate(fd, ukuran)

        async def satu_part(awal_chunk: int, n_chunk: int):
            nonlocal ditulis
            pos = awal_chunk * PART_CHUNK
            # NB: `limit` di iter_download = jumlah chunk, bukan byte
            async for chunk in client.iter_download(
                pesan_audio,
                offset=pos,
                limit=n_chunk,
                request_size=PART_CHUNK,
                file_size=ukuran,
            ):
                os.pwrite(fd, bytes(chunk), pos)
                pos += len(chunk)
                ditulis += len(chunk)

        tugas = [
            asyncio.ensure_future(satu_part(i * per_part, min(per_part, total_chunk - i * per_part)))
            for i in range(jumlah)
            if i * per_part < total_chunk
        ]
        try:
            await asyncio.gather(*tugas)
        except BaseException:
            for t in tugas:
                t.cancel()
            await asyncio.gather(*tugas, return_exceptions=True)
            raise
    finally:
        os.close(fd)

    if ditulis != ukuran:
        raise RuntimeError(f'ukuran tidak cocok: {ditulis}/{ukuran} byte')


async def download_cepat(pesan_audio, dest_dir: Path) -> Path | None:
    try:
        if pesan_audio.document:
            media = pesan_audio.document
            filename = None
            for attr in media.attributes:
                if hasattr(attr, 'file_name'):
                    filename = attr.file_name
                    break
            if not filename:
                filename = f'audio_{media.id}.flac'
        else:
            filename = f'audio_{pesan_audio.id}.flac'

        dest_path = dest_dir / filename
        dest_dir.mkdir(parents=True, exist_ok=True)

        # Nama sama sedang ditulis task lain -> tambahkan id pesan
        if dest_path in _sedang_diunduh:
            dest_path = dest_dir / f'{dest_path.stem}_{pesan_audio.id}{dest_path.suffix}'
        _sedang_diunduh.add(dest_path)

        ukuran = getattr(pesan_audio.document, 'size', None) if pesan_audio.document else None

        try:
            berhasil = False
            if ukuran and ukuran >= MIN_UKURAN_BERPART and JUMLAH_PART > 1:
                try:
                    t0 = time.time()
                    await _unduh_berpart(pesan_audio, dest_path, ukuran)
                    dt = max(time.time() - t0, 0.001)
                    log.info(
                        f'    -> {dest_path.name}: {ukuran / 1048576:.1f} MB, '
                        f'{JUMLAH_PART} part, {ukuran / 1048576 / dt:.1f} MB/s'
                    )
                    berhasil = True
                except Exception as e:
                    log.warning(f'Download berpart gagal ({e}), fallback ke 1 koneksi...')

            if not berhasil:
                with open(dest_path, 'wb') as f:
                    async for chunk in client.iter_download(
                        pesan_audio,
                        request_size=2 * 1024 * 1024,  # 2MB per request
                    ):
                        f.write(chunk)
        finally:
            _sedang_diunduh.discard(dest_path)

        return dest_path
    except Exception as e:
        log.error(f'Download gagal: {e}')
        return None


async def _cari_inline(perintah_inline: str):
    """Inline query dengan retry. Return None kalau gagal total setelah
    beberapa percobaan, atau list (bisa kosong) kalau berhasil."""
    percobaan_maks = 3
    for percobaan in range(1, percobaan_maks + 1):
        try:
            return await client.inline_query(BOT_USERNAME, perintah_inline)
        except Exception as e:
            log.warning(f'Percobaan {percobaan}/{percobaan_maks} gagal ("{perintah_inline}"): {e}')
            if percobaan < percobaan_maks:
                await asyncio.sleep(3 * percobaan)
    log.error(f'Inline query tetap gagal setelah beberapa percobaan: "{perintah_inline}"')
    return None


async def unduh_lagu(query: str, artist: str | None = None) -> HasilUnduhan | None:
    log.info(f'Mencari: "{query}" (artist: {artist})')

    # Global dulu (tanpa prefix) — sesuai behavior manual di app
    # Telegram. Album/playlist otomatis kefilter di pilih_hasil_audio
    # lewat suffix "(Album)" di title, jadi gak perlu cascading rumit lagi.
    hasil = await _cari_inline(query)

    # .trk cuma dipakai kalau pencarian global bener-bener kosong/gagal.
    if not hasil:
        log.info('Pencarian global kosong, mencoba ".trk" sebagai fallback...')
        hasil = await _cari_inline(f'.trk {query}')

    if not hasil:
        log.warning('Tidak ada hasil pencarian sama sekali (global maupun trk).')
        return None

    target = pilih_hasil_audio(hasil, query, artist)
    if target is None:
        return None

    try:
        pesan = await target.click(BOT_USERNAME)
    except Exception as e:
        log.error(f'Gagal klik hasil inline: {e}')
        return None

    if pesan.document or pesan.audio:
        pesan_audio = pesan
    else:
        pesan_audio = await tunggu_pesan_audio(pesan, timeout=90)

    if pesan_audio is None:
        log.error('Gagal mendapatkan file audio dari bot.')
        return None

    path = await download_cepat(pesan_audio, DOWNLOAD_DIR)
    if not path:
        return None
    return HasilUnduhan(
        file_path=str(path),
        file_name=path.name,
        title=getattr(target, 'title', None),
        description=getattr(target, 'description', None),
        duration=_durasi(pesan_audio),
    )


# ==========================================
# AUTO-VERIFIKASI ("Verify you're not a robot")
# ==========================================
async def _auto_verifikasi(event):
    """Klik tombol ✅ kalau bot minta 'Verify you're not a robot'.
    Dipasang global, jadi berlaku untuk flow inline maupun Spotify."""
    global _verifikasi_terakhir
    msg = event.message
    teks = (msg.raw_text or '').lower()
    if 'verify' not in teks or 'robot' not in teks or not msg.buttons:
        return
    try:
        try:
            await msg.click(text='✅')
        except Exception:
            await msg.click(0)
        _verifikasi_terakhir = time.time()
        log.info('Verifikasi robot otomatis diklik.')
    except Exception as e:
        log.error(f'Gagal klik verifikasi: {e}')


# ==========================================
# LOGIC DOWNLOADER (SPOTIFY LINK)
# ==========================================
def _parse_caption(caption: str | None) -> dict:
    hasil = {}
    for kunci in ('Track', 'Artist', 'Album'):
        m = re.search(rf'{kunci}:\s*(.+)', caption or '')
        if m:
            hasil[kunci.lower()] = m.group(1).strip()
    return hasil


async def _tunggu_audio_setelah(setelah_id: int, timeout: int = 90):
    """Tunggu pesan audio dari bot yang id-nya > setelah_id.
    Pakai event handler + polling sebagai cadangan."""
    loop = asyncio.get_event_loop()
    fut: asyncio.Future = loop.create_future()
    info = {}

    async def handler(event):
        msg = event.message
        if msg.id <= setelah_id or fut.done():
            return
        if msg.photo and msg.raw_text:  # cover + caption metadata
            info.update(_parse_caption(msg.raw_text))
        if _punya_audio(msg):
            fut.set_result(msg)

    client.add_event_handler(handler, events.NewMessage(chats=BOT_USERNAME, incoming=True))
    client.add_event_handler(handler, events.MessageEdited(chats=BOT_USERNAME))

    async def poll():
        while not fut.done():
            await asyncio.sleep(3)
            msgs = await client.get_messages(BOT_USERNAME, min_id=setelah_id, limit=10)
            for m in sorted(msgs, key=lambda x: x.id):
                if m.photo and m.raw_text and not info:
                    info.update(_parse_caption(m.raw_text))
                if _punya_audio(m) and not fut.done():
                    fut.set_result(m)
                    return

    poll_task = asyncio.ensure_future(poll())
    try:
        return await asyncio.wait_for(fut, timeout=timeout), info
    except asyncio.TimeoutError:
        return None, info
    finally:
        poll_task.cancel()
        client.remove_event_handler(handler, events.NewMessage(chats=BOT_USERNAME, incoming=True))
        client.remove_event_handler(handler, events.MessageEdited(chats=BOT_USERNAME))


async def _log_balasan_bot(setelah_id: int, maks: int = 8):
    """Debug: catat apa yang sebenarnya dibalas bot setelah pesan kita."""
    try:
        msgs = await client.get_messages(BOT_USERNAME, min_id=setelah_id, limit=maks)
    except Exception as e:
        log.error(f'Gagal membaca balasan bot: {e}')
        return
    if not msgs:
        log.error('    -> Bot sama sekali tidak membalas.')
        return
    for m in sorted(msgs, key=lambda x: x.id):
        tombol = [b.text for baris in (m.buttons or []) for b in baris]
        jenis = 'audio' if _punya_audio(m) else ('foto' if m.photo else 'teks')
        teks = (m.raw_text or '').replace('\n', ' | ')[:200]
        log.error(f'    -> Bot [{jenis}] "{teks}" tombol={tombol}')


async def unduh_spotify(url: str) -> HasilUnduhan | None:
    log.info(f'Spotify track: {url}')

    pesan_audio, info = None, {}
    async with spotify_lock:
        for percobaan in (1, 2):
            terkirim = await client.send_message(BOT_USERNAME, url)
            t_kirim = time.time()
            pesan_audio, info = await _tunggu_audio_setelah(terkirim.id, timeout=90)
            if pesan_audio:
                break
            # Kalau barusan kena verifikasi, link mungkin perlu dikirim ulang
            if _verifikasi_terakhir >= t_kirim and percobaan == 1:
                log.info('Habis verifikasi, kirim ulang link...')
                continue
            break

    if pesan_audio is None:
        log.error('Gagal mendapatkan audio Spotify dari bot. Balasan bot:')
        await _log_balasan_bot(terkirim.id)
        return None

    path = await download_cepat(pesan_audio, DOWNLOAD_DIR)
    if not path:
        return None

    # Metadata: prioritas dari atribut audio, fallback ke caption cover
    title, artist = info.get('track'), info.get('artist')
    if pesan_audio.audio:
        title = getattr(pesan_audio.audio, 'title', None) or title
        for attr in pesan_audio.audio.attributes:
            if hasattr(attr, 'performer') and attr.performer:
                artist = attr.performer

    return HasilUnduhan(
        file_path=str(path),
        file_name=path.name,
        title=title,
        description=artist,
        duration=_durasi(pesan_audio),
    )


# ==========================================
# LOGIC DOWNLOADER (SPOTIFY ALBUM / PLAYLIST via GET ALL)
# ==========================================
async def _tunggu_menu_koleksi(setelah_id: int, timeout: int = 60):
    """Tunggu balasan bot yang punya tombol 'GET ALL'."""
    batas = time.time() + timeout
    while time.time() < batas:
        msgs = await client.get_messages(BOT_USERNAME, min_id=setelah_id, limit=20)
        for m in sorted(msgs, key=lambda x: x.id):
            if m.out or not m.buttons:
                continue
            if any(_RE_GET_ALL.search(b.text or '') for baris in m.buttons for b in baris):
                return m
        await asyncio.sleep(2)
    return None


async def _kumpulkan_audio(setelah_id: int, target: int,
                           idle_timeout: int = 90, max_total: int = 1200):
    """Kumpulkan pesan audio dari bot setelah GET ALL diklik. Berhenti
    kalau jumlahnya sudah sama dengan target, tidak ada audio baru selama
    idle_timeout detik, atau lewat max_total detik."""
    ditemukan: dict[int, object] = {}
    mulai = terakhir_baru = time.time()
    limit = max(100, target * 3 + 20)  # tiap lagu = cover + audio

    while time.time() - mulai < max_total:
        msgs = await client.get_messages(BOT_USERNAME, min_id=setelah_id, limit=limit)
        for m in msgs:
            if not m.out and _punya_audio(m) and m.id not in ditemukan:
                ditemukan[m.id] = m
                terakhir_baru = time.time()

        if len(ditemukan) >= target:
            break
        if time.time() - terakhir_baru > idle_timeout:
            log.warning(f'Idle {idle_timeout}s, berhenti di {len(ditemukan)}/{target} lagu.')
            break
        await asyncio.sleep(3)

    return [ditemukan[k] for k in sorted(ditemukan)]


def _metadata_audio(pesan_audio) -> tuple[str | None, str | None]:
    title = artist = None
    if pesan_audio.audio:
        title = getattr(pesan_audio.audio, 'title', None)
        for attr in pesan_audio.audio.attributes:
            if getattr(attr, 'performer', None):
                artist = attr.performer
            if not title and getattr(attr, 'title', None):
                title = attr.title
    return title, artist


async def unduh_koleksi(url: str) -> tuple[list[HasilUnduhan], int | None]:
    """Album/playlist: kirim link, klik GET ALL, kumpulkan semua audio.
    Return (daftar hasil, total tracks menurut bot atau None)."""
    log.info(f'Spotify koleksi: {url}')

    async with spotify_lock:
        terkirim = await client.send_message(BOT_USERNAME, url)
        menu = await _tunggu_menu_koleksi(terkirim.id)
        if menu is None:
            log.error('Bot tidak membalas dengan tombol GET ALL. Balasan bot:')
            await _log_balasan_bot(terkirim.id)
            return [], None

        m = re.search(r'Total tracks:\s*(\d+)', menu.raw_text or '')
        total = int(m.group(1)) if m else None
        log.info(f'    -> Total tracks menurut bot: {total}')

        if total is not None and total > MAX_TRACK_KOLEKSI:
            raise HTTPException(
                status_code=422,
                detail=f'terlalu banyak lagu ({total}), maksimal {MAX_TRACK_KOLEKSI}',
            )

        # Batas id: audio yang dihitung hanya yang muncul SETELAH klik
        terbaru = await client.get_messages(BOT_USERNAME, limit=1)
        setelah_id = max(menu.id, terbaru[0].id if terbaru else 0)

        await menu.click(text=_RE_GET_ALL.search)
        log.info('    -> GET ALL diklik, menunggu audio...')

        target = total if total is not None else MAX_TRACK_KOLEKSI
        daftar_pesan = await _kumpulkan_audio(setelah_id, target)

    # Lock sudah dilepas, download file-nya paralel (dibatasi semaphore_unduh)
    async def _unduh_satu(pesan) -> HasilUnduhan | None:
        async with semaphore_unduh:
            path = await download_cepat(pesan, DOWNLOAD_DIR)
        if not path:
            return None
        title, artist = _metadata_audio(pesan)
        return HasilUnduhan(
            file_path=str(path),
            file_name=path.name,
            title=title,
            description=artist,
            duration=_durasi(pesan),
        )

    # gather menjaga urutan sesuai urutan lagu dari bot
    semua = await asyncio.gather(*(_unduh_satu(p) for p in daftar_pesan[:MAX_TRACK_KOLEKSI]))
    hasil = [h for h in semua if h]
    return hasil, total


# ==========================================
# HTTP LAYER (FastAPI)
# ==========================================
@asynccontextmanager
async def lifespan(app: FastAPI):
    if not INTERNAL_SECRET:
        log.warning('DEEZLOAD_INTERNAL_SECRET belum di-set! Endpoint ini TIDAK terlindungi.')
    await client.start()
    client.add_event_handler(
        _auto_verifikasi, events.NewMessage(chats=BOT_USERNAME, incoming=True)
    )
    log.info('Telegram client siap.')
    yield
    await client.disconnect()
    log.info('Telegram client disconnect.')


app = FastAPI(lifespan=lifespan)


class DownloadRequest(BaseModel):
    query: str
    artist: str | None = None


class SpotifyRequest(BaseModel):
    url: str


def _cek_secret(x_internal_secret: str | None):
    if not INTERNAL_SECRET or x_internal_secret != INTERNAL_SECRET:
        raise HTTPException(status_code=401, detail='unauthorized')


def _respon_unduhan(hasil: HasilUnduhan) -> JSONResponse:
    return JSONResponse({
        'success': True,
        'file_path': hasil.file_path,
        'file_name': hasil.file_name,
        'file_token': _buat_file_token(hasil.file_path),
        'title': hasil.title,
        'description': hasil.description,
        'duration': hasil.duration,
    })


@app.post('/download')
async def download(req: DownloadRequest, x_internal_secret: str | None = Header(None)):
    _cek_secret(x_internal_secret)

    query = req.query.strip()
    if not query:
        raise HTTPException(status_code=400, detail='query kosong')

    async with semaphore:
        hasil = await unduh_lagu(query, req.artist)

    if hasil is None:
        raise HTTPException(status_code=404, detail='lagu tidak ditemukan / gagal diunduh')

    return _respon_unduhan(hasil)


@app.post('/download/spotify')
async def download_spotify(req: SpotifyRequest, x_internal_secret: str | None = Header(None)):
    _cek_secret(x_internal_secret)

    m = SPOTIFY_RE.search(req.url.strip())
    if not m:
        raise HTTPException(status_code=400, detail='bukan link Spotify yang valid')

    if m.group(1) != 'track':
        raise HTTPException(
            status_code=422,
            detail=f'link {m.group(1)} dikirim ke /download/spotify/collection',
        )

    async with semaphore:
        hasil = await unduh_spotify(m.group(0))

    if hasil is None:
        raise HTTPException(status_code=404, detail='lagu tidak ditemukan / gagal diunduh')

    return _respon_unduhan(hasil)


@app.post('/download/spotify/collection')
async def download_spotify_collection(req: SpotifyRequest, x_internal_secret: str | None = Header(None)):
    _cek_secret(x_internal_secret)

    m = SPOTIFY_RE.search(req.url.strip())
    if not m:
        raise HTTPException(status_code=400, detail='bukan link Spotify yang valid')

    jenis = m.group(1)
    if jenis == 'track':
        raise HTTPException(status_code=400, detail='link track dikirim ke /download/spotify')

    async with semaphore:
        daftar, total = await unduh_koleksi(m.group(0))

    if not daftar:
        raise HTTPException(status_code=404, detail=f'{jenis} tidak ditemukan / gagal diunduh')

    return JSONResponse({
        'success': True,
        'type': jenis,
        'total': total,
        'jumlah': len(daftar),
        'lengkap': total is None or len(daftar) >= total,
        'files': [
            {
                'file_path': h.file_path,
                'file_name': h.file_name,
                'file_token': _buat_file_token(h.file_path),
                'title': h.title,
                'description': h.description,
                'duration': h.duration,
            }
            for h in daftar
        ],
    })


@app.get('/file/{token}')
async def serve_file(token: str):
    file_path = _verifikasi_file_token(token)
    if file_path is None:
        raise HTTPException(status_code=403, detail='token invalid atau expired')

    path = Path(file_path)
    if not path.exists() or not path.is_file():
        raise HTTPException(status_code=404, detail='file tidak ditemukan')

    # Path traversal guard
    try:
        path.resolve().relative_to(DOWNLOAD_DIR.resolve())
    except ValueError:
        raise HTTPException(status_code=403, detail='akses ditolak')

    mime = mimetypes.guess_type(path.name)[0] or 'application/octet-stream'
    return FileResponse(path, media_type=mime, filename=path.name)


@app.get('/health')
async def health():
    return {'status': 'ok', 'connected': client.is_connected()}
