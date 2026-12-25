# Relighted

Visuals that move with your DJ set. A node-based VJ app for Windows, linked to Reboxed.

- **Patch editor**: a network of nodes, the properties of the clicked node on the right, one output on any screen. **Tab** opens the Add menu, sorted in six families: Image · Make, Image · Change, Image · Mix, Signal · In, Signal · Math, Output.
- **Signal nodes** (numbers, shown live on their card): MIDI In (raw 0–127, with a MIDI monitor and Learn), Reboxed, Beat, Sound In, Constant, LFO, Random, Counter → Range, Binary (bits as lamps), Math, Compare / Logic, Round / Steps, Limit, Smooth, Trigger, Toggle, Sample & Hold, Expression (safe formulas: `round(a / 127 * 8)`, `bit(a, 3)`…), Pick Channel, Merge. Drop a signal wire on an image node to drive one of its knobs (drawn dashed).
- **Reacts to the set**: every number knob can follow a signal — Reboxed decks (beat, bar, BPM, level), stems (drums, bass, other, vocals), the controller (jog, faders, pads, brakes), the mixer, a sound card input, beat-synced LFOs. Learn mode: move a control to link it.
- **53 image operators**: generators (noise, plasma, shapes, tunnel, stars, waves, cells, sparks, text, image, video loop, webcam…), effects (feedback, blur, kaleido, warp, glitch, bloom, polar, ripple, halftone, retro, scroll, freeze, threshold, key…) and mixes (mix, mask, displace, composite, switcher).
- **Editor**: Tab / double-click Add menu with search, multi-select, copy / paste, bypass (B), frame all (Home), viewer for the selected node (V), FPS meter.
- **Your own signals** (`my.<name>`): sliders, beat-synced LFOs, random on the beat, step counters, followers, triggers, toggles, math of two signals. MIDI controllers plugged into the computer work directly (`midi.cc.*`, `midi.note.*`).
- **Lights (DMX)**: the picture played on stage lights. Each light takes its colours from its zone of the picture (one colour per pixel for bars and panels; moving heads can follow the brightest spot). Art-Net, sACN (E1.31), Enttec DMX USB Pro and Open DMX cables. 2,288 lights of 212 brands, `.gdtf` and `.qxf` import, or a light described by hand.
- **Collection**: patches saved with their picture (Ctrl+S); export all or some of them as one `.rltd` file, with their images and videos, and import it in another Relighted (button or drop).
- **Updates**: the version button in the top bar checks, downloads and installs a new version.
- **AI**: Gemini (your own key) writes shaders, whole patches and images. Claude Code can drive Relighted through the bundled MCP server.

## Run

```
npm install
npm start          # the app
npm test           # unit tests
npm run smoke      # end-to-end self-test (operators, link, editor, MCP)
                   # RELIGHTED_QUIET=1: the same without a window nor the graphics card
npm run dist       # Windows installer in dist/
```

## Link with Reboxed

Reboxed 1.51+ serves its decks, mixer and controller events on `127.0.0.1:47820` (Server-Sent Events; in Reboxed 1.52+ it is the RELIGHTED extension, *Preferences › Mods / Plugins*). Relighted finds it on its own, and finds it again after Reboxed restarts.

## Claude Code

Preferences > AI agent shows the exact command, e.g.

```
claude mcp add relighted -s user -e ELECTRON_RUN_AS_NODE=1 -- "C:\…\Relighted.exe" "C:\…\resources\app.asar.unpacked\src\mcp\server.mjs"
```

Tools: `get_patch`, `list_operators`, `list_signals`, `add_node`, `set_params`, `connect`, `disconnect`, `remove_node`, `bind`, `write_shader`, `set_output`, `new_patch`, `screenshot`, `list_assets`, `generate_image`. The server talks to the running app through a local port protected by a token (`%APPDATA%\Relighted\mcp.json`).

## Code

- `src/shared/` — pure logic: image operators (GLSL), signal nodes (`sigops.js`), patch edits, signals, AI prompts, licence state
- `src/renderer/` — editor UI and the WebGL2 engine
- `src/main/` — windows, Reboxed link, local door for agents, Gemini, licence (Dodo)
- `src/mcp/server.mjs` — MCP server (stdio, no dependencies)

## Lights

- `src/shared/dmx/` — fixture files read into one short form (`profile.js`, `convert.js`), the rig (`rig.js`), picture → DMX (`render.js`), packets (`wire.js`)
- `src/main/dmx.js` sends to the network, `src/renderer/engine/serial.js` to USB boxes (own thread)
- `src/data/fixtures/` is made by `node scripts/build-fixtures.mjs <qlcplus checkout> <open-fixture-library checkout>`; licences in `LICENSES.txt`

## 0.7.0

- Lights: the visuals played on DMX lights.

## 0.6.0

- The interface of Reboxed: top bar, menus, windows, Preferences (always open on General), 8 themes, accents,
  sizes and animations. By default the look follows Reboxed's; Preferences > Appearance gives Relighted its own.
- The show (signals, drawing, output) runs in its own worker (`src/renderer/engine/worker.js`): a busy or frozen
  editor no longer holds it back. A lost graphics context, a stopped engine, an unplugged screen or sound input,
  Reboxed closed and opened again: each one recovers by itself.
- Imported pictures and videos show in the output again.
