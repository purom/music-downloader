# Music Downloader

A small app that runs on your own computer. Paste a YouTube or YouTube Music link (a song, an album or a playlist), pick a format, and it saves tagged songs with album art, using [yt-dlp](https://github.com/yt-dlp/yt-dlp) and ffmpeg. Finished songs play right in the page.

- **Formats:** MP3 (320 / 256 / 192 / 128k), M4A, Opus, FLAC, WAV, or **Original** (YouTube's own audio, untouched).
- **Tags:** artist, title, album, year, and track numbers for albums. YouTube Music links carry real tags. For ordinary videos the app reads titles like *Artist - Song (Official Video)* and drops the junk. You can edit every tag before downloading.
- **Album art:** the thumbnail, cut to a square and embedded in the file.
- **Albums and playlists:** tick the tracks you want, then save them as an album (its own folder, `01 Artist - Title.mp3`, album and album-artist tags) or as separate songs. A song link that belongs to a playlist offers you the whole list.
- **Music video:** the second tab keeps the video options: quality, codec (H.264 / VP9 / AV1) and container (MP4 / MKV / WebM).
- **Player:** each download is a waveform that fills as the file arrives. When the file lands, the waveform turns into the song's real one and plays it: click the cover, click the waveform to jump, press Space to pause. An album plays through to the next track. The equaliser logo and the line across the background move with the music.

## Start

**Windows:** double-click **`Start.bat`**. That's all: it installs anything missing, then opens the page.

- **Python:** if Python 3.11 to 3.15 isn't installed, it installs Python 3.14 from python.org for your user account. No admin rights are needed, and it runs the installer only if it's signed by the Python Software Foundation.
- **Libraries:** it makes a private `.venv` folder and installs the libraries below into it (about 120 MB).
- **Updates:** later starts take a few seconds. Once a day it checks for library updates, because yt-dlp has to keep up with YouTube.

If Windows SmartScreen stops Start.bat ("Windows protected your PC"), click **More info**, then **Run anyway**.

**macOS / Linux:** install Python 3.11 or newer, then run `./start.sh`.

The libraries the first start installs:

- yt-dlp with its YouTube challenge solver
- Deno, the JavaScript runtime that YouTube downloads need now
- ffmpeg, which converts, tags and adds the covers

Then the page opens at <http://127.0.0.1:8765>. Keep the black window open, because closing it stops the app. Closing the browser tab doesn't stop running downloads. Songs go to your Music folder unless you pick another one.

Manual start, if you prefer: `python -m pip install -r requirements.txt`, then `python app.py`. Options:

- `--port 9000`
- `--workers 4` runs 4 downloads at once (the default is 3)
- `--no-browser`

If an `ffmpeg.exe` is next to `app.py` or on your PATH, the app uses that one instead.

## Using it

1. **Paste a link.** Ctrl+V works anywhere on the page. The song, its tags and the size of each format show up in a few seconds.
2. **Check the tags and pick a format.** Your picks are remembered for next time.
3. **Download** (or Ctrl+Enter). For an album, the button says how many tracks. Rows in the Downloads list have **Cancel** (partial files are removed), **Show in folder** and **Retry**.

| Format | Good for |
|---|---|
| MP3 | plays anywhere: car stereos, old players, every phone |
| M4A (AAC) | Apple devices and iTunes; often a straight copy of YouTube's AAC stream |
| Opus | the smallest files; usually YouTube's own stream, untouched |
| FLAC | music libraries that want lossless files (the source itself is still lossy) |
| WAV | editors and DAWs; no cover art |
| Original | the best you can get: YouTube's stream bit for bit (`.opus` or `.m4a`) |

YouTube's audio is already compressed (Opus about 130 kbps, AAC 128 kbps). MP3 320 and FLAC make files that are bigger and play everywhere, but they can't sound better than the source.

**Cut the non-music parts** uses SponsorBlock to drop spoken intros and outros from music videos, where the community has marked them.

## When YouTube says no

- **"Sign in to confirm you're not a bot"**, age-restricted or members-only songs, or your private playlists: open **Advanced**, then **Cookies from a browser → Firefox**, and sign in to YouTube in Firefox. Chrome and Edge encrypt their cookies, so close those browsers completely if you pick them.
- **HTTP 403 or missing formats:** click the status badge at the top, then **Update yt-dlp**. yt-dlp releases follow YouTube's changes. The app restarts itself after updating.
- **Still blocked:** a PO-token provider plugin can help. Install it into the app's Python with `.venv\Scripts\python -m pip install bgutil-ytdlp-pot-provider`, then follow its README for the small provider service it needs.
- **Extra yt-dlp options** (under Advanced) take anything from yt-dlp's README, for example `--limit-rate 2M` or `--proxy socks5://127.0.0.1:1080`. Options that run programs or load code (`--exec`, `--netrc-cmd`, plugin options) are refused.

## Files

| File | What |
|---|---|
| `app.py` | The local server. It reads links with yt-dlp, runs downloads in a small thread pool, writes the tags, squares the covers, reads each song's waveform, streams finished songs to the page's player, and saves your picks in `settings.json` |
| `index.html`, `static/music.js`, `static/music.css`, `static/scope.js` | The page: options, the song or album card, the Downloads list with its waveform players, and the oscilloscope line in the background |
| `static/styles.css`, `static/motion.js`, `static/helpers.js` | The base: colours, layout and components; the animation library (rolling numbers, gliding highlights, goo drop, alerts, toasts); small helpers |
| `Start.bat`, `start.sh` | Set up `.venv`, then run the app (and restart it after a yt-dlp update) |

## Safety

The server only listens on 127.0.0.1 and only answers pages that it served itself: it checks the Host and Origin headers, and every request, including the player's, needs a token that is new on each start. Other websites open in the same browser can't drive it or read your files.

The app only contacts YouTube (through yt-dlp), PyPI (for the version check and updates) and, when *Cut the non-music parts* is on, SponsorBlock. The page loads its fonts from Google Fonts.

Use it for music you're allowed to keep, such as your own uploads, free releases or Creative Commons tracks.
