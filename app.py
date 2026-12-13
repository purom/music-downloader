#!/usr/bin/env python3
"""Music Downloader: a small local web app around yt-dlp for songs, albums and playlists (and music videos).

    python app.py                      serve http://127.0.0.1:8765 and open it in the browser
    python app.py --port 9000 --no-browser --workers 4

Songs come out tagged (artist, title, album, track number, year) with square cover art; album and playlist links
download as numbered tracks in their own folder; every finished file gets its real waveform and plays in the page.

The page is index.html + static/: styles.css and motion.js are the base stylesheet and animation library (rolling
numbers, gliding highlights, goo drop, alerts); music.css, scope.js and music.js are the music parts on top.

Safety: the server listens on 127.0.0.1 only, answers only to Host 127.0.0.1 / localhost, and every /api call must carry
the token written into the page it serves, so other web pages open in the same browser cannot drive it.
"""
from __future__ import annotations

import argparse
import array
import collections
import concurrent.futures
import glob
import http.server
import importlib.metadata
import importlib.util
import json
import math
import operator
import optparse
import os
import platform
import re
import secrets
import shlex
import shutil
import subprocess
import sys
import threading
import time
import traceback
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path

try:
    import yt_dlp
    from yt_dlp.postprocessor.common import PostProcessor
    from yt_dlp.utils import DownloadCancelled, DownloadError
except ImportError:  # pragma: no cover
    sys.exit('yt-dlp is not installed. Run:  python -m pip install -r requirements.txt  (or just Start.bat)')

APP = 'music-downloader'
VERSION = '2.0'
APP_DIR = Path(__file__).resolve().parent
STATIC_DIR = APP_DIR / 'static'
INDEX_FILE = APP_DIR / 'index.html'
SETTINGS_FILE = APP_DIR / 'settings.json'
TOKEN = secrets.token_urlsafe(24)
IS_WIN = os.name == 'nt'
NO_WINDOW = {'creationflags': subprocess.CREATE_NO_WINDOW} if IS_WIN else {}
BROWSERS = ('firefox', 'chrome', 'edge', 'brave', 'chromium', 'opera', 'vivaldi', 'safari')
ANSI = re.compile(r'\x1b\[[0-9;]*[A-Za-z]')
PLAYLIST_MAX = 500                                   # tracks read from one playlist link


class BadRequest(Exception):
    """The request itself is wrong (bad option, bad link): 400."""


class Failed(Exception):
    """yt-dlp could not do it: a message for people, a hint what to try, and some log for the curious."""

    def __init__(self, msg, hint='', detail=''):
        super().__init__(msg)
        self.msg, self.hint, self.detail = msg, hint, detail


# ---------------------------------------------------------------------------------------------------------------------
# settings (settings.json next to this file)

def default_folder():
    home = Path.home()
    for p in (home / 'Music', home / 'Downloads'):
        if p.is_dir():
            return str(p)
    return str(home / 'Music')


DEFAULTS = {
    'folder': default_folder(),
    'mode': 'audio',          # audio | video (music videos)
    'afmt': 'mp3',            # mp3 | m4a | opus | flac | wav | best (YouTube's own stream, untouched)
    'abr': '320',             # MP3 bitrate, kbps
    'tags': True,             # embed artist / title / album / track / year
    'art': True,              # embed cover art (cropped square for songs)
    'cut': False,             # cut the non-music parts (SponsorBlock "music_offtopic")
    'names': 'artist-title',  # artist-title | title
    'quality': 1080,          # music videos: preferred height (short side), the best at or below it is picked; None = best
    'codec': 'auto',          # music videos: auto | h264 | vp9 | av1
    'container': 'auto',      # music videos: auto | mp4 | mkv | webm
    'hdr': False,
    'cookies': '',            # browser to take cookies from, '' = none
    'extra': '',              # extra yt-dlp options, as typed
    'motion': None,           # 'on' | 'off' | None (follow the OS setting)
}
ENUMS = {'mode': ('audio', 'video'), 'afmt': ('mp3', 'm4a', 'opus', 'flac', 'wav', 'best'), 'abr': ('320', '256', '192', '128'),
         'names': ('artist-title', 'title'), 'codec': ('auto', 'h264', 'vp9', 'av1', 'h265'), 'container': ('auto', 'mp4', 'mkv', 'webm')}


class Settings:
    def __init__(self, path):
        self.path, self.lock, self.data = path, threading.Lock(), dict(DEFAULTS)
        try:
            self.data.update(self.clean(json.loads(path.read_text('utf-8'))))
        except (OSError, ValueError):
            pass

    @staticmethod
    def clean(d):
        out = {}
        for k, v in (d or {}).items():
            if k not in DEFAULTS:
                continue
            if k == 'quality':
                out[k] = int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and 0 < v < 100000 else None
            elif k == 'motion':
                out[k] = v if v in ('on', 'off') else None
            elif k in ENUMS:
                if v in ENUMS[k]:
                    out[k] = v
            elif isinstance(DEFAULTS[k], bool):
                out[k] = bool(v)
            else:
                out[k] = str(v if v is not None else '')[:4000]
        return out

    def get(self):
        with self.lock:
            return dict(self.data)

    def update(self, d):
        with self.lock:
            self.data.update(self.clean(d))
            try:
                self.path.write_text(json.dumps(self.data, indent=2, ensure_ascii=False), 'utf-8')
            except OSError:
                pass
            return dict(self.data)


# ---------------------------------------------------------------------------------------------------------------------
# what is installed: ffmpeg, a JavaScript runtime for YouTube's challenges, the EJS solver scripts, yt-dlp's version

def run_quiet(cmd, timeout=10):
    try:
        r = subprocess.run(cmd, capture_output=True, timeout=timeout, **NO_WINDOW)
        return (r.stdout + r.stderr).decode('utf-8', 'replace')
    except (OSError, subprocess.SubprocessError):
        return None


def find_ffmpeg():
    """ffmpeg next to the app, then on PATH, then the one pip installs with imageio-ffmpeg."""
    exe = 'ffmpeg.exe' if IS_WIN else 'ffmpeg'
    cands = [(APP_DIR / exe, 'app folder'), (APP_DIR / 'ffmpeg' / exe, 'app folder'), (APP_DIR / 'ffmpeg' / 'bin' / exe, 'app folder')]
    if shutil.which('ffmpeg'):
        cands.append((Path(shutil.which('ffmpeg')), 'PATH'))
    spec = importlib.util.find_spec('imageio_ffmpeg')
    if spec and spec.origin:
        for p in sorted(glob.glob(str(Path(spec.origin).parent / 'binaries' / 'ffmpeg*'))):
            if not p.endswith(('.py', '.md')):
                cands.append((Path(p), 'imageio-ffmpeg'))
    for p, src in cands:
        if p.is_file():
            out = run_quiet([str(p), '-hide_banner', '-version'])
            m = re.search(r'ffmpeg version n?(\d+(?:\.\d+)*)', out or '')
            if out is not None and 'ffmpeg version' in out:
                return {'path': str(p), 'version': m.group(1) if m else '?', 'from': src}
    return None


JS_ORDER = ('deno', 'node', 'quickjs', 'bun')   # yt-dlp's own priority
JS_MIN = {'deno': '2.3', 'node': '22', 'bun': '1.2.11', 'quickjs': '2023-12-09'}


def find_js_runtimes():
    found = []
    try:
        from yt_dlp.globals import supported_js_runtimes
        classes = dict(supported_js_runtimes.value)
    except Exception:  # an older or newer yt-dlp without this registry
        return [{'name': n, 'label': n, 'version': '', 'ok': True} for n in JS_ORDER if shutil.which(n)]
    for name in sorted(classes, key=lambda n: JS_ORDER.index(n) if n in JS_ORDER else 9):
        try:
            info = classes[name]().info
        except Exception:
            info = None
        if info:
            found.append({'name': name, 'label': info.name, 'version': info.version, 'ok': bool(info.supported), 'min': JS_MIN.get(name, '')})
    return found


def vtuple(v):
    return tuple(int(x) for x in re.findall(r'\d+', str(v or '')))


def pypi_latest():
    try:
        with urllib.request.urlopen('https://pypi.org/pypi/yt-dlp/json', timeout=5) as r:
            return json.load(r)['info']['version']
    except Exception:
        return None


class Status:
    def __init__(self):
        self.lock, self.ready, self.data = threading.Lock(), threading.Event(), {}

    def refresh(self):
        data = {
            'app': VERSION, 'ytdlp': yt_dlp.version.__version__, 'python': platform.python_version(), 'os': platform.system(),
            'ffmpeg': find_ffmpeg(), 'js': find_js_runtimes(), 'ejs': importlib.util.find_spec('yt_dlp_ejs') is not None,
            'latest': self.data.get('latest'),
        }
        with self.lock:
            self.data = data
        self.ready.set()
        latest = pypi_latest()                       # the network part comes last, so a slow PyPI never holds anything up
        if latest:
            with self.lock:
                self.data = dict(self.data, latest=latest)

    def get(self):
        self.ready.wait(20)
        with self.lock:
            return dict(self.data, folder_default=DEFAULTS['folder'])


# ---------------------------------------------------------------------------------------------------------------------
# yt-dlp options: the app's own flags go through yt-dlp's parser (so post-processors come out exactly as on the command
# line), the user's extra options come last and win, and options that run programs are refused

def split_extra(text):
    text = (text or '').strip()
    if not text:
        return []
    try:
        parts = shlex.split(text, posix=not IS_WIN)
    except ValueError as e:
        raise BadRequest(f'Extra options: {e}') from None
    if IS_WIN:                                       # non-POSIX shlex keeps the quotes; Windows paths keep their backslashes
        parts = [p[1:-1] if len(p) > 1 and p[0] == p[-1] and p[0] in '"\'' else p for p in parts]
    return parts


def check_parsed(po):
    o, bad = po.options, []
    if getattr(o, 'exec_cmd', None) or getattr(o, 'exec_before_dl_cmd', None) \
            or any(p.get('key') == 'Exec' for p in po.ydl_opts.get('postprocessors') or []):
        bad.append('--exec')
    for dest, flag in (('netrc_cmd', '--netrc-cmd'), ('batchfile', '--batch-file'), ('load_info_filename', '--load-info-json'),
                       ('add_postprocessors', '--use-postprocessor'), ('update_self', '--update'), ('config_locations', '--config-locations')):
        if getattr(o, dest, None):
            bad.append(flag)
    if [d for d in (getattr(o, 'plugin_dirs', None) or []) if d != 'default']:
        bad.append('--plugin-dirs')
    if bad:
        raise BadRequest(f'Not allowed in extra options: {", ".join(bad)} (they run programs or load code).')


def ydl_params(args, logger):
    try:
        po = yt_dlp.parse_options(args)
    except optparse.OptParseError as e:              # yt-dlp's parser raises this for an unknown or broken option
        m = re.search(r'error:\s*(.+)', str(e))
        raise BadRequest(f'Extra options: {m.group(1).strip() if m else "could not be read"}.') from None
    except SystemExit:                               # --help / --version print and exit
        raise BadRequest('Those extra options only print help or a version — remove them.') from None
    except (ValueError, TypeError) as e:
        raise BadRequest(f'Extra options: {e}') from None
    check_parsed(po)
    p, st = dict(po.ydl_opts), STATUS.get()
    if '--js-runtimes' not in args and '--no-js-runtimes' not in args:
        ok = [r['name'] for r in st.get('js') or [] if r['ok']]
        p['js_runtimes'] = {n: {} for n in ok} or {'deno': {}}
    if not st.get('ejs') and not any(a.startswith(('--remote-components', '--no-remote-components')) for a in args):
        p['remote_components'] = ['ejs:github']      # no yt-dlp-ejs package: let yt-dlp fetch its official solver scripts
    ff = st.get('ffmpeg')
    if ff and ff['from'] != 'PATH' and not p.get('ffmpeg_location'):
        p['ffmpeg_location'] = ff['path']
    if not {'-i', '--ignore-errors'} & set(args):
        p['ignoreerrors'] = False                    # the command line defaults to "carry on"; here an error must stop the job
    p.update({'logger': logger, 'noprogress': True, 'color': 'never'})
    return p


def new_ydl(params):
    return yt_dlp.YoutubeDL(params)


def common_args(req):
    a = ['--no-playlist', '--socket-timeout', '20', '--retries', '5', '--fragment-retries', '10']
    browser = (req.get('cookies') or '').strip().lower()
    if browser:
        if browser not in BROWSERS:
            raise BadRequest('Unknown browser to take cookies from.')
        a += ['--cookies-from-browser', browser]
    return a


def norm_url(url):
    url = (url or '').strip()
    if re.fullmatch(r'[\w-]{11}', url):
        return 'https://www.youtube.com/watch?v=' + url
    if re.match(r'(?i)(www\.|m\.|music\.)?(youtube\.com|youtu\.be)/', url):
        return 'https://' + url
    if not re.match(r'(?i)https?://\S+$', url):
        raise BadRequest('Paste a link that starts with https://')
    return url


# ---------------------------------------------------------------------------------------------------------------------
# messages: yt-dlp's errors and warnings, trimmed, with a hint what to try

def clean_msg(msg):
    msg = ANSI.sub('', str(msg)).strip()
    msg = re.sub(r'^(ERROR:\s*|WARNING:\s*)+', '', msg)
    msg = re.split(r';\s*please report this issue', msg)[0]
    return msg.strip()


def short_msg(msg):
    msg = re.sub(r'^\[[\w:]+\]\s+[\w-]+:\s+', '', clean_msg(msg))    # "[youtube] dQw4w9WgXcQ: …" → "…"
    msg = re.split(r'\.\s+(Use --|See https?:|Also see)', msg)[0]
    return msg.rstrip('.') + '.' if msg else 'Something went wrong.'


HINTS = [
    (r'not a bot|Sign in to confirm', 'YouTube wants a signed-in browser here. Under Advanced, take cookies from the browser you watch YouTube in (Firefox works best), then try again.'),
    (r'DPAPI|[Dd]ecrypt|cookie database|[Cc]ould not copy .{0,40}cookie', 'Couldn’t read that browser’s cookies. Close the browser completely and try again, or pick Firefox (Chrome and Edge lock and encrypt them).'),
    (r'[Rr]equested format (is )?not available', 'That quality / codec isn’t offered right now. Fetch the link again, or pick Auto.'),
    (r'ffmpeg|ffprobe', 'ffmpeg is missing. Run Start.bat (it installs one), or put ffmpeg.exe next to app.py, then restart the app.'),
    (r'JavaScript runtime|JS runtime|[ns]sig|challenge|EJS|ejs', 'yt-dlp needs a JavaScript runtime for YouTube. Run Start.bat (it installs Deno), or install Deno / Node 22+, then restart.'),
    (r'HTTP Error 403|403: Forbidden', 'YouTube refused the stream. Update yt-dlp (click the status badge at the top), then try again.'),
    (r'HTTP Error 429|Too Many Requests', 'YouTube is rate-limiting this connection. Wait a while, or take cookies from your browser (Advanced).'),
    (r'Private video', 'Only the owner can watch this video.'),
    (r'confirm your age|age-restricted|inappropriate for some users', 'Age-restricted: take cookies from a browser where you are signed in (Advanced).'),
    (r'members-only|[Jj]oin this channel', 'Members-only: needs cookies from a browser signed in to a member account (Advanced).'),
    (r'Unsupported URL', 'yt-dlp has no extractor for this link.'),
    (r'getaddrinfo|Name or service not known|timed out|[Cc]onnection (reset|refused|aborted)|Network is unreachable|WinError 100(54|60)', 'Network trouble — check the connection, or add --proxy under Advanced.'),
    (r'Permission denied|Access is denied|WinError 5\b', 'Can’t write to that folder — pick another one.'),
    (r'No space left|WinError 112\b', 'The disk is full.'),
    (r'not available in your country|geo.?restrict', 'Blocked in this region — a proxy (--proxy under Advanced) may help.'),
]


def hint_for(msg):
    for rx, hint in HINTS:
        if re.search(rx, msg or ''):
            return hint
    return ''


def friendly_warnings(ws):
    out = []
    for w in ws:
        w = clean_msg(w)
        if re.search(r'JavaScript runtime', w):
            t = 'No JavaScript runtime found, so some formats are missing. Run Start.bat (it installs Deno) or install Deno, then restart.'
        elif re.search(r'SABR|missing a URL', w):
            t = 'YouTube hid some formats from one of its players (SABR); the list may be a little shorter than usual.'
        elif re.search(r'PO [Tt]oken|po_token', w):
            t = 'Some formats need a PO token and were skipped. A PO Token provider plugin brings them back.'
        elif re.search(r'ffmpeg', w, re.I):
            t = 'ffmpeg is missing: video and audio can’t be merged, so only lower-quality single files are offered.'
        elif re.search(r'cookies|signed in', w, re.I):
            t = short_msg(w)
        else:
            continue                                  # the rest is noise for this page
        if t not in out:
            out.append(t)
    return out[:3]


class Log:
    """yt-dlp's logger: keeps the last lines and the warnings, and tells the job what it says."""

    def __init__(self, job=None):
        self.lines, self.warnings, self.errors, self.job = collections.deque(maxlen=120), [], [], job

    def _add(self, msg):
        msg = ANSI.sub('', str(msg))
        self.lines.append(msg)
        if self.job:
            self.job.on_log(msg)

    def debug(self, msg):
        if not str(msg).startswith('[debug] '):
            self._add(msg)

    def info(self, msg):
        self._add(msg)

    def warning(self, msg):
        self.warnings.append(str(msg))
        self._add('WARNING: ' + str(msg))

    def error(self, msg):
        self.errors.append(str(msg))
        self._add(msg)

    def tail(self, n=12):
        return '\n'.join(list(self.lines)[-n:])


# ---------------------------------------------------------------------------------------------------------------------
# music tags: YouTube Music's own (artist, track, album, year) when a video has them, otherwise read from the usual
# "Artist - Title (Official Video)" titles and the channel name. Whatever is typed on the page wins.

JUNK = re.compile(r'\s*[(\[【]\s*(?:official\s+)?(?:(?:music|lyrics?|lyric|hd|4k|uhd)\s+)?'
                  r'(?:video|audio|visuali[sz]er|mv|m/v|clip|lyrics?|hd|hq|4k)(?:\s+(?:hd|4k))?\s*[)\]】]', re.I)
JUNK_TAIL = re.compile(r'\s*(?:[|｜]\s*)?\b(?:official\s+)(?:music\s+)?(?:video|audio|mv)\b.*$', re.I)
SPLIT_DASH = re.compile(r'^\s*(.+?)\s+[-–—]\s+(.+)$')
SPLIT_QUOTE = re.compile(r'''^\s*(.+?)\s+['"“‘«](.+?)['"”’»]''')


def clean_title(t):
    t = JUNK.sub('', t or '')
    t = JUNK_TAIL.sub('', t)
    return re.sub(r'\s{2,}', ' ', t).strip(' -–—|·')


def clean_channel(ch):
    ch = re.sub(r'\s*-\s*Topic$', '', (ch or '').strip())            # YouTube Music's auto-generated "Artist - Topic"
    if ch.endswith('VEVO') and len(ch) > 4:                           # "TaylorSwiftVEVO" → "Taylor Swift"
        ch = re.sub(r'(?<=[a-z])(?=[A-Z])', ' ', ch[:-4]).strip()
    return ch


def guess_tags(info):
    title = (info.get('title') or '').strip()
    artists = info.get('artists') or ([info['artist']] if info.get('artist') else []) or info.get('creators') or []
    track, album = (info.get('track') or '').strip(), (info.get('album') or '').strip()
    if not (artists and track):
        m = SPLIT_DASH.match(title) or SPLIT_QUOTE.match(title)
        if m:
            artists = artists or [m.group(1).strip()]
            track = track or clean_title(m.group(2))
    track = track or clean_title(title) or title
    if not artists and clean_channel(info.get('channel') or info.get('uploader')):
        artists = [clean_channel(info.get('channel') or info.get('uploader'))]
    year = info.get('release_year') or str(info.get('release_date') or '')[:4] or str(info.get('upload_date') or '')[:4]
    return {'artist': ', '.join(map(str, artists)), 'track': track, 'album': album, 'year': str(year or ''),
            'from_music': bool(info.get('track') and (info.get('artists') or info.get('artist')))}


def best_thumb(thumbs):
    good = [t for t in thumbs or [] if isinstance(t, dict) and t.get('url')]
    if not good:
        return ''
    return max(good, key=lambda t: ((t.get('width') or 0) * (t.get('height') or 0), t.get('preference') or 0))['url']


# ---------------------------------------------------------------------------------------------------------------------
# analysis: one video's formats, or a playlist's tracks, as the page needs them

VFAM = [('av1', r'av0?1'), ('vp9', r'vp0?9'), ('h265', r'(hev|hvc|h265)'), ('h264', r'(avc|h264)'), ('vp8', r'vp0?8')]
AFAM = [('opus', r'opus'), ('aac', r'(mp4a|aac)'), ('vorbis', r'vorbis'), ('mp3', r'mp3'), ('flac', r'flac'), ('ac3', r'(ac-?3|ec-?3|eac3)')]


def family(codec, table):
    c = (codec or '').lower()
    for name, rx in table:
        if re.match(rx, c):
            return name
    return 'other'


def summarize(info, url):
    dur = info.get('duration') or 0
    vids, auds = [], []
    for order, f in enumerate(info.get('formats') or [info]):
        if f.get('has_drm') or f.get('ext') in ('mhtml', 'json') or 'storyboard' in str(f.get('format_note') or '').lower():
            continue
        vc, ac, w, h = f.get('vcodec'), f.get('acodec'), f.get('width'), f.get('height')
        has_v = vc != 'none' and bool(vc or w or h)
        has_a = ac != 'none' and (bool(ac) or vc is None)
        size, approx = f.get('filesize'), False
        if not size:
            size, approx = f.get('filesize_approx'), True
        if not size and f.get('tbr') and dur:
            size = f['tbr'] * 125 * dur                  # kbit/s × seconds → bytes
        base = {'id': str(f.get('format_id') or order), 'ext': f.get('ext') or '', 'size': int(size) if size else None,
                'approx': approx, 'order': order, 'proto': f.get('protocol') or ''}
        if has_v:
            vids.append({**base, 'w': w, 'h': h, 'q': min(w, h) if w and h else (h or w), 'fps': round(f['fps']) if f.get('fps') else None,
                         'codec': vc or '', 'fam': family(vc, VFAM), 'hdr': (f.get('dynamic_range') or 'SDR') != 'SDR',
                         'dr': f.get('dynamic_range') or 'SDR', 'audio': has_a, 'tbr': f.get('tbr')})
        elif has_a:
            auds.append({**base, 'codec': ac or '', 'fam': family(ac, AFAM), 'abr': round(f.get('abr') or f.get('tbr') or 0) or None,
                         'asr': f.get('asr'), 'ch': f.get('audio_channels'), 'lang': f.get('language') or '',
                         'lpref': f.get('language_preference'), 'note': f.get('format_note') or '',
                         'drc': 'drc' in str(f.get('format_id') or '').lower()})
    return {
        'kind': 'video', 'id': info.get('id'), 'title': info.get('title') or info.get('id') or 'Untitled', 'url': info.get('webpage_url') or url,
        'channel': clean_channel(info.get('channel') or info.get('uploader')), 'channel_url': info.get('channel_url') or info.get('uploader_url') or '',
        'duration': dur, 'thumbnail': info.get('thumbnail') or best_thumb(info.get('thumbnails')), 'views': info.get('view_count'),
        'date': info.get('upload_date') or '', 'site': info.get('extractor_key') or '',
        'live': info.get('live_status') or ('is_live' if info.get('is_live') else ''), 'video': vids, 'audio': auds,
        'tags': guess_tags(info),
    }


def summarize_playlist(info, url):
    ents = []
    for n, e in enumerate(info.get('entries') or [], 1):
        if not isinstance(e, dict):
            continue
        vid, ie = e.get('id'), str(e.get('ie_key') or '')
        if e.get('_type') == 'url' and (ie.endswith('Tab') or re.search(r'/(playlist\?|@|channel/|c/)', str(e.get('url') or ''))):
            raise Failed('That link is a channel or a list of playlists.', 'Open one album or playlist and copy its link (the one with playlist?list=…).')
        eurl = e.get('url') or e.get('webpage_url')
        if vid and (not eurl or not re.match(r'(?i)https?://', eurl)) and ie.startswith('Youtube'):
            eurl = f'https://www.youtube.com/watch?v={vid}'
        title = (e.get('title') or vid or '').strip()
        gone = title.strip('[]').lower() in ('private video', 'deleted video', 'unavailable video') or not eurl
        thumb = best_thumb(e.get('thumbnails')) or (f'https://i.ytimg.com/vi/{vid}/hqdefault.jpg' if vid and ie.startswith('Youtube') else '')
        ents.append({'n': n, 'id': vid, 'url': eurl, 'title': title, 'duration': e.get('duration'),
                     'channel': clean_channel(e.get('channel') or e.get('uploader')), 'thumb': thumb, 'ok': not gone})
    title = (info.get('title') or 'Playlist').strip()
    album_like = bool(re.match(r'(?i)album\s*[-–]', title)) or str(info.get('id') or '').startswith('OLAK5uy_')
    return {
        'kind': 'playlist', 'id': info.get('id'), 'title': title, 'album': re.sub(r'(?i)^album\s*[-–]\s*', '', title), 'album_like': album_like,
        'channel': clean_channel(info.get('channel') or info.get('uploader')), 'url': info.get('webpage_url') or url,
        'thumbnail': best_thumb(info.get('thumbnails')) or next((e['thumb'] for e in ents if e['thumb']), ''),
        'entries': ents, 'count': len(ents), 'duration': sum(e['duration'] or 0 for e in ents if e['ok']),
        'site': info.get('extractor_key') or '', 'capped': len(ents) >= PLAYLIST_MAX,
    }


def playlist_of(url):
    """watch?v=…&list=… → that playlist's own link (not for YouTube's endless auto-mixes)."""
    u = urllib.parse.urlsplit(url)
    lst = (urllib.parse.parse_qs(u.query).get('list') or [''])[0]
    if lst and not lst.startswith(('RD', 'UL', 'LL')) and 'v' in urllib.parse.parse_qs(u.query):
        return urllib.parse.urlunsplit((u.scheme, u.netloc, '/playlist', urllib.parse.urlencode({'list': lst}), ''))
    return ''


def analyze(req):
    url = norm_url(req.get('url'))
    log = Log()
    params = ydl_params(common_args(req) + split_extra(req.get('extra')), log)
    params.update({'skip_download': True, 'extract_flat': 'in_playlist', 'playlistend': PLAYLIST_MAX})
    try:
        with new_ydl(params) as ydl:
            info = ydl.extract_info(url, download=False)
    except DownloadError as e:
        raise Failed(short_msg(e), hint_for(str(e)) or hint_for(log.tail(40)), log.tail()) from None
    if not info:
        last = log.errors[-1] if log.errors else ''
        raise Failed(short_msg(last) if last else 'Nothing found at that link.', hint_for(last), log.tail())
    if info.get('_type') in ('playlist', 'multi_video'):
        s = summarize_playlist(info, url)
        if not any(e['ok'] for e in s['entries']):
            raise Failed('That playlist is empty (or private).', 'If it is your own private playlist, take cookies from your browser under Advanced.')
    else:
        if info.get('live_status') == 'is_upcoming':
            raise Failed('This hasn’t premiered yet.', 'Come back after the premiere or stream starts.')
        s = summarize(info, url)
        s['playlist_url'] = playlist_of(url)
    s['warnings'] = friendly_warnings(log.warnings)
    return s


# ---------------------------------------------------------------------------------------------------------------------
# downloads

PP_LABELS = {
    'Merger': 'Merging video + audio', 'ExtractAudio': 'Converting the audio', 'Metadata': 'Writing the tags',
    'EmbedThumbnail': 'Adding the cover art', 'ThumbnailsConvertor': 'Converting the cover art', 'VideoRemuxer': 'Remuxing',
    'VideoConvertor': 'Converting video', 'EmbedSubtitle': 'Embedding subtitles', 'SubtitlesConvertor': 'Converting subtitles',
    'SponsorBlock': 'Finding the non-music parts', 'ModifyChapters': 'Cutting the non-music parts', 'MoveFiles': 'Finishing up',
}
QUIET_PPS = ('MusicTags', 'TrackFiles', 'SquareArt')
VC_SORT = {'h264': 'vcodec:h264', 'vp9': 'vcodec:vp9', 'av1': 'vcodec:av01', 'h265': 'vcodec:h265'}
FMT_ID = re.compile(r'[^\s,/+\[\]()]{1,80}')
ACTIVE = ('queued', 'starting', 'downloading', 'processing')
PLAYABLE = {'.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.opus': 'audio/ogg', '.ogg': 'audio/ogg', '.flac': 'audio/flac',
            '.wav': 'audio/wav', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.mka': 'audio/x-matroska'}


def safe_label(s):
    return re.sub(r'[^\w .+-]', '', str(s or ''))[:40].strip()


def text(v, n=200):
    return re.sub(r'[\x00-\x1f]', ' ', str(v or '')).strip()[:n]


def clean_request(req):
    n = req.get('n')
    r = {
        'url': norm_url(req.get('url')), 'mode': req.get('mode'), 'cookies': req.get('cookies') or '', 'extra': req.get('extra') or '',
        'folder': str(req.get('folder') or DEFAULTS['folder']).strip(),
        'tags': bool(req.get('tags')), 'art': bool(req.get('art')), 'cut': bool(req.get('cut')),
        'names': req.get('names') if req.get('names') in ENUMS['names'] else 'artist-title',
        'video_id': req.get('video_id') or '', 'audio_id': req.get('audio_id') or '', 'codec': req.get('codec') or 'auto',
        'container': req.get('container') or 'mp4', 'afmt': req.get('afmt') or 'mp3', 'abr': str(req.get('abr') or '320'),
        'q': req.get('q') if isinstance(req.get('q'), int) and req.get('q') > 0 else None, 'label': safe_label(req.get('label')),
        # what the row shows before yt-dlp has read the page
        'title': text(req.get('title'), 300), 'thumbnail': text(req.get('thumbnail'), 2000), 'chip': text(req.get('chip'), 80),
        'vid': text(req.get('vid'), 64),
        # tags typed on the page (empty = guess them)
        'artist': text(req.get('artist')), 'track': text(req.get('track'), 300), 'album': text(req.get('album')),
        'album_artist': text(req.get('album_artist')), 'year': text(req.get('year'), 10),
        'album_mode': bool(req.get('album_mode')), 'n': n if isinstance(n, int) and 0 < n < 10000 else None,
        'expect': [{'id': str(e.get('id')), 'kind': 'audio' if e.get('kind') == 'audio' else 'video', 'size': int(e['size']) if isinstance(e.get('size'), (int, float)) else None}
                   for e in (req.get('expect') or [])[:3] if isinstance(e, dict)],
    }
    if r['mode'] not in ('video', 'audio'):
        raise BadRequest('mode must be audio or video')
    if r['container'] not in ('mp4', 'mkv', 'webm'):
        raise BadRequest('Unknown container.')
    if r['afmt'] not in ENUMS['afmt'] or r['abr'] not in ENUMS['abr']:
        raise BadRequest('Unknown audio format.')
    for k in ('video_id', 'audio_id'):
        if r[k] and not FMT_ID.fullmatch(r[k]):
            raise BadRequest('Bad format id.')
    if r['mode'] == 'video' and r['container'] == 'webm' and r['codec'] in ('h264', 'h265'):
        raise BadRequest('H.264 / H.265 can’t go in WebM — pick MP4 or MKV.')
    split_extra(r['extra'])                          # fail now, not in the worker
    return r


def out_template(r):
    """Artist - Title.mp3, or Title.mp3; music videos add their quality; albums go in their own folder, numbered."""
    name = '%(track,title).120B' if r['names'] == 'title' else '%(artist|Unknown artist).80B - %(track,title).120B'
    if r['mode'] == 'video' and r['label']:
        name += f" ({r['label']})"
    if r['album_mode']:
        return f"%(album|Playlist).100B/{'%(track_number)02d ' if r['n'] else ''}{name}.%(ext)s"
    return f'{name}.%(ext)s'


def download_args(r, folder):
    a = common_args(r) + ['-P', str(folder), '--no-mtime', '-o', out_template(r)]
    if r['mode'] == 'audio':
        t = r['afmt']
        pref = {'m4a': 'ba[acodec^=mp4a]/ba/b', 'opus': 'ba[acodec^=opus]/ba/b'}.get(t, 'ba/b')
        a += ['-f', f"{r['audio_id']}/{pref}" if r['audio_id'] else pref, '-x', '--audio-format', t]
        if t == 'mp3':
            a += ['--audio-quality', r['abr'] + 'K']
        elif t in ('m4a', 'opus'):
            a += ['--audio-quality', '0']             # only matters if it has to re-encode
        art_ok = t != 'wav'
    else:
        c, sel = r['container'], []
        if r['video_id']:
            sel.append(f"{r['video_id']}+{r['audio_id']}" if r['audio_id'] else r['video_id'])
        aud = {'mp4': '(ba[acodec^=mp4a]/ba)', 'webm': '(ba[acodec^=opus]/ba[ext=webm]/ba)'}.get(c, 'ba')
        sel += [f'bv*+{aud}', 'b']                    # if the exact streams are gone, the nearest ones (sorted by -S)
        a += ['-f', '/'.join(sel), '--merge-output-format', c, '--remux-video', c]
        sort = [s for s in (f"res:{r['q']}" if r['q'] else None, VC_SORT.get(r['codec'])) if s]
        if sort:
            a += ['-S', ','.join(sort)]
        art_ok = c in ('mp4', 'mkv')
    if r['art'] and art_ok:
        a.append('--embed-thumbnail')
    if r['tags']:
        a.append('--embed-metadata')
    if r['cut']:
        a += ['--sponsorblock-remove', 'music_offtopic']
    return a + split_extra(r['extra'])


class MusicTagsPP(PostProcessor):
    """Before the file is named: artist, title, album, track number and year (see guess_tags; typed tags win)."""

    def __init__(self, job):
        super().__init__(None)
        self.job = job

    def run(self, info):
        r, g = self.job.req, guess_tags(info)
        t = {k: r.get(k) or g.get(k) or '' for k in ('artist', 'track', 'album', 'year')}
        if t['artist']:
            info['artist'], info['artists'] = t['artist'], [t['artist']]
        if t['track']:
            info['track'] = t['track']
        if t['album']:
            info['album'] = t['album']
        if r.get('album_artist'):
            info['album_artist'], info['album_artists'] = r['album_artist'], [r['album_artist']]
        if r.get('n') and r.get('album_mode'):
            info['track_number'] = r['n']
        if t['year']:
            info['meta_date'] = t['year']            # a song's year, not the day the video went up
        info['meta_genre'] = ''                      # YouTube's "Music" category / video tags make poor genres
        if r['mode'] == 'audio':
            info['meta_description'] = info['meta_synopsis'] = ''   # no video descriptions inside songs
        with self.job.lock:
            self.job.tags = {**t, 'n': r.get('n') if r.get('album_mode') else None}
            self.job.vid = info.get('id') or self.job.vid
            self.job.duration = info.get('duration')
            self.job.rev += 1
        return [], info


def ffmpeg_exe():
    ff = STATUS.get().get('ffmpeg')
    return ff['path'] if ff else shutil.which('ffmpeg')


class SquareArtPP(PostProcessor):
    """Before the download: crop the thumbnail to its centre square, so songs get album-art covers (YouTube Music's
    16:9 thumbnails carry the square art in the middle)."""

    def run(self, info):
        exe = ffmpeg_exe()
        for t in info.get('thumbnails') or []:
            src = t.get('filepath')
            if not exe or not src or not os.path.exists(src):
                continue
            base, ext = os.path.splitext(src)
            out = base + ('.png' if ext.lower() == '.png' else '.jpg')
            tmp = base + '.square' + os.path.splitext(out)[1]
            r = subprocess.run([exe, '-v', 'error', '-nostdin', '-y', '-i', src, '-vf', "crop='min(iw,ih)':'min(iw,ih)'", '-frames:v', '1',
                                '-q:v', '2', tmp], capture_output=True, timeout=60, **NO_WINDOW)
            if r.returncode == 0 and os.path.exists(tmp):
                if os.path.abspath(src) != os.path.abspath(out):
                    os.remove(src)
                os.replace(tmp, out)
                t['filepath'] = out
            elif os.path.exists(tmp):
                os.remove(tmp)
        return [], info


class TrackFilesPP(PostProcessor):
    """Runs before the download: notes the thumbnail / subtitle files yt-dlp just wrote, so a cancel can remove them."""

    def __init__(self, job):
        super().__init__(None)
        self.job = job

    def run(self, info):
        with self.job.lock:
            for t in info.get('thumbnails') or []:
                if t.get('filepath'):
                    self.job.side.add(t['filepath'])
            for s in (info.get('requested_subtitles') or {}).values():
                if s.get('filepath'):
                    self.job.side.add(s['filepath'])
        return [], info


def final_path(info):
    for d in reversed((info or {}).get('requested_downloads') or []):
        if d.get('filepath') and os.path.exists(d['filepath']):
            return d['filepath']
    fp = (info or {}).get('filepath')
    return fp if fp and os.path.exists(fp) else None


def audio_peaks(path, duration=None, n=200):
    """The file's real waveform: n loudness values 0…1 (RMS of the decoded audio, at a low sample rate)."""
    exe = ffmpeg_exe()
    if not exe or not path:
        return None
    rate = max(200, min(4000, int(1_500_000 / max(1.0, duration or 300))))
    try:
        r = subprocess.run([exe, '-v', 'error', '-nostdin', '-i', path, '-vn', '-ac', '1', '-ar', str(rate), '-f', 's16le', '-'],
                           capture_output=True, timeout=180, **NO_WINDOW)
    except (OSError, subprocess.SubprocessError):
        return None
    pcm = array.array('h')
    pcm.frombytes(r.stdout[:len(r.stdout) // 2 * 2])
    if sys.byteorder == 'big':
        pcm.byteswap()
    if len(pcm) < n * 4:
        return None
    step, out = len(pcm) / n, []
    for i in range(n):
        seg = pcm[int(i * step):int((i + 1) * step)]
        out.append(math.sqrt(sum(map(operator.mul, seg, seg)) / len(seg)) if len(seg) else 0.0)
    top = max(out) or 1.0
    return [round((v / top) ** 0.8, 3) for v in out]


class Job:
    def __init__(self, jid, req):
        self.id, self.req, self.lock = jid, req, threading.Lock()
        self.state, self.phase, self.error, self.hint, self.note = 'queued', 'Waiting for a free slot', None, None, None
        self.streams, self.expect = {}, list(req['expect'])
        self.speed = self.eta = self.frag = None
        self.file = self.size = self.peaks = self.duration = None
        self.tags, self.vid = {}, req.get('vid') or ''
        self.folder = req['folder']
        self.created, self.side, self.cancel = set(), set(), threading.Event()
        self.t0, self.t_end, self.rev = time.time(), None, 0
        self.log = Log(self)

    # -- yt-dlp callbacks (worker thread) --
    def on_log(self, msg):
        if 'has already been downloaded' in msg:
            with self.lock:
                self.note = 'Already in the folder — kept that file'

    def on_progress(self, d):
        if self.cancel.is_set():
            raise DownloadCancelled('Cancelled')
        st, info = d.get('status'), d.get('info_dict') or {}
        fid = str(info.get('format_id') or 'file')
        with self.lock:
            s = self.streams.get(fid)
            if s is None:
                kind = 'video' if info.get('vcodec') not in (None, 'none') else 'audio'
                s = self.streams[fid] = {'id': fid, 'kind': kind, 'done': 0, 'total': None, 'finished': False}
                if self.expect and fid not in {e['id'] for e in self.expect}:
                    self.expect = []                    # yt-dlp fell back to other streams: their sizes aren't known ahead
            if st == 'downloading':
                self.state = 'downloading'
                s['done'] = d.get('downloaded_bytes') or 0
                tot = d.get('total_bytes') or d.get('total_bytes_estimate')
                if tot:
                    s['total'] = tot
                self.speed, self.eta = d.get('speed'), d.get('eta')
                fi, fc = d.get('fragment_index'), d.get('fragment_count')
                self.frag = [fi, fc] if fi and fc else None
                many = len(self.streams) > 1 or len(self.expect) > 1 or bool(self.req['video_id'] and self.req['audio_id'])
                self.phase = (f"{s['kind'].title()} stream" if many else 'Downloading')
                for k in ('tmpfilename', 'filename'):
                    if d.get(k):
                        self.created.add(d[k])
            elif st == 'finished':
                s['finished'] = True
                s['done'] = s['total'] = d.get('total_bytes') or d.get('downloaded_bytes') or s['done'] or s['total'] or 0
                self.speed = self.eta = self.frag = None
            self.rev += 1

    def on_pp(self, d):
        name, st = d.get('postprocessor') or '', d.get('status')
        if name in QUIET_PPS:
            return
        with self.lock:
            if st == 'started':
                self.state = 'processing'
                label = PP_LABELS.get(name) or ('Fixing up the file' if name.startswith('Fixup') else name)
                if name == 'ExtractAudio' and self.req['afmt'] != 'best':
                    label = f"Converting to {self.req['afmt'].upper()}"
                self.phase = label
                self.speed = self.eta = self.frag = None
            elif st == 'finished' and name in ('MoveFiles', 'MoveFilesAfterDownload'):
                fp = (d.get('info_dict') or {}).get('filepath')
                if fp:
                    self.file = fp
            self.rev += 1

    # -- the worker --
    def run(self):
        if self.cancel.is_set():
            return self.finish('cancelled', phase='Cancelled')
        with self.lock:
            self.state, self.phase, self.rev = 'starting', 'Asking YouTube for the stream', self.rev + 1
        try:
            folder = Path(os.path.expanduser(os.path.expandvars(self.req['folder'])))
            folder.mkdir(parents=True, exist_ok=True)
            self.folder = str(folder)
            params = ydl_params(download_args(self.req, folder), self.log)
            params['progress_hooks'] = [self.on_progress]
            params['postprocessor_hooks'] = [self.on_pp]
            with new_ydl(params) as ydl:
                ydl.add_post_processor(MusicTagsPP(self), when='pre_process')
                if self.req['mode'] == 'audio' and self.req['art']:
                    ydl.add_post_processor(SquareArtPP(None), when='before_dl')
                ydl.add_post_processor(TrackFilesPP(self), when='before_dl')
                info = ydl.extract_info(self.req['url'], download=True)
            path = final_path(info) or self.file
            if not path and self.log.errors:             # "-i" in the extra options: yt-dlp carried on past an error
                raise DownloadError(self.log.errors[-1])
            with self.lock:
                self.file = path
                self.size = os.path.getsize(path) if path and os.path.exists(path) else None
                self.state, self.phase, self.rev = 'processing', 'Reading the waveform', self.rev + 1
            peaks = audio_peaks(path, self.duration)
            with self.lock:
                self.peaks = peaks
            self.finish('done', phase=self.note or 'Saved')
        except DownloadCancelled:
            self.cleanup()
            self.finish('cancelled', phase='Cancelled')
        except DownloadError as e:
            if self.cancel.is_set():
                self.cleanup()
                return self.finish('cancelled', phase='Cancelled')
            msg = str(e)
            self.cleanup(partial=False)                  # keep the .part files: Retry resumes them
            self.finish('error', phase=short_msg(msg), error=short_msg(msg), hint=hint_for(msg) or hint_for(self.log.tail(40)))
        except (BadRequest, OSError) as e:
            self.finish('error', phase=str(e), error=str(e), hint=hint_for(str(e)))
        except Exception as e:                       # a bug: keep the app alive, show what happened
            traceback.print_exc()
            self.finish('error', phase=f'{type(e).__name__}: {e}', error=f'{type(e).__name__}: {e}', hint='')

    def finish(self, state, phase='', error=None, hint=None):
        with self.lock:
            self.state, self.phase, self.error, self.hint = state, phase, error, hint
            self.speed = self.eta = self.frag = None
            self.t_end, self.rev = time.time(), self.rev + 1

    def cleanup(self, partial=True):
        """Remove what this job wrote and won't need: the cover art / subtitles fetched for embedding, and after a cancel
        also the partial and intermediate stream files. Never anything that was in the folder before."""
        root = os.path.abspath(self.folder or '.')
        with self.lock:
            files = list(self.side) + (list(self.created) if partial else [])
        for f in files:
            for p in [f, f + '.ytdl', *glob.glob(glob.escape(f) + '-Frag*')]:
                try:
                    if os.path.abspath(p).startswith(root + os.sep) and os.path.isfile(p):
                        os.remove(p)
                except OSError:
                    pass

    def snap(self):
        with self.lock:
            streams = [dict(s) for s in self.streams.values()]
            seen = {s['id'] for s in streams}
            pend = [e for e in self.expect if e['id'] not in seen]
            total = sum(s['total'] or 0 for s in streams) + sum(e['size'] or 0 for e in pend)
            known = all(s['total'] for s in streams) and all(e['size'] for e in pend)
            done = sum(s['done'] for s in streams)
            if self.state in ('processing', 'done'):
                pct = 100.0
            elif total and done:
                pct = min(100.0 if known else 99.0, done * 100 / total)
            else:
                pct = 0.0 if self.state in ('queued', 'starting') else None
            eta = (total - done) / self.speed if self.speed and known and total > done else self.eta
            r, ext = self.req, os.path.splitext(self.file or '')[1].lower()
            return {
                'id': self.id, 'url': r['url'], 'title': r['title'] or r['url'], 'thumb': r['thumbnail'], 'chip': r['chip'],
                'mode': r['mode'], 'state': self.state, 'phase': self.phase, 'pct': pct, 'done': done,
                'total': total or None, 'speed': self.speed, 'eta': eta, 'frag': self.frag, 'file': self.file,
                'name': os.path.basename(self.file) if self.file else None, 'size': self.size, 'folder': self.folder,
                'error': self.error, 'hint': self.hint, 'note': self.note, 'rev': self.rev,
                'elapsed': round((self.t_end or time.time()) - self.t0, 1), 'cancelling': self.cancel.is_set() and self.state in ACTIVE,
                'artist': self.tags.get('artist') or r['artist'], 'track': self.tags.get('track') or r['track'],
                'album': self.tags.get('album') or r['album'], 'n': self.tags.get('n') or (r['n'] if r['album_mode'] else None),
                'vid': self.vid, 'duration': self.duration, 'peaks': self.peaks,
                'playable': self.state == 'done' and ext in PLAYABLE and bool(self.file) and os.path.exists(self.file),
            }


class Jobs:
    def __init__(self, workers):
        self.lock, self.items, self.n = threading.Lock(), {}, 0
        self.pool = concurrent.futures.ThreadPoolExecutor(max_workers=max(1, workers), thread_name_prefix='music-job')

    def _start(self, r):
        with self.lock:
            self.n += 1
            job = self.items[f'j{self.n}'] = Job(f'j{self.n}', r)
        self.pool.submit(job.run)
        return job

    def add(self, req):
        return self._start(clean_request(req))

    def add_many(self, body):
        """An album or playlist: one job per track, all checked before any starts."""
        tracks = [t for t in body.get('tracks') or [] if isinstance(t, dict)][:PLAYLIST_MAX]
        if not tracks:
            raise BadRequest('No tracks picked.')
        common = {k: v for k, v in body.items() if k != 'tracks'}
        reqs = [clean_request({**common, 'url': t.get('url'), 'title': t.get('title'), 'thumbnail': t.get('thumb'), 'vid': t.get('id'),
                               'n': t.get('n'), 'artist': common.get('artist') or '', 'track': ''}) for t in tracks]
        return [self._start(r) for r in reqs]

    def get(self, jid):
        with self.lock:
            job = self.items.get(jid)
        if not job:
            raise BadRequest('No such download (the app may have restarted).')
        return job

    def snaps(self):
        with self.lock:
            jobs = list(self.items.values())
        return [j.snap() for j in jobs]

    def active(self):
        with self.lock:
            return any(j.state in ACTIVE for j in self.items.values())

    def act(self, jid, what):
        job = self.get(jid)
        if what == 'cancel':
            if job.state == 'processing':
                raise BadRequest('Almost done — it can’t be stopped while ffmpeg finishes the file.')
            job.cancel.set()
            if job.state == 'queued':                 # never started: the worker will see the flag and stop at once
                job.finish('cancelled', phase='Cancelled')
            with job.lock:
                job.rev += 1
        elif what == 'remove':
            if job.state in ACTIVE:
                raise BadRequest('Cancel it first.')
            with self.lock:
                self.items.pop(jid, None)
            return {'removed': jid}
        elif what == 'retry':
            if job.state in ACTIVE:
                raise BadRequest('It is still running.')
            with self.lock:
                self.items.pop(jid, None)
            new = self._start(job.req)
            return {'job': new.snap(), 'replaced': jid}
        elif what == 'reveal':
            if job.file and os.path.exists(job.file):
                open_path(job.file, reveal=True)
            else:
                open_path(job.folder)
        return {'job': job.snap()}

    def clear(self):
        with self.lock:
            for jid in [k for k, j in self.items.items() if j.state not in ACTIVE]:
                del self.items[jid]


# ---------------------------------------------------------------------------------------------------------------------
# this computer: open a folder, show a file, pick a folder, update yt-dlp

def open_path(path, reveal=False):
    path = os.path.normpath(os.path.expanduser(str(path or '')))
    if not os.path.exists(path):
        raise BadRequest('That folder doesn’t exist yet — it is created with the first download.')
    if not reveal and not os.path.isdir(path):      # opening a file would run it (an .exe, a script): folders only
        raise BadRequest('That isn’t a folder.')
    if IS_WIN:
        if reveal and os.path.isfile(path):
            subprocess.Popen(f'explorer /select,"{path}"')
        else:
            os.startfile(path)  # noqa: S606 — opens the folder in Explorer
    elif sys.platform == 'darwin':
        subprocess.Popen(['open', '-R', path] if reveal else ['open', path])
    else:
        subprocess.Popen(['xdg-open', os.path.dirname(path) if reveal and os.path.isfile(path) else path])


PICK_SCRIPT = r'''
import sys, tkinter as tk
from tkinter import filedialog
root = tk.Tk(); root.withdraw()
try: root.attributes('-topmost', True)
except Exception: pass
start = sys.argv[1] if len(sys.argv) > 1 else ''
p = filedialog.askdirectory(parent=root, initialdir=start or None, title='Save music to', mustexist=False)
sys.stdout.buffer.write((p or '').encode('utf-8'))
'''


def pick_folder(start):
    try:
        r = subprocess.run([sys.executable, '-c', PICK_SCRIPT, os.path.expanduser(str(start or ''))], capture_output=True, timeout=900,
                           env=dict(os.environ, PYTHONIOENCODING='utf-8'))
    except (OSError, subprocess.SubprocessError):
        raise BadRequest('The folder picker didn’t open — type the folder path instead.') from None
    if r.returncode != 0:
        raise BadRequest('The folder picker needs tkinter (it comes with the python.org installer) — type the path instead.')
    p = r.stdout.decode('utf-8', 'replace').strip()
    return os.path.normpath(p) if p else ''


UPDATE_LOCK = threading.Lock()


def installed_ytdlp():
    try:
        return importlib.metadata.version('yt-dlp')
    except importlib.metadata.PackageNotFoundError:
        return None


def update_ytdlp():
    if JOBS.active():
        raise BadRequest('Wait until the downloads finish, then update.')
    if not UPDATE_LOCK.acquire(blocking=False):
        raise BadRequest('Already updating.')
    try:
        r = subprocess.run([sys.executable, '-m', 'pip', 'install', '-U', '--disable-pip-version-check', 'yt-dlp[default,deno]'],
                           capture_output=True, timeout=900, **NO_WINDOW)
        out = (r.stdout + r.stderr).decode('utf-8', 'replace')
        if r.returncode != 0:
            raise Failed('pip couldn’t update yt-dlp.', 'Run in a terminal:  python -m pip install -U "yt-dlp[default,deno]"', out[-1500:])
        new = installed_ytdlp()
        changed = vtuple(new) != vtuple(yt_dlp.version.__version__)
        if changed:
            threading.Timer(0.8, restart).start()
        return {'ok': True, 'version': new, 'restart': changed}
    finally:
        UPDATE_LOCK.release()


def restart():
    """Start again so the new yt-dlp is loaded. Start.bat / start.sh run the app in a loop and restart it on exit code 3."""
    if os.environ.get('MUSIC_LAUNCHER') == '1':
        os._exit(3)
    args = [a for a in sys.argv[1:] if a not in ('--no-browser', '--restarted')]
    subprocess.Popen([sys.executable, str(APP_DIR / 'app.py'), *args, '--no-browser', '--restarted'])
    os._exit(0)


# ---------------------------------------------------------------------------------------------------------------------
# the web server

MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
        '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2'}
LOCAL_HOST = re.compile(r'(127\.0\.0\.1|localhost|\[::1\])(:\d+)?')


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = not IS_WIN                 # on Windows that flag would let a second copy bind the same port


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = f'music-downloader/{VERSION}'

    def log_message(self, *args):
        pass

    def host_ok(self):
        if not LOCAL_HOST.fullmatch(self.headers.get('Host', '')):
            return False                              # DNS rebinding: a foreign name pointing at 127.0.0.1
        o = self.headers.get('Origin')
        return not o or bool(re.fullmatch(r'https?://' + LOCAL_HOST.pattern, o))

    def send(self, code, data, ctype, cache='no-store'):
        try:
            self.send_response(code)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', cache)
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.end_headers()
            self.wfile.write(data)
        except OSError:                               # the browser went away mid-answer
            pass

    def send_file(self, path):
        """Stream a file, with byte ranges so the player can seek."""
        size = os.path.getsize(path)
        start, end, code = 0, size - 1, 200
        m = re.fullmatch(r'bytes=(\d*)-(\d*)', self.headers.get('Range', '').strip())
        if m and (m[1] or m[2]):
            if m[1]:
                start, end = int(m[1]), min(int(m[2]) if m[2] else size - 1, size - 1)
            else:
                start = max(0, size - int(m[2]))
            if start > end:
                try:
                    self.send_response(416)
                    self.send_header('Content-Range', f'bytes */{size}')
                    self.send_header('Content-Length', '0')
                    self.end_headers()
                except OSError:
                    pass
                return
            code = 206
        try:
            self.send_response(code)
            self.send_header('Content-Type', PLAYABLE.get(os.path.splitext(path)[1].lower(), 'application/octet-stream'))
            self.send_header('Content-Length', str(end - start + 1))
            self.send_header('Accept-Ranges', 'bytes')
            if code == 206:
                self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            with open(path, 'rb') as f:
                f.seek(start)
                left = end - start + 1
                while left > 0:
                    chunk = f.read(min(1 << 16, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except OSError:                               # the player let go (seeked, paused, closed)
            pass

    def json(self, obj, code=200):
        self.send(code, json.dumps(obj, ensure_ascii=False, default=str).encode('utf-8'), 'application/json; charset=utf-8')

    def do_GET(self):
        if not self.host_ok():
            return self.send(403, b'Forbidden', 'text/plain')
        path = urllib.parse.urlsplit(self.path).path
        if path in ('/', '/index.html'):
            boot = json.dumps({'token': TOKEN, 'settings': SETTINGS.get(), 'version': VERSION}, ensure_ascii=False).replace('</', '<\\/')
            html = INDEX_FILE.read_text('utf-8').replace('/*__BOOT__*/', f'window.APP_BOOT = {boot};')
            return self.send(200, html.encode('utf-8'), MIME['.html'])
        if path == '/api/ping':
            return self.json({'app': APP})
        if path.startswith('/static/'):
            p = (STATIC_DIR / urllib.parse.unquote(path[len('/static/'):])).resolve()
            if STATIC_DIR in p.parents and p.is_file():
                return self.send(200, p.read_bytes(), MIME.get(p.suffix.lower(), 'application/octet-stream'), 'no-cache')
            return self.send(404, b'Not found', 'text/plain')
        m = re.fullmatch(r'/api/jobs/(j\d+)/file', path)
        if m:                                         # a finished file, for the page's player (an <audio> can't send headers)
            t = (urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query).get('t') or [''])[0]
            if not secrets.compare_digest(t.encode('utf-8', 'replace'), TOKEN.encode()):
                return self.send(403, b'Forbidden', 'text/plain')
            try:
                job = JOBS.get(m[1])
            except BadRequest:
                return self.send(404, b'Not found', 'text/plain')
            if not job.file or not os.path.isfile(job.file):
                return self.send(404, b'The file is gone', 'text/plain')
            return self.send_file(job.file)
        if path == '/favicon.ico':
            return self.send(200, (STATIC_DIR / 'favicon.svg').read_bytes(), MIME['.svg'], 'no-cache')
        if path.startswith('/api/'):
            return self.api('GET', path[5:], None)
        self.send(404, b'Not found', 'text/plain')

    def do_POST(self):
        if not self.host_ok():
            return self.send(403, b'Forbidden', 'text/plain')
        path = urllib.parse.urlsplit(self.path).path
        if not path.startswith('/api/'):
            return self.send(404, b'Not found', 'text/plain')
        n = int(self.headers.get('Content-Length') or 0)
        if n > 1_000_000:
            return self.json({'error': 'Request too large.'}, 413)
        try:
            body = json.loads(self.rfile.read(n) or b'{}')
        except ValueError:
            return self.json({'error': 'Bad JSON.'}, 400)
        self.api('POST', path[5:], body if isinstance(body, dict) else {})

    def api(self, method, name, body):
        if not secrets.compare_digest(self.headers.get('X-Token', '').encode('utf-8', 'replace'), TOKEN.encode()):
            return self.json({'error': 'The app restarted — reload the page.', 'reload': True}, 403)
        try:
            if method == 'GET':
                if name == 'status':
                    return self.json(STATUS.get())
                if name == 'jobs':
                    return self.json({'jobs': JOBS.snaps()})
                if name == 'settings':
                    return self.json(SETTINGS.get())
            else:
                if name == 'settings':
                    return self.json(SETTINGS.update(body))
                if name == 'analyze':
                    return self.json(analyze(body))
                if name == 'download':
                    if isinstance(body.get('tracks'), list):
                        return self.json({'jobs': [j.snap() for j in JOBS.add_many(body)]})
                    return self.json({'job': JOBS.add(body).snap()})
                if name == 'jobs/clear':
                    JOBS.clear()
                    return self.json({'jobs': JOBS.snaps()})
                m = re.fullmatch(r'jobs/(j\d+)/(cancel|remove|retry|reveal)', name)
                if m:
                    return self.json(JOBS.act(m[1], m[2]))
                if name == 'folder/open':
                    open_path(body.get('folder') or DEFAULTS['folder'])
                    return self.json({'ok': True})
                if name == 'folder/pick':
                    return self.json({'folder': pick_folder(body.get('folder'))})
                if name == 'status/refresh':
                    STATUS.refresh()
                    return self.json(STATUS.get())
                if name == 'update':
                    return self.json(update_ytdlp())
            return self.json({'error': 'Not found.'}, 404)
        except BadRequest as e:
            return self.json({'error': str(e)}, 400)
        except Failed as e:
            return self.json({'error': e.msg, 'hint': e.hint, 'detail': e.detail}, 422)
        except Exception as e:
            traceback.print_exc()
            return self.json({'error': f'{type(e).__name__}: {e}'}, 500)


def ping(port):
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{port}/api/ping', timeout=1.5) as r:
            return json.load(r).get('app') == APP
    except Exception:
        return False


def bind(port, wait=0.0):
    deadline = time.time() + wait
    while True:
        for p in range(port, port + 20):
            try:
                return Server(('127.0.0.1', p), Handler)
            except OSError:
                if time.time() < deadline:            # restarting: the old copy is still letting go of the port
                    break
        else:
            raise SystemExit(f'No free port between {port} and {port + 19}.')
        time.sleep(0.3)


SETTINGS = Settings(SETTINGS_FILE)
STATUS = Status()
JOBS = Jobs(3)


def main():
    global JOBS
    ap = argparse.ArgumentParser(description='Local web page for downloading music with yt-dlp.')
    ap.add_argument('--port', type=int, default=8765)
    ap.add_argument('--workers', type=int, default=3, help='how many downloads run at the same time (default 3)')
    ap.add_argument('--no-browser', action='store_true', help="don't open the page")
    ap.add_argument('--restarted', action='store_true', help=argparse.SUPPRESS)
    a = ap.parse_args()
    if not a.restarted and ping(a.port):              # already running (Start.bat clicked twice): just show it
        print(f'Already running at http://127.0.0.1:{a.port}/')
        if not a.no_browser:
            webbrowser.open(f'http://127.0.0.1:{a.port}/')
        return
    JOBS = Jobs(a.workers)
    threading.Thread(target=STATUS.refresh, daemon=True).start()
    srv = bind(a.port, wait=10 if a.restarted else 0)
    url = f'http://127.0.0.1:{srv.server_address[1]}/'
    print(f'\n  Music Downloader {VERSION} · yt-dlp {yt_dlp.version.__version__}\n  Open {url}   (keep this window open; Ctrl+C stops it)\n')
    if not a.no_browser:
        threading.Timer(0.5, webbrowser.open, [url]).start()
    try:
        srv.serve_forever(poll_interval=0.3)
    except KeyboardInterrupt:
        print('Stopped.')


if __name__ == '__main__':
    main()
