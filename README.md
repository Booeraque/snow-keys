# Labubu keys

A small browser piano trainer for a USB MIDI keyboard, made as a personal New Year gift.

**Live:** https://booeraque.github.io/snow-keys/

- Plain HTML, CSS and JavaScript (ES modules). No build step, no server, no external requests.
- Web MIDI for the keyboard, Web Audio for the sound (the keyboard itself has no speakers).
- Falling-notes trainer with a "wait for the right note" mode, tempo and hand controls, and an easy/full difficulty switch.
- Songs can be imported from `.mid` files; they are stored in the browser only.
- The interface is in Russian.

## Run locally

Web MIDI needs `https://` or `localhost`, so open it through a local server in Chrome or Edge:

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

Without a MIDI keyboard, the computer keys `A W S E D F T G Y H U J K` play notes.

## Tests

```sh
node --test
```

## Layout

| Path | Contents |
| --- | --- |
| `js/midi.js`, `js/player.js` | MIDI parsing and trainer logic (no DOM, covered by tests) |
| `js/audio.js` | Web Audio synth and sound presets |
| `js/ui.js` | Interface |
| `js/greeting.js` | Greeting text |
| `songs/` | Built-in song (public domain) |
| `vendor/` | Local copies of `@tonejs/midi` and the Shantell Sans font |
