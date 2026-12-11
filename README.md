# Neon Fret

A five-lane note-highway rhythm game for iPad (Safari), English and Russian GUI.
Plain HTML/CSS/JS, no build step. Live at https://levigeorgelapsley.github.io/katyona/
(GitHub Pages serves the `gh-pages` branch: publish with `git push origin main main:gh-pages`).

## Songs

The MP3s are **not** in this repo (they're commercial tracks). A small server on the Pi
(`pi/neonfret-audio.py`, behind Tailscale Funnel at `/neonfret`) serves them, with no key
(the first links had `?k=<key>`; they still work). Keeping them off GitHub avoids a copyright
takedown of the repo and site.
All songs download automatically the first time the game opens with the link and are kept
on the iPad in IndexedDB; `sw.js` keeps the game itself (page, code, charts) for offline play
and refills it on each online open. Not Cache Storage for songs: Qiz2 and dezzie share this
github.io origin and their service workers delete every cache they don't own.

## Charts

`tools/make_charts.py` builds `charts/*.json` from `audio/*.mp3` (numpy + ffmpeg only):
spectral-flux onsets → tempo and a fixed beat grid → 16th-note candidates → per-difficulty
selection (Easy 3 lanes … Expert 5 lanes with chords), lanes follow melodic motion (chroma),
sustains where the sound holds, "surge" (star) phrases about every 22 s.

    ../dissertation/.venv/bin/python tools/make_charts.py [song-id]

To add a song: put `audio/<id>.mp3`, add it to `SONGS` in the script, rebuild, rsync the MP3
to `levi.local:neonfret/audio/`, commit the chart.

## Local preview

`python3 -m http.server 8130` here, open http://localhost:8130 (uses `audio/` directly).
Keyboard: A S D F G = lanes, space = surge, Esc = pause.
