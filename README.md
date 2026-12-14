# Relighted

Visuals that move with your DJ set. A node-based VJ app for Windows, linked to Reboxed.

- **Patch editor**: GPU image nodes (generators, effects, mixes, custom GLSL) wired together, one output on any screen.
- **Reacts to the set**: every number knob can follow a signal — Reboxed decks (beat, bar, BPM, level), stems (drums, bass, other, vocals), the controller (jog, faders, pads, brakes), the mixer, a sound card input, beat-synced LFOs. Learn mode: move a control to link it.
- **53 operators**: generators (noise, plasma, shapes, tunnel, stars, waves, cells, sparks, text, image, video loop, webcam…), effects (feedback, blur, kaleido, warp, glitch, bloom, polar, ripple, halftone, retro, scroll, freeze, threshold, key…) and mixes (mix, mask, displace, composite, switcher).
- **Editor**: Tab / double-click quick add, operator search, multi-select, copy / paste, bypass (B), frame all (Home), viewer for the selected node (V), FPS meter.
- **Your own signals** (`my.<name>`): sliders, beat-synced LFOs, random on the beat, step counters, followers, triggers, toggles, math of two signals. MIDI controllers plugged into the computer work directly (`midi.cc.*`, `midi.note.*`).
- **Updates**: the version button in the top bar checks, downloads and installs a new version.
- **AI**: Gemini (your own key) writes shaders, whole patches and images. Claude Code can drive Relighted through the bundled MCP server.

## Run

```
npm install
npm start          # the app
npm test           # unit tests
npm run smoke      # end-to-end self-test (operators, link, editor, MCP)
npm run dist       # Windows installer in dist/
```

## Link with Reboxed

Reboxed 1.51+ serves its decks, mixer and controller events on `127.0.0.1:47820` (Server-Sent Events, *Preferences › Decks & Mixer › Visuals (Relighted)*). Relighted finds it on its own.

## Claude Code

Settings › Claude Code shows the exact command, e.g.

```
claude mcp add relighted -s user -e ELECTRON_RUN_AS_NODE=1 -- "C:\…\Relighted.exe" "C:\…\resources\app.asar.unpacked\src\mcp\server.mjs"
```

Tools: `get_patch`, `list_operators`, `list_signals`, `add_node`, `set_params`, `connect`, `disconnect`, `remove_node`, `bind`, `write_shader`, `set_output`, `new_patch`, `screenshot`, `list_assets`, `generate_image`. The server talks to the running app through a local port protected by a token (`%APPDATA%\Relighted\mcp.json`).

## Code

- `src/shared/` — pure logic: operators (GLSL), patch edits, signals, AI prompts, licence state
- `src/renderer/` — editor UI and the WebGL2 engine
- `src/main/` — windows, Reboxed link, local door for agents, Gemini, licence (Dodo)
- `src/mcp/server.mjs` — MCP server (stdio, no dependencies)
