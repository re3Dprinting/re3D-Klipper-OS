# re:3D OS — Gigabot 4 Digital Twin Preview

A Vue 3 + Vite + Three.js dashboard for remote browsers. New Raspberry Pi images host a read-only live viewer; the standalone development viewer uses mock telemetry by default.

## Hosted on re:3D OS

Select **Digital Twin** in the Mainsail sidebar, or open `/digital-twin/` on the same address and port (for example, `https://printer.local/digital-twin/`). Use **Back to Mainsail** in the Digital Twin header to return to the dashboard. The viewer follows the existing printer interface's authentication settings. **Automatic** selects the CAD for the printer's configured profile. The live position is an approximate CAD visualization, not a calibration or clearance check. The viewer can read telemetry and the active print's G-code; it cannot control the printer. Local G-code playback still runs in the browser.

On an existing re:3D OS printer, run the Configurator's **online update** on a branch with a published Digital Twin bundle, or run its **USB update** with a newer `re3d-os-update.tar`. After the normal updater reboot, open `/digital-twin/`. Online updates install the prebuilt bundle for the exact checked-out commit; if that build has not published yet, the updater stops before changing the running installation. The USB update carries the viewer and Python wheels and does not need internet access. Neither path needs Node.js on the printer.

For online updates, wait for **Publish Digital Twin Update** to succeed for the selected commit. It uploads a commit-specific asset to the shared **Digital Twin Update Bundles** prerelease instead of creating a release per commit. This workflow runs separately from **Build Image**, so online updates do not wait for the full image or USB build.

For local Linux image builds, install Node.js 24 and npm on the build host before running the usual CustomPiOS build. From `src`, run `sudo env "PATH=$PATH" bash ./build_dist` after setting up the base image and CustomPiOS paths. The script builds and stages the static viewer; the image installs the pinned Python requirements and enables `re3d-digital-twin.service`. The USB bundle builder packages the viewer and wheels from the completed image.

If the page loads but telemetry stays disconnected, check `systemctl status re3d-digital-twin.service` and `journalctl -u re3d-digital-twin.service -b` on the printer. The gateway only listens on `127.0.0.1:8765`; use the Mainsail URL, not that port, from a browser.

## Run

Small 3D status symbols sit directly on measured flat side faces of the five X/Y/Z motor housings: green home for enabled and homed, yellow power for enabled but unhomed, grey crossed power for disabled, and a question mark for unknown/offline or mixed driver state. They have no floating labels or backing cards. Symbols stay within the casing faces, rotate and move with the motors, respect normal depth occlusion, hide while rendering is paused, and do not intercept controls. `stepper_enable.steppers` supplies real enablement independently of `toolhead.homed_axes`. Both motors on each paired Y/Z axis display that axis's aggregate state (all reported drivers enabled/disabled); no physical left/right driver assignment is assumed. Accessible motor-state readings are under Motion details; the legend is documented here. These are reported control states, not measured motor torque, and the symbols send no commands.

Panels show readings, controls and actionable status without explanatory paragraphs or redundant subtitles. FGF previews retain a short approximate-preview/Z-range label; full CAD provenance and limitations remain in the asset metadata and this document. Errors and physical-motion warnings remain visible.

The header pairs the existing re:3D printer-theme wordmark with the Digital Twin title, yellow accent divider, and machine identity. Branding is bundled locally and stays available offline.

Requires Node.js 20.19+ and npm.

```bash
cd digital-twin
npm ci
npm run dev
```

Open the local Vite URL shown in your terminal on your development computer. The dashboard opens the original Gigabot 4 Regular CAD. Choose a bundled printer under **View settings → Printer model**. The demo dashboard labels its simulated data. Drag to orbit, scroll to zoom, or use the ISO, FRONT, and TOP presets.

## Simulate a G-code file

Choose **Open G-code** and select a plain-text print file. Playback uses the same selected CAD as the dashboard. The model stays selected when you open another print or return to telemetry. **Play** becomes available when the model provides a moving carriage, its nozzle tips (two for FFF, one for GBX FGF), and the build surface. If the scene reports a missing part, select a complete configured printer export.

Press **Play** to watch the active nozzle follow travel and extrusion moves. The bed lowers with Z and carries the deposited paths. Drag the time slider to inspect a move, change the playback speed, or choose the **PRINT** camera to frame the part. G-code and local CAD are read in the browser.

Playback uses the file's printer coordinates in millimeters. T0 and T1 select the left and right nozzles. The player understands linear moves, XY arcs, positioning and extrusion modes, retractions, and timed dwells. Heating waits, firmware macros, acceleration, and machine-specific tool-change sequences are outside the simulation. The clock estimates commanded motion time. The player never sends the imported file or its commands to the printer.

Local playback and live print previews support up to **5,000,000 parsed moves**, including expanded arc segments and timed dwells. Larger programs are rejected with a preview-limit error rather than truncated. Large previews take longer to load and consume more browser memory.

## Portable Windows simulator

The single-file Windows x64 executable runs offline, without Node.js, Python, a .NET installation, a browser server, or a printer connection. It uses Microsoft's **Edge WebView2 Runtime**, already present on most Windows 10/11 computers; if missing, the app displays an installation message. Double-click `re3D-Digital-Twin-Windows.exe`, choose a **Printer** in the header, then **Open G-code**. All six bundled previews are available: Gigabot 4 Regular, Gigabot 4 XLT, Terabot, Gigabot X, Gigabot X XLT, and Terabot X. Changing printers pauses playback and keeps the loaded file. **Close G-code** returns to the selected printer. FGF geometry and clearance limitations still apply.

To build the executable on Windows, install the .NET 8 SDK and Node.js:

```powershell
npm ci
npm run dist:portable
```

The executable is written to `release/`. `npm run desktop` builds and launches the same offline app without publishing. `npm run test:desktop` checks the published executable's model selection, local G-code worker/playback, and blocked remote requests. The Windows Forms host maps an application-only HTTPS hostname to bundled assets through WebView2, with no listening HTTP server or printer connection. Desktop builds use `desktop-dist/`, block external page requests, and ignore telemetry/CAD environment overrides; regular web builds and the running telemetry viewer are unchanged. Electron and its blocked media component are not used.

The executable extracts its bundled .NET libraries as needed and caches the embedded frontend/models and WebView2 browsing data under the Windows user profile, so first startup can take a moment. It does not install the application. This is an unsigned local build; Windows may show an unknown-publisher warning. Build downloads require internet access; running with WebView2 already installed does not.

Release `.exe` files are not ignored and use Git LFS because they exceed GitHub's 100 MiB regular-file limit. Other generated release files remain ignored. Install Git LFS before adding executables or cloning them; run `git lfs pull` if an existing checkout contains pointer files instead of executable binaries.

## Production build

```bash
npm run build
npm test
```

The `dist/` folder contains static web assets. Browser performs all WebGL rendering; serving files still costs Pi disk/network/CPU, but not Pi GPU rendering.

## Watch a real print

Run the viewer on a computer that can reach the printer's Moonraker WebSocket. From `digital-twin`, build the frontend once and install the Python gateway requirements. Use Python 3.11 or later. Substitute your printer hostname or IP for `PRINTER_HOST`.

```powershell
npm ci
npm run build
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r .\gateway\requirements.txt
.\.venv\Scripts\python.exe -m gateway.watch --moonraker ws://PRINTER_HOST:7125/websocket --port 8766
```

This opens a read-only viewer on the local computer at `http://127.0.0.1:4173/?gateway_port=8766`. Build without `VITE_TELEMETRY_WS_URL` to use the launcher's port. If the updated `gateway.telemetry` process is already running on that port, use `python -m gateway.watch --existing-gateway --port 8766` with the same environment. Closing the launcher stops the local viewer. A packaged standalone viewer can also be served with `--viewer path/to/DigitalTwin.html`.

The dashboard opens the running print automatically, including when you join midway. It downloads the active file from Moonraker and uses Klipper's file byte position, homing state, active extruder and recent nozzle coordinates to show progress on the original GB4 bed. The path is an estimate of commanded extrusion. Queued motion, firmware macros, and physical extrusion can differ from the file. A pause holds the deposited path. Reconnecting rechecks the current job. Loading a local G-code file switches to offline simulation; **Return to telemetry** resumes the live view.

Layer and remaining-time cards prefer printer-reported values. When missing, the loaded toolpath supplies one-based deposited layer numbers and a total layer count. Remaining time scales the slicer's normal-mode time estimate by the fraction of commanded motion still ahead, or uses nominal commanded-motion time if the file lacks that estimate. These fallbacks are labeled as estimates, hold during pauses, and exclude future pause time and unmodeled firmware/heating delays. While the file or progress cursor is unavailable, the cards keep unavailable values blank.

During live motion, the viewer buffers about 0.4 seconds of telemetry and draws intermediate nozzle and bed positions at the display refresh rate. The path follows the confirmed G-code through corners and holds at the newest confirmed position if motion is unavailable or cannot be matched, even when the dispatched file cursor advances. Before the first match, an unmatched measured pose leaves the path hidden; byte-only estimates made without a measured pose never prevent a later match farther back in the queue. The FPS counter shows the local rendering rate during animation. The viewer targets 60 FPS or higher and can reduce drawing-buffer resolution under sustained load.

Printed paths are **medium gray**, with the deposited portion of the **current layer in red**, in both live viewing and offline playback. All features and tools use the same two colors. Slicer layer-change comments define the layers when available; untagged files use deposition height rather than travel Z-hops. A new layer turns the previous one gray, and seeking backward restores the correct highlight. Travel and pauses hold the most recently deposited layer in red. Partial beads use the same highlight, with a two-color legend below the viewport.

Detailed segments use flat-sided beads at their commanded width and layer height instead of rounded grooves that create moire/shimmer at viewing distance. The actively growing extrusion tip remains rounded. Large-print gray history deliberately uses a coarser surface; the red current layer, source path coordinates, and playback timing stay exact.

The parsing worker packs moves into transferable numeric buffers (96 bytes per move, plus filament travel and rendering indexes) instead of cloning millions of JavaScript objects onto the UI thread. Coordinates, timing and bead dimensions retain 64-bit precision; tools, layers, original line numbers and byte offsets remain exact. The worker also prepares deposition counts, chunk/layer indexes and print bounds, so attaching a loaded print does not scan every move on the UI thread. The five-million-move limit is unchanged; source moves, live matching, and playback timing are never simplified.

For large prints (more than 32,768 deposited segments), only the **red current layer** has full-resolution segment instances. It stays exact at every zoom and in every camera preset, including the partially growing tip. On a layer change, the old detailed layer is released and joins the gray history. Seeking backward reconstructs the earlier red layer exactly.

Gray history uses matte, shaded ribbons that preserve walls and hollow interiors. Wall, shell, and unclassified centerlines stay within `min(0.2 mm, width / 3)` of the source path to reduce false ledges between layers; infill and support keep the faster `min(1 mm, width * 2)` limit. Width differences up to `min(0.1 mm, width / 10)` are approximated within a run. Travel gaps, layer boundaries, features, and tools remain separate. Non-planar or degenerate batches use exact gray beads instead.

Gray meshes are prepared on demand in batches of at most 16,384 source segments. Preparation yields within each batch so it can resume on a later frame instead of blocking until the whole batch is ready. Planar gray history uses compact normals and allocates no full-resolution instance matrices or per-vertex color buffers. Cached meshes are reused when seeking. A draw-range cutoff excludes the current red layer and all future layers, even within a mixed-layer batch. Only the current red layer and the batch crossing the gray cutoff can allocate ahead of the visible cursor; neither reveals unprinted material.

The **PRINT** camera supersamples the scene at 2x resolution per axis, adapting down to 1.5x under sustained load to reduce thin-layer shimmer without losing red-layer inspection quality. Other camera presets keep the normal adaptive-resolution budget. Small prints retain the inexpensive original two-draw detailed rendering path.

All CAD presets adapt the near clipping plane to the actual camera distance, including **PRINT** and **TOOLHEAD**. Keeping the near plane at 1 mm while inspecting a print from a meter away wastes depth precision and causes nearby thin surfaces to flicker against each other; it now drops to 1 mm only when actually zoomed close.

For a gateway that requires a Moonraker API key, set `RE3D_MOONRAKER_API_KEY` in the local gateway environment. Each client fetches only the active print. The viewer and gateway listen on loopback.

### Watch the toolhead

The front crossbar, nameplate, two adjacent front corner plates (including their logo detail), and bar-mounted covers automatically fade together when they obstruct the camera's focus. Fading starts 800 mm from this front assembly and reaches just 0.5% opacity by 600 mm, with a quick, smooth transition. They return to solid when you orbit clear or zoom out. The remaining frame stays opaque. With reduced motion enabled, visibility changes immediately instead of animating.

When looking down over the build area up close, the toolhead and moving X-axis bridge (including its belt and cable chain) fade together to reveal the print underneath. Fading starts within 800 mm of the assembly and reaches 0.5% visibility by 600 mm at steep overhead angles. Distant views stay solid. A smooth whole-assembly image blend preserves depth-tested occlusion without dotted patterns or separately fading overlapping parts. They return to solid at lower viewing angles or when focusing on the toolhead itself. Fan blur and gear rotation continue while faded; the bed, print, and stationary frame are unaffected. Reduced motion applies the change immediately.

Select **TOOLHEAD** to follow the carriage and see the four original fan rotors and the two filament drive gears. The two front fans share the hotend cooling output. When that output is unavailable, the viewer turns both on at full duty while either nozzle has a positive heating target or either nozzle is above 50 °C. With both targets zero and both nozzles at or below 50 °C they turn off. The two outrigger fans follow the independent part-cooling output.

Resizing the viewport preserves your camera angle, zoom, and focus in every view, including while following the toolhead. ISO, FRONT, TOP, PRINT and TOOLHEAD share the same 5 mm minimum orbit distance. Overview clipping adjusts as you zoom closer, preserving depth precision when zoomed out without cutting off close inspections. Select a camera preset again to reset its framing.

At high speed the original CAD blades blend into a translucent rotational average of their silhouette, avoiding flicker and false backwards motion. The hubs, guards, and screw bosses retain their original geometry. Shaft phase uses measured RPM, or estimated RPM from output and `--fan-rated-rpm HOTEND PART` when a rating is supplied. Without either, output percentage drives an illustrative fast rotation/blur only; telemetry still explicitly says RPM unavailable. A measured stall stops the animation even with nonzero output. There are no overlaid fan arrows. Callout icons remain at readable speeds and preserve their angle when output changes.

Offline playback retains the fan ratings captured when opening the file, follows its integrated fan duty for repeatable seeks, and adjusts blade blur for the current duty and playback speed. Pausing reveals the stationary CAD blades. **View settings → Animate fans** overrides the system motion preference for both 3D fans and callout icons. The animation does not control any physical fan.

For the Xinyujie XYJ24B3010H marked DC 24 V, 0.08 A, use `--fan-rated-rpm 13000 13000` when that model is installed on both channels. The model number is visible in the [re:3D installation photo](https://re3d.zendesk.com/hc/article_attachments/360078585632) and the rated speed appears in [Xinyujie's model table](https://szdcfan.en.made-in-china.com/product/ivTQBAUOCIWj/China-Double-Ball-Bearing-3-Years-Warranty-PBT-Material-30X30X10mm-DC-Mini-Cooling-Fan.html).

During a live print, the selected drive feeds or retracts at Klipper's signed filament speed. The other drive holds its angle. The viewer derives gear RPM using the active extruder's filament travel per output revolution. For an extruder with a configured Klipper `gear_ratio`, the reported `rotation_distance` already specifies travel per output revolution. For a gearbox whose reduction is folded into `rotation_distance`, pass `--drive-gear-ratio LEFT RIGHT` to the gateway or launcher, substituting each physical motor-to-hob reduction. Without calibrated output travel the viewer uses an estimate from the original GB4 hob and stock 2.85 mm filament geometry.

Each actual extruder drive gear has a slim, round-ended black radial stripe on its front face to make rotation easier to see. The stripe sits close to the metal, clear of the hub and outer rim, and stays attached during feed, retraction, and stops, in both live and file playback. There are no additional drive icons, labels, or backplates.

Offline playback follows the file's signed E moves for each tool. The part fans follow primary-fan `M106` and `M107` commands and the time slider. Offline front-fan playback uses the two nozzle targets and explicit temperature waits. After a hot nozzle is switched off, a file without temperature readings cannot show when it physically crosses 50 °C. The preview holds the front fans on until a cooling wait gives that evidence. Live mode uses printer telemetry.

## Telemetry gateway demo

From the app directory, set up Python 3.11+ and start the gateway with a local Moonraker simulator. No printer is needed:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r .\gateway\requirements.txt
.\.venv\Scripts\python.exe -m gateway.telemetry --demo
```

In another terminal, with the npm dependencies already installed:

```powershell
$env:VITE_TELEMETRY_WS_URL = 'ws://127.0.0.1:8765/telemetry'
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Open `http://127.0.0.1:5173`. **SIMULATED MOONRAKER** confirms the dashboard is reading the gateway, not the browser-only mock. Unset the variable and restart Vite to return to the browser mock (`Remove-Item Env:VITE_TELEMETRY_WS_URL`). On Linux, use `.venv/bin/python` and `export VITE_TELEMETRY_WS_URL=ws://127.0.0.1:8765/telemetry`.

The gateway shares one read-only Moonraker subscription and closes it after the last viewer leaves. Fresh updates wake each viewer immediately, with sends capped at 5 per second and bursts coalesced to the latest state. This avoids extra polling-timer gaps when the printer reports motion at a different rate (such as 4 Hz). Temperatures are sampled at most once per second; idle heartbeats and disconnect reporting remain active. The browser retains its 400 ms motion buffer for interpolation without predicting ahead. Dashboard values clear on disconnect. The prototype reports estimated motion (or commanded position if the estimate is unavailable), homing, left/right nozzles, bed temperature, job status/progress, and reported layers. It does not derive ETA, store history, or sample host metrics.

Run the simulator-backed gateway tests with `.\.venv\Scripts\python.exe -m unittest gateway.test_telemetry`.

### Bench use (not yet verified on a printer)

Use `--moonraker ws://127.0.0.1:7125/websocket` instead of `--demo` when running alongside Moonraker. Optionally supply `--machine-id` and `--volume X Y Z` for the target printer. If Moonraker requires an API key, supply it via the gateway process environment variable `RE3D_MOONRAKER_API_KEY`, never the browser.

**Development only:** The gateway binds to loopback and accepts the default loopback Vite origins (ports 5173 and 4173). The WebSocket does not authenticate local clients; do not expose it directly to the LAN. Before production, add authenticated TLS access and validate the plausible position range, machine coordinate origin, and resource overhead on hardware. Vite environment variables are bundled into frontend code; never place secrets in them.

## Scope/limitations
- The illustrative telemetry model, available when the CAD URL is explicitly empty, is based on the [Configurator's Gigabot 4 photo](../src/modules/fullpageos/filesystem/opt/mconfig/www/img/gigabot-4.png), not measured CAD. The mock travel is illustrative, not a Klipper configuration.
- In the illustrative telemetry model, the [dual extruder](https://re3d.org/wp-content/uploads/2023/01/re3D-Gigabot-3D-Printer-Metal-Body-Extruder.jpg) and [moving gantry cable carrier](https://re3d.org/wp-content/uploads/2023/01/re3D-Gigabot-3D-Printer-Cable-Carrier.jpg) follow re:3D's launch photos. The model shows exposed hotends with E3D-style finned heatsinks, omits the fans and optional center probe, and uses the left nozzle as the mock position reference.
- The prototype assumes X moves the carriage, +Y moves the bridge away from the front, and +Z lowers the bed beneath the nozzle. Mechanical travel, direction, and origin still need to be verified on a real machine.
- The optional motion trail shows recent sampled positions relative to the moving bed. It is not a G-code preview, an extrusion record, or precision machine feedback.
- The navigation sidebar's other pages are illustrative and not implemented.
- No production deployment, OS integration, or touchscreen changes are included.

## GBX FGF previews

**View settings → Printer model** includes separate **Gigabot X (FGF)**, **Gigabot X XLT (FGF)**, and **Terabot X (FGF)** previews. Direct URLs use `?model=gbx`, `?model=gbx-xlt`, and `?model=terabot-x`. Automatic selection and the three original FFF assets are unchanged.

Each FGF asset preserves its FFF lower frame, bed, Z mechanics, and motor indicators. Regular uses native reference cable chains; XLT uses native X/Z chain geometry with an adapted Regular GBX Y chain. Terabot X adapts Regular GBX X/Y chains and supports as an approximate TBX preview, retaining its existing Z chain. The FFF toolhead is replaced by the complete, unscaled 54-part `[11747] Extruder [Assembled] [GBX-GBX-XLT-TBX]`. Original FFF trolley plates, shelves, brackets and unsupported trolley hardware are removed. No hopper or toolhead mounting adapter is invented.

**Regular uses the native GBX X/Y reference.** From `GBX Reg. Assembly.STEP`, it uses the `[11396]` bridge, two `[11495]` endcaps, `[11691]` X linear guide, native X motor/mount/idler/pulley/belt, and cable-carrier supports. Both X `[11367_11368]` bearing blocks and the belt bracket/tensioners move with the carriage. The newer toolhead's shared `[11382]` backplate is aligned to the reference backplate's exact position and orientation, without scaling or substituting the older reference extruder. Matching build-surface bounds verify that the two source assemblies share the same datum.

Regular's fixed Y assembly now uses both `[11398]` 40 × 40 runway rails, both `[11693]` linear guides, native Y motors/mounts/idlers/pulleys, and the two native Y belts. Four Y bearing blocks, both `[11388]` slide mounts, four `[11339]` printed brackets, and the Y belt tensioners/mounts follow the gantry, not the X carriage. FFF wheel/endtruck supports are removed. X/Y motor symbols use measured native casing-face positions; Z symbols retain the original mapping. Native side panels/electronics are not added.

Regular's articulated chains now come from the same GBX reference: 41 native X links, 50 native Y links, and 34 Z links. Native X/Y end brackets follow their respective fixed and moving anchors; the Y start support is fixed to the frame. The toolhead also carries the reference `[11337]` printed motor-spacer/chain arm, `[11384]` thrust plate, four `[11544]` support bolts, and two `[11005]` chain-bracket screws. These eight supplementary parts retain their native placement, move with the extruder, and do not replace any of the newer donor's 54 parts or change its nozzle datum. The exporter checks arm/plate/body/motor-plate/end-bracket surface distances within 0.05 mm; this is a geometric seating check, not a hole-pattern or collision certification. Imported rolling-run metadata replaces the FFF-specific entry-bend assumptions without changing other models. The source link geometry, scale, and neutral routing are retained.

The original lower frame, bed, and Z hardware remain. Leadscrew nutcups are explicitly grouped under the bed so they still follow Z despite the regenerated frame topology. The complete front bar/nameplate/corner assembly is explicitly grouped for the existing near-camera fade; branding and black printed/hardware finishes remain. **The chain interface to the newer toolhead, collision clearance, guide-end travel calibration and physical XY registration remain unverified**; this is a digital preview, not production mechanical certification.

**XLT uses `[12161] Assembled GBX [XLT].STEP` as its native reference.** Both `[11016]` runway rails, 951 mm `[11693]` Y guides, four Y bearing blocks, bridge supports, native X bridge/guide/two bearing blocks, drives, and motor-symbol positions come from that assembly. The source and FFF base share matching `[10456]` bed bounds after the canonical `(y, x, -z)` rotation. The newer toolhead aligns to the native backplate datum without inheriting the old FFF shelf offset; it includes the same native chain arm/thrust plate/support bolts. The existing bed, lower frame, front/nameplate assembly, and bed-following nutcups are retained. The X chain has 41 native links. The Z chain retains its preview extension to 50 original-geometry links (source: 34). **The STEP has no Y chain or lower Y-chain start bracket:** its Y preview instead borrows the Regular GBX chain's 50 unscaled links, both end brackets, and `[11345]` start support. Matching native backplate bounds register the entire set by translation only. The fixed bracket/start support stay on the frame; the moving bracket follows the gantry. This replaces the old 55-link FFF chain. **The adapted routing and borrowed start mount are approximate and unverified**, not a recovered native XLT assembly or collision certification.

**Terabot mounting remains approximate.** Its newer GBX head and approved X geometry are unchanged, but the entire X assembly is raised rigidly **30.0015 mm** to seat the stock GBX Y hardware on the existing frame. The carriage-local nozzle datum is unchanged; its world height and automatically derived Z preview clearance increase by that amount. Mounting holes, fasteners, physical XY registration and clearances remain unverified. Z preview clearances derive from the imported tip and existing manual bed-offset range; these are **not production build-volume specifications** or collision certification.

**Terabot X is an approximate TBX preview, not a native TBX assembly.** Without a complete TBX STEP reference, it retains the Terabot frame, bed and 38-link Z chain, but replaces the old X/Y rails, guides, motors, belts and bearing hardware with the native GBX assembly. The `[11396]` X bridge keeps its 39.2 x 60 mm profile across the Terabot's 1209.134 mm span. The guide and belt are also length-adapted by extending their actual middle cross-sections, preserving source end features rather than scaling the parts. Added center sections do not reproduce a verified mounting-hole pattern. The approved bridge's earlier local interface reliefs are preserved. Both native GBX X blocks stay within the adapted guide over the 900 mm preview travel.

The X chain uses **61 unscaled GBX links** (Regular source: 41), adding ten links to each straight run while preserving both neutral attachment positions. It now shares the Regular/XLT lateral datum and direct arm-to-end-bracket connection, including the native thrust plate, four support bolts and two bracket screws. **Four stock `[11350]` supports**, each used once and distributed along the longer bridge, replace all custom shelves, stacked supports and the outboard connector. The X motor, end caps, idler and other end hardware follow the adapted bridge ends.

**Y now uses the same native GBX mechanics as Regular/XLT:** two `[11398]` 40 x 40 mm runways extended to 1144.397 mm, two `[11693]` guides, four `[11367_11368]` bearing blocks, the two slide plates, four printed slide brackets, native tensioner mounts, dual NEMA 17 drives and length-adapted native belts. Four unscaled `[11347]` chain supports are distributed along the chain-side runway. The old Terabot Y runways, guides, slide blocks/brackets, NEMA 23 drives, idlers and reconstructed Y belts are removed rather than overlaid. The original frame, front assembly, seated Z screws, Z drives and bed remain in place.

The Y route borrows the Regular GBX chain geometry, both end brackets and the uncut `[11345]` start support. The route now uses the native runway/support datum; its fixed end/start support attach to the Terabot corner upright, while its moving bracket follows the stock GBX tensioner mount. The start platform is raised by the source fixed-bracket/platform gap (about 6.046 mm) to seat the fixed bracket, which sits farther inboard on the same stock platform. The moving bracket retains the reference's 0.254 mm tensioner clearance. These adapted registrations do not certify bolt-hole alignment. The preview retains **64 unscaled links** (source: 50): the first 14 fixed-run links are removed to move that anchor 280 mm, then 14 links are added to each straight run. This retains the source return-bend geometry and reaches the full -900–0 mm gantry preview range.

The exporter requires each length-adapted X/Y rail, guide and belt to be one valid connected solid. It checks stock chain-support/runway, arm/thrust-plate/end-bracket and fixed Y mount/post seating within 0.05 mm, and preserves the native moving Y bracket clearance. Tests compare the X connection against Regular GBX, verify the X/Y profile spans and guide surfaces, check all six bearing blocks remain within their guides, and sweep both chains through 900 mm for anchors, unchanged link dimensions, pitch and continuous hinge motion. These checks are not whole-machine collision certification. All adapted placements remain approximate; mounting holes, fastener registration, cable bend requirements and full-machine clearance remain unverified.

GBX previews register one explicit T0 nozzle. Files using another tool or moves outside the reduced Z clearance are rejected with a visible message; out-of-range live poses hold instead of passing the bed through the nozzle or beyond its preview travel. Physical jog controls are unavailable for these previews. Selecting an FGF model does not reconfigure the printer, change its reported identity or travel limits, or send commands.

Both native `[10067]` Y-axis drive belts on the GBX XLT use the black drive-belt finish, separate from the aluminum runways.

All three GBX toolheads use the same dark finish as the motor casings for the three `[12637]` heater sleeves/cuffs, and darker steel for the `[12288]` screw, contrasting with the neutral aluminum body. These are illustrative part-identification finishes, not temperature indicators or claims about physical material. Geometry remains opaque, so internal screw sections stay hidden by the barrel.

Each FGF heat band has a depth-occluded temperature label on its front surface, following the toolhead like the motor badges. The bottom band reads `extruder`, the middle `extruder1`, and the top `extruder2`; channel names and current temperatures are also listed in Motion details. Anchors are derived from the three separate heater-cuff geometry regions. Missing channels, disconnected telemetry and offline G-code simulation display a dash instead of invented temperatures. The gateway now subscribes to `extruder2` and publishes all three named heater channels alongside the existing `nozzle`/`nozzle_right` aliases; restart an older gateway to receive the new channel. Existing aliases still supply the first two bands when using an older gateway.

The GBX fan, screw, and geared motor remain static: FFF fan/gear triangle mappings and FFF hotend hover cards are not reused. The telemetry sidebar continues to show the connected machine's reported channels. Selecting an FGF preview does not create heater channels or change the connected printer's configuration.

Rebuild all three assets offline using the existing CAD environment and the original source assemblies. Output must be an existing directory without these three target filenames; FFF inputs are never overwritten:

```powershell
.\.venv\Scripts\python.exe .\tools\export_fgf.py `
  --gbx-source "$env:USERPROFILE\Downloads\[11747] Extruder [Assembled] [GBX-GBX-XLT-TBX].STEP" `
  --regular-source "$env:USERPROFILE\Downloads\GB3 Reg. Assembly.STEP" `
  --xlt-source "$env:USERPROFILE\Downloads\GB3 XLT Assembly.STEP" `
  --terabot-source "$env:USERPROFILE\Downloads\Terabot Full Assembly Rev3.step" `
  --regular-reference "$env:USERPROFILE\Downloads\GBX Reg. Assembly.STEP" `
  --xlt-reference "$env:USERPROFILE\Downloads\[12161] Assembled GBX [XLT].STEP" `
  --gb4-nameplate "$env:USERPROFILE\Downloads\[12540] Name Plate Gigabot 4 [Machined].step" `
  --bases .\public\cad --output C:\path\to\existing\export-directory
```

Outputs are `gigabot-x.glb`, `gigabot-x-xlt.glb`, and `terabot-x.glb`; copy validated outputs into `public/cad/`.

## Shared CAD base for regular GB4 and GBX2

The optional exporter extracts three independent GLB nodes (`Frame`, `Gantry`, and `Bed`) from the SolidWorks AP214 **GB3 Reg. Assembly**. This headless GB3 assembly is the shared mechanical starting point for the regular GB4 and GBX2 digital twins, not a finished model of either printer. Keep the shared geometry as the baseline and use model-specific references for the GB4 filament head and the GBX2 pellet head and hopper.

The export keeps the original assembly positions, converts millimeters to glTF meters, and leaves out the hood, side panels by the leadscrews, magnet brackets, the two front hinge bars, and electronics enclosure. It assigns approximate product finishes: satin aluminum, dark hardware, rubber wheels, and a dark build surface. The black Gigabot nameplate exposes aluminum in the milled lettering, while the aluminum re:3D logo plate has black etched recesses.

Parts tagged `[Printed]`, the Y motor mounts, the front LED cover, and the X- and Y-axis cable chain holders use a black polycarbonate finish. The PRINTinZ build surface is matte black. The restored X-axis motor, carriage hardware, and black X cable chain and belt are grouped with the gantry; the Y and Z chains and belts are grouped with the frame. The chains and belts are shown in their static CAD positions. The default export includes the carriage but not the print head.

The X/Y cable chain connector and its cover use the same black polycarbonate finish as the printed holders. The limit switches have black housings and metal actuators and terminals.

Run the export offline from `digital-twin` with a separate CAD environment. Keep source STEP files and experimental GLB exports outside the repository; the dashboard's configured model is tracked at `public/cad/gigabot-4-regular.glb`:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install cadquery-ocp-novtk==8.0.1.1.0
.\.venv\Scripts\python.exe .\tools\export_gb3_base.py "$HOME\Downloads\GB3 Reg. Assembly.STEP" "$HOME\Downloads\gb3-regular-mechanical-base.glb"
```

Pass `--gb4-nameplate "$HOME\Downloads\[12540] Name Plate Gigabot 4 [Machined].step"` to replace the GB3+ plate with the actual machined GB4 part. The exporter aligns the four mounting holes and keeps the black plate finish with exposed aluminum lettering. Without this option, the shared base retains its original GB3+ plate.

The dashboard loads the tracked GB4 Regular CAD from `public/cad/gigabot-4-regular.glb` for telemetry and G-code playback. To regenerate the model, export with `--gb4-nameplate` and `--include-fff-toolhead` to a new filename and validate the export before replacing the tracked file. Set `VITE_GB4_CAD_URL` in `.env.local` and restart Vite to use a different same-origin model.

### GB4 XLT preview

The default **View settings → Printer model → Automatic** selects the connected printer's variant. Start `gateway.telemetry` or `gateway.watch` with `--machine-variant xlt` to advertise **Gigabot 4 XLT** and automatically use `public/cad/gigabot-4-xlt.glb`. The default variant is `regular`; older gateways without variant metadata retain the configured regular model. With `--existing-gateway`, set the variant on the running gateway instead. **GB4 XLT** and **GB4 Regular** remain manual preview overrides. Switching models does not change the telemetry endpoint or printer settings. The viewer still uses the connected printer's reported build volume.

The XLT frame, 24 × 30 inch build surface, belts, and X/Y chains come from the local **GB3 XLT Assembly.STEP**, normalized from its Autodesk coordinate system into the regular viewer's axes. It uses the same open-frame cleanup and finishes, with a separately grouped fading front crossbar/nameplate/corner assembly. The bundled model replaces the original GB3+ nameplate with the machined `[12540]` **Gigabot 4** plate, aligned to the four original mounting holes, with black faces and exposed aluminum lettering. The existing animated GB4 preview toolhead is aligned using the matching `[10347]` carriage shelf; it is a shared preview head, not a claim that the older XLT toolhead CAD is identical.

The XLT drive belts, including both `[10067]` Y belts, use a darker matte black finish. The exporter recognizes the XLT-specific Y-belt part number rather than batching it with aluminum; other machines retain their existing belt finishes.

The source X/Y chains have 50/55 links. The source Z chain has only 34 links and cannot reach the near-top bed pose. The approved preview extends and reroutes it with **50 copies of the original link geometry**; this is a visualization adjustment, not a verified production chain specification. The four fans, two drive gears, overhead fade, print playback, and carriage/gantry/bed motion remain active. Five motor status badges use measured XLT casing-face positions: green homed, yellow enabled/unhomed, gray disabled, and unknown when telemetry is unavailable or driver states are mixed. The X badge follows the gantry; the paired Y/Z badges follow their respective axis readings. Physical XY jog calibration from the regular model is not reused on the XLT.

Regenerate locally with the existing CAD environment (source STEP stays outside the repository):

```powershell
.\.venv\Scripts\python.exe .\tools\export_gb4_xlt.py "$HOME\Downloads\GB3 XLT Assembly.STEP" "$HOME\Downloads\gigabot-4-xlt.glb" --gb4-nameplate "$HOME\Downloads\[12540] Name Plate Gigabot 4 [Machined].step"
```

The exporter requires a new output filename, reports empty source components, validates the shared shelf dimensions and native chain counts, and uses the shipped regular GLB as its toolhead donor. The `[10927]` front corner plate keeps its aluminum surround with black-filled recessed XLT lettering and details, matching the opposite re:3D corner plate. Validate the result before replacing the bundled XLT asset.

The configured GB4 defaults to **Follow telemetry**. The simulator scales homed XYZ across the preview travel. For a physical GB4, set `VITE_GB4_APPROXIMATE_LIVE=true` and restart Vite to opt in. X/Y are scaled from Klipper's reported limits. Z sets the displayed nozzle-to-bed gap in millimeters, with negative Z shown at contact rather than through the bed. The CAD's bottommost carriage geometry must be the nozzle tips for this to work. This is approximate, not machine-calibrated. If homing, current telemetry, valid travel limits, or the CAD reference gap are unavailable, or a position is out of range, the model holds its last pose. Turning off **Follow telemetry** holds the model; manual pose controls are currently hidden. Nothing sends printer commands.

The CAD preview interpolates between telemetry updates without predicting ahead. The telemetry panel still shows the raw readings. Manual sliders and reduced-motion mode apply poses immediately.

For both shipped Regular and XLT models, the two `[10708]` leadscrew nutcup assemblies (machined cups and ACME nuts) are detached from the source CAD's fixed frame batch and attached to the bed without changing their imported pose. They translate with the bed during live viewing, manual previews, and playback; the leadscrews and remaining frame stay fixed. Extraction is guarded against the verified mesh layout so unrelated custom CAD is not modified.

**XY targeting and manual movement are currently hidden and disabled for users**, including the target button, drag/keyboard movement, manual pose sliders and the application's physical jog callback. The implementation is retained behind the code-only `xyControlsEnabled = false` gate in `src/App.vue`; there is no settings, URL or environment toggle. The scene also defaults its corresponding prop to disabled. Live telemetry, camera orbit/zoom, G-code playback and Motion details remain available below the 3D viewport. An already-pending jog retains its emergency-stop control.

If the code gate is deliberately re-enabled for development, **Preview XY target** opens the top view and places a teal target on the toolhead with a read-only gateway. Drag and release, or use the arrow keys and press Enter with the canvas focused, to move the CAD head and gantry to the target. Z stays unchanged. When approximate live tracking is available, the estimated printer X/Y target appears as soon as the teal target is visible and updates as it moves. Otherwise, only CAD offsets are available. The telemetry panel continues to show live readings. **Clear XY target** resumes live model tracking or restores the previous manual pose. Read-only preview sends no printer commands.

### Terabot preview

Open `http://127.0.0.1:5173/?model=terabot` for a direct Terabot dashboard in another tab. The `model` parameter also accepts `configured`, `xlt`, and `auto`; changing the model selector updates this URL so it survives reloads and can be copied to another tab. Other URL parameters are preserved.

Select **View settings → Printer model → Terabot** to load `public/cad/terabot.glb` alongside the Regular and XLT models. It preserves the native **Terabot Full Assembly Rev3** dual-extruder toolhead, 36 × 36 inch surface, frame, linear guides, and independent carriage/gantry/bed motion. Preview selection does not change the connected printer's identity, build volume, or settings. **Automatic** also recognizes a gateway started with `--machine-variant terabot`; supply that printer's actual travel with `--volume X Y Z`. Terabot is not eligible for the Regular model's physical XY jog calibration.

Both Terabot and Terabot X include a satin-aluminum `BedPlate` beneath the black print surface. Its 914.4 × 914.4 mm footprint matches the surface, and its approximately 14.2875 mm thickness fills the existing gap down to the bed supports. It moves rigidly with `Bed`; the print surface, nozzle datum, and other mechanics are unchanged. This is an approximate visual support plate, not recovered production geometry or a verified thickness, mounting-hole pattern, or thermal design.

The native X chain has 56 links, but its return run becomes too short near 850–900 mm of X travel and the last joints fold sharply. The approved preview adds two copies of an original link to each straight run (60 links total), advancing the intact return bend by two 20 mm pitches without moving either mounting point. A 1 mm full-travel sweep checks joint bends below 36 degrees, fixed pitch, endpoint placement, and continuous motion. The Z assembly's title says 44, but only 34 links are present, and its original run cannot reach nozzle contact with fixed end tangents. The approved Z preview adds four copies of the original link geometry and reroutes the middle run (38 links total), retaining the two end mounts. Both chains articulate through the 900 mm manual preview range; these extensions are not verified production specifications. No Y chain or drive belts are present in this STEP, and `Terabot Bed Frame Lower Subassy` is empty. Its belts, two crossrails, and sideplates are reconstructed as described below; other missing lower-frame hardware is not invented. The toolhead fans/drive gears and motor badges do not reuse the GB4-specific animation/anchor mappings.

The Terabot FFF preview has only X and Z cable chains; it omits the Y chain and its brackets/start support. Terabot X retains its separate GBX Y-chain assembly.

Four original `[10138]` **30 × 30 × 10 mm fans** from the XLT STEP fill the two native Terabot fan mounts: one side-facing hotend fan and one angled part-cooling fan per side. The donor housings, guards, hubs, and blades are copied without scaling or replacing the Terabot mounts. Their back faces seat against the native mounting planes; mounting holes must align within 0.1 mm (the angled mounts have a two-hole pattern). Each fan is independently named under `Carriage`, follows X/Y toolhead motion, and remains independent of bed Z motion. The isolated donor's guarded face ranges separate each impeller from its fixed housing, guard, shaft, and screw bosses. Hotend and part-cooling rotors use the existing live fan channels and deterministic playback duty, including high-speed blade exposure and stopped/offline behavior. Exact shaft normals come from the mounted hub caps; the GB4 fused-mesh offsets and callout positions are not reused.

The black drive-belt preview adds one X loop under `GantryBelts` and two Y plus two Z loops under `FrameBelts`, using the same finish as Regular/XLT. Straight runs are tangent to curved pulley wraps, with hollow interiors rather than solid strips across the pulleys. Y loops use the native motor/end-idler tracks; Z loops use the corrected lower screw-pulley positions and fixed motor pulleys. The X loop follows the motor shaft and end idler, borrowing the native Y pulley radius because the X pulley itself is absent. Belt sections are estimated (6 × 1.4 mm for X/Y, 5.5 × 1 mm for Z), and intermediate Y return-idler routing is simplified. These are visual approximations, not verified belt specifications. X follows the gantry without translating with the carriage; Y/Z loops stay on the frame. Belt circulation and pulley rotation are not animated.

Cable-chain links rotate around their shared planar hinge axis. This avoids 180-degree link flips when a moving bend reverses a tangent and small out-of-plane offsets in the imported centers make a shortest-path 3D rotation ambiguous. The full X sweep also checks rendered link-orientation continuity.

The photo-informed `BedCrossrails` preview adds the two left-to-right rails beneath the three existing bed supports. Their **40 × 60 mm T-slot section** is extruded from the actual `[11587]` bed-rail end profile, retaining its slots and bores rather than using solid boxes or stretching machined holes. The two `[11567]` bracket rows locate them, with their top surfaces level with the bottoms of the existing supports. Their approximately **1115 mm length** is reconstructed from the opening between the inner Z-guide faces, less the two sideplate thicknesses, not a verified manufacturing cut length. Both rails are parented to `Bed`, so they follow Z motion rigidly in live viewing, manual previews, and playback.

The matching `BedSideplates` preview adds two satin-aluminum plates between the rail ends and the inner Z-guide faces. Their clipped lower corners follow the reference photo; the **3.175 mm thickness** follows the Regular/XLT bed-plate convention. The outline, 160 mm height, and four 5.5 mm mounting holes per plate are preview approximations, not recovered Terabot production geometry. Hole rows align with the reconstructed crossrails. The plates also belong to `Bed` and move with it; no missing guide blocks, nutcups, or other mounting hardware are fabricated.

The source places both leadscrew/lower-bearing subassemblies about 115 mm above their mounting rails. The exporter seats each `[10057]` lower bearing block on its matching lower `[11577]` rail, translating the complete screw, lower bearing, and pulley assembly together. Their horizontal axes and the fixed upper bearing blocks remain unchanged; the upper screw journals now meet those bearings. This is a preview assembly-placement correction, not a change to the original STEP or printer.

All four Terabot leveling casters use the black rubber-wheel finish.

All five Terabot motion motors (X, two Y, two Z) use the dark hardware finish and have casing-mounted homed/disabled indicators. The native `NEMA 23 Stepper 23HS30-2804S` Y motors are recognized alongside the named stepper-motor parts. Badge positions are measured on the Terabot casing faces with 1 mm clearance, not borrowed from Regular/XLT. X follows the gantry; the Y/Z badges remain on the frame. Paired motors share their axis telemetry; absent or mixed driver readings remain unknown. Extruder motors are not given homing badges.

The `[11677]` Terabot nameplate has a matte black plate finish with exposed aluminum in the recessed lettering.

The front crossrail, two front corner plates, and nameplate are exported together as `Frame → FrontObstruction`. Like Regular/XLT, this assembly fades when it obstructs a close-up: fading begins within 800 mm and reaches near-transparency within 600 mm. It becomes solid again when farther away or no longer blocking the orbit target. Side plates, uprights, belts, and the rest of the frame stay opaque.

Regenerate to a new filename and validate before replacing the bundled asset:

```powershell
.\.venv\Scripts\python.exe .\tools\export_terabot.py "$HOME\Downloads\Terabot Full Assembly Rev3.step" "$HOME\Downloads\terabot.glb" --fan-source "$HOME\Downloads\GB3 XLT Assembly.STEP"
```

### Opt-in physical XY jog

The default gateway remains read-only. The dashboard's XY controls are currently disabled by the code gate described above; gateway calibration alone does not expose them. The following retained workflow is for attended development testing on a physical GB4 after deliberately re-enabling that gate:

1. Verify a small, unobstructed XY rectangle at a known clearance height. Record two opposite corners and an independent interior reference as `[CAD X offset, CAD Y offset, printer X, printer Y]` in millimeters. The interior mapping must agree within 1 mm. Measure using the same physical nozzle and CAD reference at all three points.
2. With the printer idle, install [the guarded Klipper macro](gateway/re3d_twin_jog.cfg) through your normal config procedure and set its `variable_min_z` to the verified clearance height in machine coordinates. Do not leave it at the disabled default. The command is `RE_TWIN_JOG`; replace the older `RE3D_TWIN_JOG` macro rather than keeping that name, which Klipper parses as `RE3`.
3. Create a local JSON file with keys `points` (the three recorded rows), `min_z` (the same verified height), and `speed_mm_s` (start at `3`; allowed range is 3–100). Restart the physical gateway with `--xy-jog-calibration <path-to-json>` in addition to its existing options. Do not pass this flag to the simulator.
4. Using the printer’s normal controls, home XYZ and establish the verified clearance within the rectangle. Stay at the machine with the physical stop accessible. Click **Enable drag-to-move**, verify clearance along the path, and drag the teal target while reviewing its printer X/Y destination. **Releasing the mouse requests physical movement immediately**, without a separate confirmation button. Arrow keys followed by Enter also request movement. A click without dragging or a cancelled drag sends nothing. Drag-to-move stays armed after successful moves, and the target follows reported telemetry for the next drag. New drags are blocked while a move is pending. **Disable drag-to-move** disarms it without stopping an already requested move; use emergency stop if needed. Errors, position mismatches, loss of control readiness, pausing visualization, and emergency-stop requests disarm it.

The gateway and macro check the printer state and configured limits. Both endpoints must be inside the mapped rectangle and Klipper's configured XY travel. There is no additional per-move distance cap. The macro preserves Z and restores G-code parser state. It refuses to jog with an active bed mesh or other supported height-compensation transforms configured; the dashboard never clears or changes those settings. After the move, the preview follows telemetry and lists the requested XY and Klipper-reported XYZ; this is not an independent hardware position measurement. **Emergency stop printer** sends Moonraker’s software stop; it depends on connectivity and is not a substitute for the physical stop. Keep the gateway on loopback.

For attended **two-point commissioning**, set `"commissioning": true` in the local JSON, provide only the two observed opposite corners, and set `"speed_mm_s"` between `3` and `100` (start at `3`). This explicitly enables testing an independently unverified mapping; it does not mark the mapping calibrated. The dashboard labels the mode and its configured speed. There is no additional distance cap within the mapped/configured XY travel. All homing, verified clearance, idle-state, travel-limit, and firmware checks remain in effect. Releasing a dragged target requests movement immediately, so check the physical path before release. Compare the physical nozzle with the target as well as requested/reported coordinates. A software stop depends on connectivity. To leave commissioning mode, record the independent interior reference and remove `commissioning` or set it to `false`.

For a separate preview with the GB3 filament toolhead, choose a different output filename and add `--include-fff-toolhead`. This restores the STEP's extruders, fans, covers, and right hotend without duplicating the carriage. The preview mirrors the right hotend geometry to represent the left hotend missing from the source STEP.

To preview a custom exported GLB in the web app, serve it from `public/cad/`, set `VITE_GB4_CAD_URL` to its `/cad/` URL, and choose the configured model under **View settings**. The desktop simulator uses its bundled printer selector.

New exports include a `Carriage` node under `Gantry` and enable **Manual CAD motion**: positive X moves the carriage right, positive Y moves the gantry rearward, and positive Z lowers the bed. The sliders are offsets from the imported pose (X −250 to +320 mm, Y −250 to +340 mm, Z 0 to +300 mm), not calibrated travel limits. At the rear Y limit, the modeled nozzles reach the back edge of the build surface. **Reset pose** restores the imported positions. Exports with individually grouped chain links animate the X, Y, and Z chains. The X and Y return loops roll along the straight runs as the anchors move; the differently routed Z chain flexes. Belts remain static. Older GLBs without link groups keep their original rigid chains, and GLBs without a `Carriage` node remain static. The controls neither consume telemetry nor send printer commands.

## Integration notes
See [`docs/AGENT_HANDOFF.md`](docs/AGENT_HANDOFF.md) for the schema, Moonraker mapping, performance constraints, and integration acceptance tests.
