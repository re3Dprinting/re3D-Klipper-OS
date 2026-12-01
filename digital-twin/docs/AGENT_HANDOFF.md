# Integration-agent handoff: re:3D Digital Twin starter

## Goal
Integrate the standalone Vue 3 + Vite + Three.js remote-browser prototype into re:3D OS without affecting touchscreen rendering, printer control, or Klipper's motion planning.

## Safety and performance boundaries
1. The twin is remote-browser only. Never initialize Three.js on the 10.1-inch Pi touchscreen.
2. Klipper and Moonraker remain the authoritative machine-control path. Twin is **read-only**.
3. Backend is a separate, supervised process or an existing telemetry gateway (not a modification to Klipper's realtime path).
4. The backend should use one Moonraker WebSocket subscription and fan out normalized, rate-limited updates to browser clients. Initial target: <=5 Hz position; 1 Hz temperatures; 0.2 Hz host metrics. No subscription => no high-rate fan-out.
5. Clamp finite numeric values, validate machine geometry, version telemetry schema, and enforce payload limits. Do not expose Moonraker API keys or raw admin endpoints in client bundles.
6. Use existing auth, origin checks, and TLS/reverse proxy as needed. Protect WebSocket upgrade path and rate-limit subscriptions.
7. No persistent raw motion history by default. Optional bounded ring buffer for diagnostics.
8. If twin connection fails, printer operation and existing UI must not be affected.
9. Benchmark CPU, resident memory, network throughput, telemetry freshness, and browser FPS on actual Pi models and at least one realistic remote browser before rollout.

## Current prototype
- `src/App.vue`: dashboard UI, mock/live telemetry toggle via environment setting.
- `src/components/TwinScene.vue` and `src/lib/gigabot4.js`: render-only Gigabot 4 prototype based on the Configurator photo, with camera presets, toggleable translucent panels, and a bounded sampled motion trail. The model and axis origin are not hardware-validated. Rendering pauses when disabled or hidden.
- `src/lib/telemetry.js`: `MockTelemetry`, `GatewayTelemetry`, snapshot validation and reconnect.
- `gateway/telemetry.py`: standalone loopback WebSocket gateway, with a simulator and integration tests. See [the README](../README.md#telemetry-gateway-demo) for setup.
- `.env.example`: gateway URL configuration.

## API contract
Message: a full snapshot, JSON:
```json
{
  "type":"telemetry","version":1,"source":"moonraker","timestamp":"2026-11-18T22:00:00Z",
  "machine":{"id":"GB4-042","name":"Gigabot 4","model":"GB4","volume":{"x":590,"y":600,"z":600}},
  "motion":{"position":{"x":295,"y":300,"z":164},"position_source":"motion_report","homed_axes":"xyz","speed_mm_s":78,"extruding":true,"active_extruder":"extruder"},
  "heaters":{"nozzle":{"actual":219.4,"target":220},"nozzle_right":{"actual":null,"target":null},"bed":{"actual":64.8,"target":65}},
  "job":{"state":"printing","file":"example.gcode","progress":0.674,"elapsed_s":17520,"remaining_s":null,"layer":208,"total_layers":312},
  "system":{"cpu_pct":null,"ram_pct":null,"pi_temp_c":null},
  "connection":{"moonraker":"connected","klipper":"ready"}
}
```
Use `null`/explicit unknown state where measurements are unavailable in production; adapt UI formatting and avoid implying unknown measurements are real. Do not infer remaining time or layer count from file progress without an explicit estimation strategy. A full snapshot at initial connect followed by delta packets would be an optional future optimization, requiring a new contract.

## Suggested Moonraker mapping
- `printer.objects.subscribe` over one persistent Moonraker WebSocket. See https://moonraker.readthedocs.io/en/latest/external_api/printer/
- `toolhead.position` and/or `gcode_move.gcode_position`: decide whether to represent commanded, gcode, or observed movement; annotate this clearly. Reported values are not independently measured physical motion.
- `print_stats.state`, `.filename`, `.print_duration`; `virtual_sdcard.progress`; `display_status.progress` if applicable.
- `extruder.temperature`, `.target`; `heater_bed.temperature`, `.target`; `toolhead.homed_axes`, `.max_velocity` when available.
- `machine.proc_stats` / host metrics through a supported Moonraker endpoint or an independent lightweight sampler.
- Recover from reconnects with state query and fresh subscription. Do not rely on omitted fields in incremental notifications to mean zero.

## TODO for integration agent
1. Inspect existing re:3D OS and Helm repo conventions and existing reverse proxy routes.
2. Decide target: as a remotely accessible page served by Pi, optionally also exposed through Helm; never load locally on touchscreen.
3. Before network deployment, add an authenticated TLS proxy in front of the standalone loopback gateway.
4. Connect one real printer in **read-only** mode. Verify axis mapping and actual build volume/config (`position_min/max`, kinematics) rather than hardcoding sample dimensions.
5. Refine the primitive model with measured dimensions or an optimized GLB when available; extend the model schema for XLT/Terabot and FGF as separate machine variants.
6. Check units, origins, offsets, printable envelope, and the assumption that increasing Z lowers the bed while the XY gantry remains at a fixed height.
7. Build synthetic load test, subscribe/unsubscribe test, disconnect/restart test, security test, performance benchmarks.
8. Preserve mock/demo mode for development and product demos; visibly label it.

## Acceptance criteria
- Opening/closing twin 20 times does not leak Pi process resources or browser contexts.
- No remote viewer: no high-rate browser telemetry fan-out.
- With 1 and 5 viewers: measured overhead within agreed Pi limits.
- Moonraker disconnect and reconnection work without changing print state.
- Renderer stops work when page is hidden or twin paused (implement page visibility stop for production).
- Correct kinematics and motion origin for target printer verified against an actual machine.
- No connection/control credentials shipped in the frontend.
