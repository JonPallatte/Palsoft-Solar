# Changelog

## 0.13.22 - 2026-12-30

- Warranty moved from its own top-level tab into System settings, as a collapsible section
  alongside the other settings accordions.
- Warranty and the new Bills section can both now capture a photo straight from your phone's
  camera (as well as choosing an existing photo or PDF, as before), and can run a best-effort
  on-device text scan (OCR) over a photo. The scan never fills a field for you automatically -
  it shows the raw text it read plus a "use it" button for any date or amount it thinks it
  found, so you can check it against the original before accepting it.
- New Bills section in System settings: a running photo record of electricity, municipal, and
  other home bills, kept together for handing to SARS or an accountant at tax time. It only
  stores what you capture here - it has no knowledge of tax rules or what's deductible.

## 0.13.21 - 2026-12-30

- Cook planner: added a Brisket (Full Packer) profile - unwrapped smoke, wrap through the stall,
  then a long rest, sized for a genuinely large packer brisket rather than a quick cook.
- Cook planner: every profile (Beef Fillet, Ribs, Fish, Whole Chicken, and the new Brisket) now
  includes a seasoning/rub recipe - ingredients and method - shown above the cook schedule.

## 0.13.20 - 2026-12-29

- Link2 connection: battery charge/discharge energy and grid import/export energy are now read
  from the inverter and published to Home Assistant
  (`sensor.deye_solar_battery_charge_energy_today`, `..._battery_discharge_energy_today`,
  `..._grid_import_energy_today`, `..._grid_export_energy_today`), so the Energy dashboard can use
  them directly. (The sensors themselves were already wired up to publish - this fills in the
  missing Link2 register read that feeds them.)
- Add-on Store icon and logo updated - they were last touched when this add-on was still being
  built from the Power Dashboard codebase, so `logo.png` still said "Power Dashboard" and
  `icon.png` was running an older render of the mark than the one already shipping in the app's
  own PWA icons. `icon.png` now matches that current mark; `logo.png` now carries the Palsoft
  wordmark (the "P" toggle-switch mark and "Palsoft" text) instead of the app's own icon.
- Remote access: logging in as an admin now actually takes you to the full app, not just the
  read-only remote dashboard - the server-side part of this was already live, but the login
  page's own redirect for an admin login never made it into a release until now.

## 0.13.19 - 2026-12-29

- New: Loads & Automation now has a "Sonoff / eWeLink devices" card that scans your Home
  Assistant entities directly and lets you pull in smart plugs/switches as tracked loads - works
  on its own, whether or not "Use live Home Assistant data" is switched on elsewhere. (That
  detector already existed, but was only ever shown once that separate live-data fallback was
  turned on, which hid it from anyone using the dongle connection for their main numbers.)
  Linking an individual load to a real HA device, and the "Turn on now" button, work the same way
  now too.
- "Save & use this connection" (Inverter connection, in setup and in Settings > System) now says
  so: it previously saved and switched the dashboard to live data with no visible confirmation at
  all, which read as broken even though it had worked. It now shows a clear success or failure
  message right under the button.

## 0.13.17 - 2026-12-29

- The footer's email icon (added in 0.13.16 but hidden until a real address was confirmed) is now
  live: pallattej+palsoft@gmail.com.

## 0.13.16 - 2026-12-29

### New: remote admin access, panel compatibility checker, light/dark mode for every look

- Remote access (Settings > Remote access) now has a per-person Admin toggle, not just the
  read-only dashboard. A remote user flagged Admin gets full access over their signed-in session -
  the same as being on the home network, settings included - while everyone else keeps the
  original view-only `/remote` page. Off by default for everyone.
- New "Panel compatibility checker" under Settings > System, next to Inverter specifications - a
  what-if calculator for a panel you're considering: enter its watts/count (and optionally Voc/Isc
  from its own datasheet) and it checks the result against your inverter's per-MPPT power limit,
  voltage window, and max current, for either a new string on a free MPPT or adding to one you
  already have. It never looks panel specs up itself and never changes your actual arrays - it's
  a check, not an edit.
- Every Appearance look (Instrument Panel, Power Flow, Daylight) now has its own light and dark
  version, picked independently of which layout you're on - so "dark mode" no longer means
  Instrument Panel specifically, and Daylight isn't the only light option. The header's quick
  toggle button now flips light/dark only, keeping whichever layout is selected in Settings >
  Appearance, which also gained its own Dark/Light picker.
- The footer's "editable" note now only shows on tabs that actually have something to edit -
  Overview gets its own, accurate line instead.
- Added LinkedIn/GitHub follow icons to the footer, under the existing Palsoft Solar credit (a
  third, email, is wired up but hidden until a contact address is set in `PALSOFT_LINKS`).

## 0.13.15 - 2026-12-29

- Your location is no longer hard-coded. Weather, sunrise/sunset and nearby-outage lookups now use
  the home location set in Home Assistant. To use a different one, fill in `latitude` and
  `longitude` in the add-on's Configuration tab and restart it.
- The "contribute on GitHub" pointer now links to this repo.

## 0.13.14 - 2026-12-29

- The add-on's project link now points to its own repo, JonPallatte/Palsoft-Solar, instead of the
  older Power Dashboard one. No functional changes.

## 0.13.13 - 2026-12-29

### New: Sunsynk 5kW/8kW specs, and a "not yet supported" request panel

- "Inverter specifications" now follows whichever brand is selected (Deye/Sunsynk/LuxPower) under
  Inverter connection, instead of always showing Deye.
- Added Sunsynk SYNK-5K-SG04LP1-SM2 and SYNK-8K-SG05LP1-SM2 with the same verified-spec treatment
  as the Deye family - sourced from Sunsynk's own datasheets. Sunsynk's lineup spans far more
  generations/sub-brands than these two (Ecco, Elite HYB, SG01-05LP1, 3-phase...) - only these two
  are covered for now rather than guess at the rest.
- For LuxPower (no researched spec family yet) and any Sunsynk model outside those two, the section
  now shows a "request this model" box instead of wrong or missing data - typed requests are saved
  and listed right there. A "contribute on GitHub" pointer is in place but inactive until this app's
  source is actually made public (flagging this back to Jon).

## 0.13.12 - 2026-12-29

### New: "Inverter specifications" settings section, with a model dropdown

- New accordion under Settings > Inverter connection showing your Deye model's full spec sheet -
  MPPT trackers, max PV input/access power, voltage ranges, battery charge current, AC output -
  sourced from Deye's own public datasheet. Defaults to your SUN-12K-SG02LP1-EU-AM3-AU.
- The dropdown covers the whole SUN-(5-12)K-SG02LP1-EU-AM2/AM3 family. Switching models offers to
  update "Inverter rated power" and "Per-string MPPT limit" in System settings to match - it asks
  first rather than overwriting, so nothing you've already customized gets silently changed.
- Confidence varies by model and is shown inline: high for 7.6K/8K/10K/12K (cross-checked against
  multiple independent copies of Deye's table); the 5K/6K's PV-side current figures couldn't be
  reliably read off the source table and are left blank rather than guessed.
- Your existing System settings (12 kW, 6,400 W per-string) already matched the 12K's verified specs
  exactly, so nothing changes there unless you deliberately switch models.

## 0.13.11 - 2026-12-29

### New: "Load (live)" tile on the Overview live-stats row

- Fourth tile next to Solar/Battery/Grid (live), showing current load power straight from
  `liveData.loadPower` - the same register-176 reading fixed in 0.13.9. Fills the empty slot in
  that row on phone-width screens.

## 0.13.10 - 2026-12-28

### Moved "Load shedding (EskomSePush)" off the main Overview page, into Settings

- It's now its own accordion section under Settings > System ("Load shedding (EskomSePush)"),
  right next to "External app access" - same token/suburb setup, same active/next display, same
  grid-drop notification toggle, nothing behind it changed. Purely a relocation to declutter
  Overview, which is where it sat before.

### New: "Grid import (last 30d)" figure, next to the existing all-time one

- Settings > System > "Grid reliance & reserve" already showed an all-time "total pulled from
  grid" number; there's now a second tile next to it for just the most recent 30 captured days,
  so a bad month doesn't get buried in the lifetime total (and a new month doesn't take forever to
  show anything, either). Uses the same daily capture log as the rest of that section - including
  the December data just backfilled - so this already reads a real number (not a placeholder 0):
  16.3 kWh pulled from the grid across Nov 26 - Dec 27, as of this build.
- This is a separate figure from the live "Grid (live)" box on Battery & Flow, which still needs
  the external CT clamp register (not found yet) before it reads anything but 0 W in real time.
  This new one is historical/cumulative, from your actual logged days, and doesn't depend on that.

## 0.13.9 - 2026-12-28

### Fix: app crashed opening Settings ("C is not defined")

- Caused by the 0.13.8 fix above: when `AccordionSection` was moved out to module scope to stop
  the remount-on-every-keystroke bug, it still referenced `C` (the current theme's colour set,
  e.g. `C.textPrimary`) in its own JSX. `C` used to come for free as a closure variable from the
  main component; once hoisted, it was undefined, so the very first `AccordionSection` to render -
  i.e. the moment you open Settings - threw `ReferenceError: C is not defined` and crashed the
  page. `openSettingsSection`/`setOpenSettingsSection` were correctly turned into props in 0.13.8;
  `C` was the one closure variable missed.
- Fix: `C` is now also passed in explicitly as a prop at all 13 `AccordionSection` call sites.
  Settings opens normally again.

### Fix: Home/Load always reading 0 W ("messy" grid/flow diagram)

- Root cause: the Load Power register (176, added in 0.13.5) was being decoded correctly, but
  `LINK2_REGISTER_RANGES` - the actual list of register ranges polled every cycle - stopped at
  169 and never included 176. So `sensor.deye_solar_load_power` was never populated from a real
  reading in production; the frontend's "Home" box on Battery & Flow had nothing to show but 0,
  which is what made the flow look inconsistent with the battery visibly discharging.
- Fix: widened the polled range from 150-169 to 150-176, so register 176 is now actually read
  every cycle. Confirmed via a live register scan against the real inverter and a 4-way
  energy-balance cross-check (battery V x I vs. register 176 vs. total/inverter power) before
  shipping in 0.13.5 - that math was always right, it just wasn't being fed real data until now.
- Grid still reading 0 W is a separate, already-known, not-yet-fixed limitation: there's no
  external CT-clamp register identified yet, so grid import/export has nothing wired to it. Not
  touched in this version.

## 0.13.8 - 2026-12-28

### Fix: every Settings section remounted on every keystroke, anywhere in the app

- Root cause: `AccordionSection` (the collapsible card every Settings section uses, including
  Remote access) was defined *inside* the main component's render function instead of at module
  scope. A component declared that way gets a brand-new function identity every single render, so
  React treats every `<AccordionSection>` as a different component type each time and fully
  unmounts and remounts the whole subtree under it - on every single state update anywhere in the
  app, not just inside that section. Typing one character in the "Add a person" name/password
  fields under Remote access triggered exactly this: the input's text wasn't lost (the new DOM
  node gets it straight back from the controlled value), but focus and cursor position were,
  which is what reads as "the screen refreshes on every character."
- Fix: `AccordionSection` now lives at module scope and takes `openSettingsSection` /
  `setOpenSettingsSection` as explicit props instead of closing over them. Verified the mechanism
  and the fix with a standalone React/jsdom harness before touching the real file: the old nested
  pattern loses the input's DOM identity on an unrelated state change elsewhere in the tree, the
  hoisted version doesn't.
- This affected every text field in every Settings accordion (Appearance, Backup, Inverter
  connection, Remote access, System settings, ROI calculator, Asset register, and the rest) - not
  only the one Jon hit. One structural fix covers all of them.
- Separately: if you still can't reach the app through the Funnel URL's `/remote` page after this
  fix, that's a different, non-UI issue (Tailscale Funnel pointing at the wrong port, or the add-on
  not reachable from outside the home network) - let me know exactly what happens when you load
  that URL (blank page, a specific error, connection refused, etc.) and that can be chased down
  properly; it likely couldn't even be tested properly before now if typing a password reliably
  wasn't possible in the first place.

## 0.13.7 - 2026-12-28

### Import an insurance-ready asset-register CSV

- New "Import insurance-ready CSV" control on the Warranty tab, right next to the existing
  "Download insurance-ready CSV" button - reads that exact same CSV shape back in. Matches
  existing items by date + description + cost (not row order), so importing the same file twice,
  or a newer export where most rows haven't changed, is always a safe no-op - never a duplicate.
  Genuinely separate purchases that share the same date/description/cost (e.g. three panels
  bought the same day at the same price, entered as three line items rather than one row with
  quantity 3) are kept as three distinct entries, not collapsed into one - this was caught and
  fixed before shipping, using Jon's own attached asset-register export as the test case.
- The exported CSV never carried the per-watt/per-kWh capacity figures (`wattEach` for panels,
  `capacityKwhEach` for batteries) used by the capacity-timeline chart - those are now pulled
  back out of the description text on import when it plainly states them (e.g. "620W", "5.5kWh"),
  and left blank otherwise, same as adding a row by hand without filling that field in.

### Once-off December history backfill (hourly usage + daily totals)

- Ingested a Deye Cloud history export Jon provided covering 2026-12-12 to 2026-12-27 (complete
  days) plus today up to 13:53 (via the separate XLSX from 0.13.6) - 10,787 readings in total,
  spanning all 24 hours of the day, merged additively into the hourly usage profile via the same
  `/api/hourly-usage/import` endpoint added in 0.13.6.
- Added 16 complete daily totals (2026-12-12 through 2026-12-27) to `daily-capture-log.json` via
  the existing `/api/daily-capture-log/import` endpoint (already built for the Power Dashboard
  import, reused as-is here) - existing dates always win, nothing overwritten. Today (partial)
  and 2026-12-11 (not covered by the export) are not included.
- Weather category for the 16 backfilled days couldn't be fetched from this sandbox (no outbound
  network route to the weather API from here) - left blank rather than guessed; it can be filled
  in by hand on the Warranty/Generation tab if it matters, or ask and it can be added later from
  a context that does have a route out to fetch it.

## 0.13.6 - 2026-12-28

### One-off Deye Cloud history ingestion

- New `POST /api/hourly-usage/import` endpoint: accepts an already-aggregated `{ hourlyWattSum,
  hourlyWattCount, hourlyPvSum }` (24-element arrays) and adds it into the existing hourly-usage
  running average, the same way a real 15-minute sample tick would - purely additive, nothing is
  replaced or deleted.
- Used once, by hand, to ingest the Deye Cloud device report Jon shared for today (one inverter,
  2026-12-28 00:01:47-13:53:25, 355 samples every ~3 minutes): "Total DC Input Power(W)" as PV,
  "Total Consumption Power(W)" as load, bucketed by hour. This specifically backfills the hours
  this add-on's own sampler either missed or - before today's Link2 register fix - sampled using
  the wrong addresses. This was a one-time import, not a standing sync - there's no Deye Cloud
  account connected and nothing runs this automatically.
- Deliberately NOT written into `daily-capture-log.json`: that file wants a completed day's final
  totals, and the report only covers up to 13:53 - writing a partial day in as if it were final
  would be inventing data for the rest of the day, not importing it. Today's real entry there will
  still get written normally once tomorrow's PV reset triggers it.

### Palsoft Solar branding in the header, and a brand-aware footer

- The top header (previously generic, unrelated "Power check / Can I run it right now?" text
  held over from an earlier version) now shows the Palsoft Solar mark and name, with a subtitle
  naming whichever inverter brand is actually configured (Deye / Sunsynk / LuxPower).
- The footer credit is no longer hardcoded to "Deye Solar" - it now reads e.g. "Palsoft Solar -
  Sunsynk edition" when set to Sunsynk, so it doesn't claim Deye when it isn't. This reflects the
  configured brand, not the exact inverter model (there's no model-number field to show yet) -
  flag if you want the specific model surfaced too, that needs a small new settings field.
- This is NOT the full Palsoft Solar rename from the earlier conversation (new app display name,
  new blue/white icon) - that's still on hold as discussed. This is just the header/footer text.

## 0.13.5 - 2026-12-28

### Load Power is now decoded on Link2 (it was never wired up before)

- Added `loadPowerW` from register 176 ("Total Load Power" in the community source map) x10.
  Confirmed by a 4-way energy-balance check at night with PV at 0: battery (V x I) computed a
  255W discharge, register 176's raw value of 23 x10 gives 230W of load, and Total/Inverter
  Power (173/175, raw 236, x1) sits in between the two - a ~25W (~10%) gap that's a normal
  inverter conversion loss, not a mismatch. The x1 reading (23W) was also checked and rejected -
  far too low for a real house, and it breaks the balance rather than fitting it. The frontend's
  "Home" box has had a place for this the whole time (`liveData.loadPower`); Link2 just never
  populated it.

### Grid Tie Power renamed and clarified - it is NOT your external CT clamp reading

- Register 169 is renamed from `gridPowerRawW` to `gridTiePowerW` (it was never read by the
  frontend under the old name, so nothing breaks). Confirmed against Jon's own inverter-screen
  photos, which separately showed "Grid Tie Power: 0W" every time, exactly matching this
  register's own always-0 reading - so it IS correct, it's just not what it sounds like.
- Important gap, not yet closed: a Deye Cloud export Jon shared shows "Internal power" and
  "External CT Power" as two independently-varying columns on the same device, so a physically
  wired CT clamp on the grid intake reads a different signal than this register. No Link2
  address for that external-CT reading has been found yet - it needs either a live daytime test
  while real grid import/export is happening, or confirmation of whether the clamp already has
  its own Home Assistant entity (in which case: Settings -> Live Home Assistant connection ->
  the advanced entity list already has `gridImportPower`/`gridExportPower` fields wired into the
  live poll and the power-flow display - just point them at your existing entity, no update
  needed).

### PV3 reading now hides itself when nothing is actually connected to it

- The "individual" PV view's toggle button is labeled "PV1 / PV2" (never mentioned PV3), but the
  dashboard used to always draw a PV3 box regardless. It now only appears when a connection
  method actually reports a real `pv3Power` value - Link2 never does, so Jon's dashboard no
  longer shows a permanent, meaningless "0 W / 0 V" PV3 tile.

### Easier dark/light switch

- The single look-switcher button at the top of every tab used to cycle instrument -> flow ->
  daylight - and "flow" is actually the *darker* of the two dark looks, so reaching the light
  "Daylight" look from the default could take two taps through an even-darker screen first. It's
  now a direct one-tap flip between Daylight and whichever dark look (Instrument Panel or Power
  Flow) you were last on; the full 3-option picker is still in Settings for choosing between the
  two dark looks. The icon now shows what tapping it switches *to*, not the current look.

## 0.13.4 - 2026-12-28

### Fix: battery power was wrong too - now computed, not read from its own register

- After installing 0.13.3, a live check after dark caught a real problem: battery voltage (52.21V)
  x current (4.9A) = 256W, but the dedicated "battery power" register (238) reported 440W - a 72%
  gap. Jon read the inverter's own screen directly and confirmed ~260W, matching the V x I
  computation, not the register. Register 238 isn't trustworthy on this unit (4 Hubble AM-2
  batteries in parallel), even though it happened to land close to correct on the very first
  reading checked back in 0.13.3 - turns out that was coincidence, not confirmation.
- Battery power is now computed as voltage x current, the same way PV1/PV2 power already are,
  instead of read from register 238 (which this add-on no longer queries at all). Current is now
  read as a signed value, so a future charging reading comes through as the opposite sign rather
  than losing direction - feeds into the same existing battery-sign calibration as before.
- Battery voltage and current move up to **high** confidence (confirmed at two independent live
  readings, the second checked directly against the inverter's own screen). SOC and temperature
  stay at medium - direction-of-change looked right both times, but neither has had the same
  direct cross-check voltage/current/power just got.

## 0.13.3 - 2026-12-28

### Fix: Link2 now uses its own, correct register map

- Function 0x04 (0.13.2) turned out to be a dead end on this gateway - every 0x04 request simply
  times out, even alone, even for 10 registers. Confirmed that's a consistent "doesn't answer at
  all", not a bug or a device that needed less load. Moved on from that theory.
- Matched the real inverter's registers against six ground-truth readings taken as the sun went
  down (13-21 minutes apart, each matched against a fresh scan within seconds). PV voltage/current,
  PV/load daily+total energy, and grid voltage all matched cleanly and kept matching as the real
  numbers dropped. The same addresses (96, 108, 109, 110, 111, 112, 84, 85) also match an
  independently community-sourced register map for this logger generation, found separately while
  searching for documentation - two unrelated methods landing on the same addresses.
- **The fix**: Link2 now decodes from its own register map (addresses 84-238) instead of
  `SOLARMAN_REGISTER_RANGES` (514-690), which was always the wrong address space for Link2 on this
  model - it mostly reads 0 or a static filler pattern there. PV1/PV2 power are computed as
  voltage x current rather than read from a register, because this firmware doesn't store them
  separately either (confirmed by the same community source, and by this add-on's own exhaustive
  search never finding a "power" register anywhere reachable).
- Confirmed solid (matched across all six readings): PV1/PV2 voltage and current, PV daily/total
  energy, load daily/total energy, grid voltage.
- Carried over at **medium confidence** (matched against one reading only, not yet re-checked the
  same rigorous way): battery SOC, voltage, current, temperature, and power.
- PV3 is deliberately left unsupported on Link2 - no address for it held up, and your 3rd string
  reads ~5-7V/~0A unconnected anyway, so there was nothing real to find.
- The raw-register-scan diagnostic (0.13.1/0.13.2) stays in Settings for now, in case you want to
  double-check the medium-confidence battery fields yourself - planned for removal once those are
  confirmed too.

## 0.13.2 - 2026-12-28

### Diagnostic: scan now also tries Modbus function 0x04 (temporary)

- Matched live register readings from the real inverter against six ground-truth photos/readings
  taken over a 35-minute window as the sun went down. Daily/total PV energy and PV current
  addresses matched cleanly and kept matching as the real numbers changed - but PV voltage, PV
  power and total PV power never matched anywhere in the reachable address range (0-874), under
  any scale/offset tried, even though the same addresses were re-checked across three separate
  live readings.
- The 0.13.1 scan (and every normal poll this add-on does) only ever reads Modbus function 0x03
  (read holding registers). This add-on's own LuxPower support already has to split live analog
  telemetry (function 0x04, read input registers) from settings/counters (function 0x03) for that
  brand - so the next real hypothesis is that this Deye model does the same, and PV
  voltage/power simply live in the input-register space 0x03 never reaches.
- **Diagnostic: scan raw registers** now reads each address under *both* function codes in one
  pass and reports them separately (`byFunctionCode.3` / `byFunctionCode.4`), so this can be
  checked directly against the real dongle without guessing further.
- Still diagnostic-only - no decoded value or dashboard card changes yet. Once the real addresses
  are confirmed (either here or in the existing 0x03 space), the next release replaces the
  Link2-path decoding with a correct, model-specific register map.

## 0.13.1 - 2026-12-28

### Diagnostic: raw Link2 register scan (temporary)

- Live testing against a real Deye SUN-...-SG02LP1-EU-AM3 unit over Link2 turned up a reproducible
  problem: every register this add-on polls comes back exactly 0 except `pv1PowerW` (address 672),
  which itself read the *same* value hours apart in the middle of a sunny afternoon - not live
  data, and not a transport bug either (the Link2 framing/socket code was re-checked against spec
  and found correct). The most likely explanation is that `SOLARMAN_REGISTER_RANGES` - which was
  only ever community-verified against a Deye SG05LP1-EU, not this model - simply isn't the right
  map for what this unit's native Modbus TCP service actually exposes.
- New **Settings > Inverter connection > Diagnostic: scan raw registers** button, shown only when
  Link2 is selected. Reads registers 0-1999 directly off the dongle in 125-register chunks
  (the most a single Modbus read can carry), skipping the usual register map and decoding
  entirely, and shows which addresses actually hold non-zero, live-looking data versus flat zero
  versus a Modbus exception - the raw material needed to find the right map for this model.
- This is diagnostic-only: it isn't linked from the main dashboard, doesn't change any decoded
  value or dashboard card, and is meant to come back out (or be replaced by a corrected register
  map) once this is resolved - not a permanent feature.

## 0.13.0 - 2026-12-28

### Remote access - view it from outside the house

- New **Settings > Remote access** section: add people by name + password, each gets a TOTP
  secret (QR + manual-entry key) to scan into an authenticator app (Google Authenticator, Authy,
  etc.), confirmed with the 6-digit code it generates. Once confirmed, they can sign in from a new
  standalone **`/remote`** page - a small, dependency-free page (not the main React app) showing a
  read-only live dashboard (battery SOC, solar/load now, battery charge/discharge, today's
  solar/load/grid-import/grid-export totals) and nothing editable. Sessions last 30 days.
- Built to sit behind a [Tailscale](https://tailscale.com) Funnel URL pointed at this add-on's own
  external port - no VPN or port-forwarding, and nobody viewing the page needs a Tailscale account
  or app. Funnel itself carries no authentication, which is exactly what the password+TOTP gate
  above exists for. A full setup walkthrough (installing Tailscale, pointing Funnel at the right
  port, sharing `/remote` rather than the bare URL) is built into the same Settings section as a
  collapsible guide, and in SETUP.md with screenshots.
- Local access - this Settings page and everything else in the add-on, from inside the home
  network or Home Assistant's own ingress - is completely unaffected; Remote access only ever
  governs the new `/remote` URL and its own handful of API endpoints, added to this add-on's
  existing API-key gate as an explicit, narrow exemption (exact-path, never a prefix match) rather
  than loosening that gate itself.
- Optional **Face ID / Touch ID / Windows Hello** (WebAuthn) as a faster unlock on top of the
  password+TOTP login, settable per device from the `/remote` page itself once signed in.
  Registration re-checks the password+TOTP in the same request, so it's never a weaker door than
  the normal login. Honesty note: verified end-to-end against a simulated platform authenticator
  (Chromium's own virtual-authenticator support) rather than real biometric hardware, using the
  standard `@simplewebauthn/server` library rather than anything hand-rolled - worth trying once
  on a real device after setup.
- People, sessions, and Face ID devices are all manageable from the same Settings section -
  confirmed/pending status, revoke a single session, or remove someone entirely.

### Bringing in history from Power Dashboard / Solar - now handles a full backup export too

- The existing "Import from Power Dashboard / Solar" card (Generation & Forecast tab) now also
  accepts a full backup-export bundle, not just a bare `storage.json` - same preview-before-import
  behaviour, same "existing data always wins on a clash" rule as before.
- New **daily capture log** row when the backup has one (merged in by date).
- New **legacy data** row listing anything else the backup contains with no matching feature in
  this add-on yet (per-appliance energy history, voltage/PV sample logs, the old spike log, and
  similar) - archived verbatim under this add-on's own data folder rather than silently dropped,
  so nothing is lost even before there's somewhere for it to go.

### Palsoft branding on the new /remote page

- The `/remote` page now carries the same Palsoft maker credit (inline "P" mark + text) used
  throughout the main app, rather than plain text with no mark - the one surface that had been
  added without it.

### Packaging fix

- The add-on's zip is now built from its parent directory, so every path inside it is correctly
  prefixed `deye_solar/` - unzipping into Home Assistant's local add-ons folder now produces one
  properly-named folder, not a scattering of loose files at the top level (as a previous build's
  zip did).

## 0.12.0 - 2026-12-28

### Link2, as a fourth connection option (Deye/Sunsynk only)

- Some loggers expose a second, independent local service alongside the WiFi/Solarman connection
  this add-on has always used (port 8899, "Link1") - plain, standard Modbus TCP, usually on port
  502, labelled **Link2** on the logger's own Network Settings page. There's now a fourth
  **"Connect over" option: Link2**, alongside WiFi, Bluetooth, and Deye Cloud.
- Needs Link2 switched on in the logger's own settings first, and a recent-enough logger firmware
  to offer that option at all (older firmware doesn't show it - the fix there is a firmware update
  from Deye support, not a setting here). Once it's on, Link2 shares the dongle's IP and logger
  serial number with the WiFi method above (same physical dongle, just a second port) - only the
  port itself (502 by default) is a separate field, editable under "Advanced".
- Same register map as WiFi/Bluetooth, just a different wire protocol to the same dongle, so
  decoded readings should match exactly - confirmed end-to-end against a hand-built Modbus TCP
  test server covering a normal read, a Modbus exception response, and a malformed/truncated
  frame, before trusting it against a real dongle.
- Honesty note: plain Modbus TCP carries no serial number anywhere in its own wire format (unlike
  the Solarman V5 envelope WiFi uses), so there's no way to confirm a device found while scanning
  the network is actually this dongle and not some other Modbus device nearby. "Rediscover now" is
  switched off for Link2 for that reason - if the dongle's IP changes, switching to WiFi
  temporarily (same dongle, same IP) lets rediscovery find it there, then switching back to Link2
  picks up the corrected IP automatically.

### Settings, reorganised into a collapsible accordion

- Settings (the "System" tab) had grown to eleven separate cards stacked one after another -
  Appearance, Backup & restore, Inverter connection, Solar array, External app access, System
  settings, ROI calculator, Grid reliance & reserve, Battery health, the asset register, and the
  cook planner. They're now a collapsible accordion, one section open at a time, so the whole
  page doesn't have to be scrolled past to get to the one setting that's actually needed.
- A new **"Dongle connection guide"** section sits right under "Inverter connection", walking
  through all four connection methods - where to find the IP/serial sticker for WiFi, the
  single-Bluetooth-connection-at-a-time caveat, the AppID/AppSecret setup for Deye Cloud, and
  where to switch on Link2 and what it needs.

### General UI cleanup

- Every numeric field across the app (loads, system settings, ROI calculator, asset register,
  and more) was quietly clipping its own last digit - the browser's native up/down spinner was
  eating into the already-narrow box, squeezing the number against the edge. The spinner's
  hidden and the full value is visible again everywhere this showed up.
- The Battery & Flow diagram's "Home" figure could run past the edge of its own drawing and get
  cut off (e.g. "~8.9 kWh" showing as "~8.9 k") whenever there was no live inverter reading to
  show watts instead - the diagram now has enough room for that longer estimate text.

## 0.11.0 - 2026-12-26

### Deye Cloud, as a third connection option (Deye/Sunsynk only)

- Some dongles simply don't answer on the local network no matter what's
  configured on this end - that's a dongle/firmware limitation (see
  "Deye Cloud" in the README), not something "Test connection" or
  "Rediscover now" can fix from here. For that case, there's now a third
  **"Connect over" option: Deye Cloud**, alongside WiFi and Bluetooth,
  using the same free developer account (developer.deyecloud.com) the Deye
  phone app's own cloud link runs on.
- Needs your Deye Cloud account email/password plus an AppID/AppSecret pair
  from that developer site, and the inverter/logger's device serial. Once
  entered, "Test connection" logs in, fetches the latest reading, and shows
  it the same way the WiFi/Bluetooth paths do.
- This is **not instant** - the dongle itself only uploads to Deye's
  servers every few minutes, independent of anything this app does (Deye
  support can sometimes speed that up for a specific device on request, but
  there's no faster option from this end). Settings explains this inline so
  it's not mistaken for a bug.
- The login session (access token) is cached and reused automatically,
  re-logging in on its own if it expires - no need to re-enter anything
  unless the password or AppSecret actually changes.
- Honesty note: Deye Cloud's exact field names for a given reading couldn't
  be confirmed ahead of time (no live account to test against while
  building this). Recognised fields (battery %, PV string power, load,
  grid power) are mapped onto the normal dashboard; anything returned under
  a name this app doesn't recognise is kept and shown as-is in a "Cloud
  data (unmapped)" panel rather than silently dropped or guessed at - so it
  can be mapped in properly once it's confirmed what a real account
  actually sends back.
- Security note: since this is the first connection method that stores a
  password, the password, AppSecret, and login token are no longer
  included in what the Settings page reads back after saving (previously
  harmless, since only an IP and serial number were ever stored) - it now
  only reports whether each is set, never the value itself.
- Rediscovery ("Rediscover now") and the IP-address field are WiFi-only and
  hidden for Deye Cloud, the same way they already are for Bluetooth, since
  there's no local IP involved.

## 0.10.2 - 2026-12-24

### "Rediscover now" shows what it actually finds, not just a count

- When a scan doesn't find a match, it used to collapse everything down to a bare count - "1
  device(s) answer on port 8899 - but none matched this dongle's serial number." That's not
  enough to act on: it doesn't say where that device is, so there was no way to go check it.
- The scan already finds the actual IP address of every device that has the port open along the
  way - it just used to throw that away. It's now kept and shown, along with a plain-English
  guess at what each one is, based on how it responded:
  - connected, then went silent or closed without replying - consistent with a real Solarman
    logger that's simply rejecting a request addressed to a different serial number (worth
    checking: is this the dongle, under a different serial than what's configured?)
  - answered, but not with this protocol at all - likely some other kind of device entirely
  - answered as a Modbus device but rejected the read - could be a dongle with a different slave
    ID configured
- The configured IP itself is now re-checked the same way as part of the same scan (on both the
  configured port and the brand's default port), so a result like "nothing is listening at
  192.168.1.50 on either port" is reported directly, instead of only being visible by
  cross-referencing a separate "Test connection" error.
- Each candidate is shown with a suggestion to check the router's connected-devices/DHCP list for
  what it actually is, or open its address directly in a browser (several of these logger sticks
  host a small built-in config page).
- Verified against simulated devices covering all three outcomes (refused, silently rejected,
  wrong protocol entirely) plus the already-working "found it" and "found it on a different port
  at the same address" paths, to confirm nothing about the existing discovery/port-switch logic
  regressed.

## 0.10.1 - 2026-12-16

### "Restore from backup" now also accepts a plain JSON export

- The old app's own "export backup" button (v1.18.1) produces a single JSON file - a dump of
  its settings/history, not a full folder like this add-on's zip. Dropping that `.json` file on
  "Restore from backup" (System tab) used to just fail as an invalid zip.
- It's now detected automatically and routed to the same recognised-field importer already used
  by "Import from Power Dashboard / Solar" (Generation & Forecast tab) - the one already built
  to read exactly this shape safely (only merges fields it recognises, never overwrites a
  setting you've already configured here, shows a preview before anything is applied). The
  screen switches to that tab automatically with the preview already filled in, with a dismissible
  note explaining why the screen just changed.
- A real backup zip dropped on the same button still goes through the full-folder restore exactly
  as before - only a `.json` selection is treated differently.
- Verified with a realistic reconstruction of the old export shape (history, battery log, system
  and ROI settings, all double-JSON-encoded the way both apps store them): confirmed it's
  recognised and routed correctly, the explanatory note survives the tab switch, and importing a
  selected field actually applies and confirms.

## 0.10.0 - 2026-12-16

### Smarter WiFi connection diagnostics

- A failed "Test connection" now explains *why*, not just that it failed. Each common cause -
  connection refused, timed out, reset mid-reply, no route to the address, a serial/slave ID
  mismatch - gets a plain-English cause and a short list of concrete things to check, instead of
  just the raw error text.
- For a refused connection specifically (the most common one - usually means nothing is
  listening on that IP/port combination at all), it now also actively checks whether this
  brand's normal default port (8899 for Deye/Sunsynk, 8000 for LuxPower) is open and responding
  correctly on that same address, and says so definitively rather than just suggesting it as a
  guess. When it finds a match, a "Switch to port X and test again" button applies the fix and
  re-tests in one click.
- A likely transient failure (a timeout, or a connection that was accepted then dropped) is now
  retried automatically once, about 600ms later, before being reported - a single dropped packet
  or a brief WiFi hiccup no longer has to be re-tried by hand. A deterministic failure (refused,
  unreachable) is reported immediately instead, since retrying it can't change the answer.
- "Rediscover now" (and the automatic background version that kicks in after repeated poll
  failures) now also checks the dongle's default port - at the exact same IP first, which is far
  cheaper than a full subnet scan and catches "the IP is fine, just the port is wrong" - before
  falling back to scanning the rest of the local network. Either way, if it finds the fix, the
  port field on screen (not just the IP) gets updated too.
- Built and tested against a real TCP server standing in for a dongle (not just by reading the
  code): confirmed the exact "wrong port, same IP" scenario end-to-end including the one-click
  fix, confirmed the automatic retry recovers from a connection that's dropped on the first try
  and leaves a deterministic failure (e.g. connection refused) alone, and confirmed
  "Rediscover now" finds and persists a port fix at the same IP without a subnet scan.

## 0.9.0 - 2026-12-12

### Backup & restore (System tab)

- Added "Export backup" / "Restore from backup" to the System tab, matching the pair of buttons
  already in Power Dashboard/Solar v1.18.1. Export downloads one zip of everything this add-on
  stores under its own data folder - generation history, settings, the warranty log and its
  receipt files, inverter connection config, and the various daily/weather cache files - not
  just `storage.json`.
- Restore only adds or overwrites files the backup contains; it never deletes a file that's
  present here but missing from the backup, so restoring an older or partial backup can't lose
  something newer by accident. Before changing anything, it automatically saves its own safety
  zip of what's here right now (kept as the 5 most recent), and the restore is cancelled before
  touching any file if that safety copy can't be saved.
- Restoring needs a confirmation click first, since it's a destructive action, and the result
  tells you how many files were restored plus a reminder that this add-on needs a restart
  afterwards (some of what changed is only read into memory on startup).
- Verified end-to-end (not just by reading the code): export and restore round-tripped against
  real files on disk, confirmed restoring never deletes a file added since the backup was taken,
  confirmed the automatic pre-restore safety snapshot captures the true before-state, confirmed
  a crafted zip with a path-traversal entry (`../../etc/...`) is skipped and reported rather than
  written outside the data folder, and confirmed an invalid/corrupt zip is rejected cleanly.

## 0.8.0 - 2026-12-12

### Import history from Power Dashboard / Solar

- Added an "Import from Power Dashboard / Solar" card (Generation & Forecast tab) that brings in
  history from your existing Power Dashboard (or "Solar") add-on - same Home Assistant instance,
  but a separate add-on with its own private data folder, so there's no live connection between
  the two. Upload a copy of that add-on's `storage.json` (get it via the File editor, Samba, or
  Terminal/SSH add-on, whichever you have on your HA instance) and it shows exactly what it found
  - daily generation log, monthly PV totals (overall and per-string), battery cycle log, hourly
  usage profile, equipment/asset log, and your ROI/system/array settings - before anything is
  touched.
- Nothing is overwritten blindly: history merges in (filling gaps, never replacing a day/month
  this add-on already has its own record of), the usage profile's hourly accumulators are summed
  rather than replaced, and settings are only pre-ticked for import where this add-on is still at
  its out-of-the-box default - anything you've already customised here is left unticked (but
  shown, with the exact before/after diff) so you decide.
- Honestly: built and tested against this add-on's own `storage.json` shape (same forked
  codebase as Power Dashboard/Solar, so the same keys), verified end-to-end with a synthetic file
  covering every imported key, including that re-importing the same file a second time correctly
  reports everything as "already here" rather than duplicating it. Not yet tried against a real
  export from your actual v1.18.1 install - if any key comes through differently than expected,
  it'll just show up as "not recognised" rather than being guessed at or silently dropped.

## 0.7.0 - 2026-12-12

### Bluetooth as an alternative to WiFi (Deye/Sunsynk)

- Added a "Connect over" WiFi/Bluetooth toggle in Settings for Deye and Sunsynk (not LuxPower,
  which has no equivalent Bluetooth mechanism that could be verified). Bluetooth talks to the
  same logger stick directly over BLE - the same mechanism the Deye phone app and the community
  "Deye Bluetooth (Local)" integration use - reusing the exact same register addresses, decoding,
  and Home Assistant entities as the WiFi path, just over a different transport.
- No IP address is needed on Bluetooth - the dongle is found by its own logger serial number
  (which is also its advertised Bluetooth name) every time it connects, so there's nothing to
  go stale the way a WiFi IP can. The WiFi-only "Rediscover now" button and auto-reconnect-on-IP-
  change behaviour from 0.5.0 are hidden/skipped while Bluetooth is active, since there's no IP
  involved to rediscover.
- "Test connection" now also shows how long the read took (e.g. "340ms over Bluetooth"), so you
  can compare WiFi vs Bluetooth speed for your own setup directly, rather than guessing.
- Needs this add-on's new `host_dbus: true` permission, which only takes effect after the add-on
  is reinstalled or restarted once following this update - Settings explains this inline.
- Honestly: the Bluetooth register map was community-verified against a different exact Deye
  model than the one the WiFi path's own source documentation covers (same underlying Modbus
  interface either way, so expected to carry over, but flagged rather than assumed) - and the
  dongle only accepts one Bluetooth connection at a time, so this can't run alongside the Deye
  app or another Bluetooth integration while active. Also fixed, while building this: a real
  latent bug where the library used to reach Bluetooth would crash the *entire* add-on process
  (not just the Bluetooth feature) if the Home Assistant host's Bluetooth service couldn't be
  reached for any reason - found by deliberately testing against an environment with no Bluetooth
  service running, the same situation as right after installing this update, before the required
  restart.

## 0.6.0 - 2026-12-12

### Palsoft branding

- Added a "Palsoft" maker credit across the add-on - a small, persistent
  footer line ("Deye Solar, by Palsoft") on every tab, a brand header in
  README.md, and a new step-by-step SETUP.md walkthrough with real
  screenshots of the connection card, first-run Overview tab, and the
  footer credit itself.
- Added a `brand/` folder: a small, reusable Palsoft brand kit (logo mark,
  wordmark on light/dark, colors, type) meant to be copied as-is into
  Jon's other Home Assistant add-ons later, so the same "[App name], by
  Palsoft" treatment is quick to repeat rather than redesigned each time.
- This add-on's own identity (`icon.png`, `logo.png`, the name "Deye
  Solar") is unchanged - Palsoft is the maker credit, not a rename.

## 0.5.0 - 2026-12-12

### Automatic reconnection when the dongle's IP changes

- Previously, if your router reassigned the dongle's IP address (a DHCP lease renewal, a router
  reboot or replacement), this add-on just kept polling the old, now-wrong IP and failing
  silently until someone noticed and re-typed the new one into Settings.
- Now, after 3 consecutive failed polls, the add-on scans the rest of the local /24 (anchored
  around the last-known IP - not this container's own network interface, since this add-on runs
  without host networking and its container sits on Home Assistant's internal supervisor bridge,
  not your actual LAN) for a device that answers the *same* protocol handshake using the *same*
  serial number already on file. If it finds one at a different address, it updates the stored
  IP automatically and resumes polling - no manual re-entry needed. This is rate-limited to once
  every 5 minutes per brand so it doesn't hammer your network.
- A new "Rediscover now" button next to "Test connection" (Settings > System > Inverter
  connection) runs the same scan on demand, for when you don't want to wait for 3 failures - e.g.
  right after you've changed routers. It reports what it found (or why it didn't) and updates the
  IP field automatically on a match.
- New backend endpoints: `POST /api/inverter/discover/:brand` (manual trigger) and
  `GET /api/inverter/discovery-status/:brand` (last scan result, consecutive-failure count).
- Honesty note: a device is only ever treated as a match if it answers the real Solarman/LuxPower
  protocol handshake using the configured serial number - a port merely being open isn't enough
  (verified against a decoy service that has the port open but a different serial - correctly
  rejected in testing, see below).
- Along the way, found and fixed a real latent bug in the existing connection code
  (`readSolarmanRegisters`/`readLuxpowerRegisters`, used by every poll, not just discovery): if
  the remote side closed the connection without sending a complete response (which is exactly how
  a real dongle behaves when a request arrives addressed to someone else's serial number), the
  read would hang forever instead of failing with a timeout, because Node's idle-timeout doesn't
  reliably re-fire once it's already seen the other side close the connection. Fixed by resolving
  with a clear error as soon as the connection closes with no complete response in hand, rather
  than relying solely on the idle timer.
- Verified end-to-end against synthetic fake-dongle TCP servers on loopback addresses standing in
  for a real Deye dongle that "moved" to a new IP, plus a decoy service with the right port open
  but the wrong serial number - confirmed the scan finds the real one, ignores the decoy, and
  (before the fix above) would otherwise have hung on the decoy indefinitely.

## 0.4.0 - 2026-12-10

Two independent additions: direct support for Sunsynk and LuxPower inverters alongside Deye
(selectable, switchable any time), and three selectable UI looks across the whole app.

### Multi-brand inverter support
- Added a brand selector (Deye / Sunsynk / LuxPower) to the connection card - each brand
  remembers its own IP/serials/port independently, so switching back doesn't lose what was
  already entered for the others. The connection card itself moved from "setup-only" to also
  living permanently in Settings > System, so the active dongle can be changed any time, not
  just once during first-run setup.
- **Sunsynk**: reuses the same Solarman V5 + Modbus client and register map already built for
  Deye, since Sunsynk inverters are Deye-manufactured hardware (confirmed via multiple
  independent sources, including the maintainer of the `kellerza/sunsynk` library). This only
  works if your unit has a Solarman-branded WiFi logger (often model LSW-3) - Sunsynk also sells
  units with an "E-Linter" logger, which community research only confirms as cloud-connected,
  not reachable directly over WiFi. Check the sticker on your actual dongle before relying on
  this; the UI and README both flag this explicitly.
- **LuxPower**: a new client for LuxPower's own TCP protocol (port 8000, not Solarman), built
  from community reverse-engineering (`celsworth/lxp-bridge`'s wiki and `jefflaplante/lux`'s
  protocol docs) rather than an official spec like Deye's - meaningfully less certain, and
  flagged as such in the UI. One source document flagged its own read-request frame-length
  calculation as internally inconsistent; this add-on resolves it using the explicit
  field-by-field offset table rather than the stated formula, but that choice is unconfirmed
  against real hardware. Polls every ~30 seconds (not Deye/Sunsynk's ~15s) because of community
  reports that polling a LuxPower dongle faster than ~20s can crash it.
- Backend config storage migrated from the Deye-only `/data/deye-connection.json` to a
  multi-brand `/data/inverter-connections.json`, with a one-time automatic migration on first
  startup so an already-entered Deye connection (from v0.2.0/v0.3.0) is carried over, never lost.
- New REST endpoints replace the old Deye-only ones: `GET/POST /api/inverter/brand`,
  `GET/POST /api/inverter/config/:brand`, `POST /api/inverter/test-connection/:brand`,
  `POST /api/inverter/calibrate-battery-sign/:brand` (Deye/Sunsynk only - LuxPower reports
  charge/discharge as two separate already-signed registers, so it doesn't need this step),
  `GET /api/inverter/live`.
- The Home Assistant entities this add-on publishes stay under the same `sensor.deye_solar_*`
  names regardless of which brand is actually active - that's this add-on's own stable identity
  in Home Assistant, not the inverter brand's, so switching brands never breaks a dashboard or
  automation already pointed at these entities.
- Verified end-to-end against synthetic fake-dongle TCP servers standing in for a real Deye
  and a real LuxPower unit (no real hardware of any of the three brands is available here to
  test against) - confirmed the real frame-building/parsing code round-trips correctly address
  by address, and that a connection failure (e.g. wrong IP) fails cleanly with a clear error
  rather than crashing the add-on.

### Three selectable UI looks
- Added "Appearance" to Settings > System: three distinct looks (Instrument Panel, Power Flow,
  Daylight) shown to the user as screenshots before building, now all three fully built and
  switchable at any time (not just a preview) - replaces the old plain light/dark toggle, which
  is migrated automatically (previous "light" maps to Daylight, "dark" to Instrument Panel) so
  no one's existing preference is silently reset.
  - **Instrument Panel**: refined dark tiles (closest to the original look).
  - **Power Flow**: darker, glassy, mission-control feel - a gradient ring shows battery state
    of charge as the Overview hero, with the other figures in translucent glass chips below.
  - **Daylight**: light, minimal, editorial - a thin outlined dial instead of a filled ring, and
    a plain divided list instead of boxed tiles for the rest of the Overview numbers.
- The header's quick-toggle button now cycles all three looks (was light/dark only), with an
  icon reflecting the current one.
- The color change applies everywhere (every tab), since the whole app already read its colors
  from one shared token set; the hero-layout change (ring/dial vs tiles) is Overview-only.

## 0.3.0 - 2026-12-10

Added a Warranty records feature: a place to store receipts and serial numbers for the
inverter, battery, panels and dongle, so a warranty claim doesn't depend on finding a paper
receipt or an old email years later.

- New "Warranty" tab with a form to add records: category (Inverter / Battery / Panels /
  Dongle-logger / Other), name, serial number, purchase date, seller/reseller, free-text notes,
  and an optional receipt photo (JPG/PNG/HEIC/WebP) or PDF upload.
- Records and uploaded files are stored server-side (`/data/warranty-items.json` +
  `/data/warranty-files/`), not in browser storage - they survive add-on restarts/updates the
  same way the rest of this app's historical data does, and aren't lost if whichever phone took
  the photo is lost or replaced.
- Added backend endpoints: `GET/POST /api/warranty/items`, `PUT/DELETE /api/warranty/items/:id`,
  `GET /api/warranty/files/:storedName`. Uploaded files are stored under a generated filename
  (never the browser-supplied name) and served back with `path.basename()` guarding against
  path traversal; only a small allowlist of receipt-like file types is accepted.
- Raised the backend's JSON body size limit (100kb -> 20MB) to accommodate base64-encoded
  receipt photos in the request body, rather than adding a separate multipart upload dependency.
- Each record can be edited or deleted, and its file replaced or removed independently of the
  rest of the record.
- Verified end-to-end with a local server + real browser test: create (with and without a
  file), list, edit, file view/download, remove-file, delete, and a path-traversal attempt on
  the file-serving endpoint (correctly rejected).

## 0.2.0 - 2026-12-10

Direct dongle connection: this add-on now speaks to the Deye dongle itself
over WiFi, instead of requiring a separate Deye/Solarman HA integration
installed and configured first. Addresses feedback that setup should be
"pretty easy self guided" - enter the dongle's IP and logger serial, and go.

- Added a Solarman V5 + Modbus RTU client directly in the backend
  (`server/server.cjs`), using Node's `net` module over TCP port 8899:
  frame building/parsing (including the known Deye "double CRC" quirk),
  Modbus RTU read-holding-registers requests, and standard Modbus CRC16.
  Protocol details were verified against pysolarmanv5's own documentation;
  register addresses against a Deye-specific Modbus RTU protocol document
  that explicitly confirms generation codes 1=SG01/2=SG02, matching the
  SUN-12K-SG02LP1-EU-AM3 - not a generic or Sungrow document (an earlier,
  wrong document was caught and discarded during research, same as v0.1.0).
- Added register decoding for battery SOC/temperature/charge-discharge
  power, PV1-4 power/voltage/current, PV/load/grid daily & total energy,
  and raw warning/fault words - each tagged internally with a confidence
  level (high/medium/low) matching how explicit the source document was
  about that register's scaling or sign.
- Added a battery charge/discharge sign calibration step in the setup UI,
  since the source document didn't state that sign convention - the user
  confirms it against what's actually happening on their system rather
  than it being assumed.
- Added new REST endpoints: `GET/POST /api/deye/config` (dongle IP, port,
  logger serial, slave ID, configured flag), `POST /api/deye/test-connection`
  (one-shot raw+decoded read for setup diagnostics),
  `POST /api/deye/calibrate-battery-sign`, `GET /api/deye/live` (last poll
  snapshot).
- Added a 15-second poll loop that, once the user confirms a working test
  connection, reads the dongle and publishes its own Home Assistant
  entities (`sensor.deye_solar_*`) via the Supervisor API - fully
  self-owned naming, so (unlike the ha-solarman entity-name guessing in
  v0.1.0) auto-filling the rest of the dashboard's entity config from these
  is a confident mapping, not a guess.
- Reworked the setup UI: the primary card is now "Connect to your Deye
  dongle" (IP + serial, advanced port/slave-ID fields, Test Connection with
  a live raw/decoded sanity-check display, the sign-calibration step, and
  "Use this connection" to finish). The old manual HA-entity-mapping flow
  (for anyone who'd rather keep using ha-solarman or
  home_assistant_solarman) is kept as a collapsed fallback behind a
  "Already have this on Home Assistant through a different integration?"
  link, unchanged otherwise.
- Updated README to describe the direct-connection setup flow and to
  honestly flag that none of this has been tested against real Deye
  hardware yet.

### Known gaps
- Not yet tested against real Deye hardware - there's no hardware
  available here to test on. The connection test's raw/decoded diagnostics
  exist specifically so the first real-world attempt surfaces problems
  clearly instead of silently producing wrong numbers.
- Grid import/export instantaneous power and a "grid connected" indicator
  aren't published by the direct connection (the one combined grid-power
  register found has an unconfirmed sign convention) - grid-loss
  notifications and the grid-connected badge don't work via the direct
  connection yet. The manual HA-entity-mapping fallback can still supply
  these if your existing integration provides them.
- Per-string "energy today" isn't separately available from the register
  map found - PV1/PV2/PV3 publish live power only, not individual daily
  totals (total PV energy today is still published).
- Fault/warning words are read and exposed raw (so at least you can see
  that something is flagged) but not decoded into human-readable messages -
  no bit-meaning table was available in the source documentation.

## 0.1.0 - 2026-12-10

Initial release. New standalone add-on (slug `deye_solar`), built off the
Power Dashboard Beta codebase, for use alongside the existing LuxPower
Solar/Power Dashboard install - not a replacement for it, and does not
modify or read that install's data.

- Renamed/rebranded throughout: "Deye Solar", slug `deye_solar`, own
  ingress port (internal 8099, external 8310 - check for conflicts with
  other installed add-ons and change if needed).
- Added a third PV/MPPT input (PV3) end to end: HA entity config field,
  live dashboard display, per-MPPT clipping check, daily-energy capture
  and historical tracking, and the flow diagram - to match the Deye
  SUN-12K-SG02LP1-EU-AM3's 3 MPPT trackers (Luxpower only had 2 PV
  strings on 1 MPPT).
- Default per-MPPT clipping threshold raised from 3,200W (Luxpower's
  verified single-MPPT ceiling) to 6,400W (the Deye SUN-12K-SG02LP1-EU-AM3's
  verified per-MPPT ceiling, from its nameplate/datasheet).
- Default rated inverter power changed from 5kW to 12kW.
- Default HA entity-prefix guess changed to `deye_inverter`; the
  "Auto-fill" convenience button and its underlying suffix guesses are
  explicitly flagged in the UI and code as unverified for Deye/Solarman
  (unlike the Luxpower suffixes, which were confirmed against a real
  install's entity dump) - the searchable per-field picker is the
  reliable path and now opens by default.
- Cleared the default asset log (previously seeded with the Luxpower
  system's real purchase history, which doesn't apply here) - starts
  empty until real Deye purchase/install data exists.
- Softened UI copy that assumed a Luxpower-only workflow (the XLS/CSV
  workbook importer, the HA setup card, and related help text) to be
  honest about what's actually confirmed for Deye vs carried over
  untested from the Luxpower build.
- Everything else (ROI/payback, hourly usage auto-sampling, grid-reliance
  & reserve, battery cycle/health tracking, automation rules engine,
  grid-loss notifications, EskomSePush, weather) carried over unchanged
  from the proven Power Dashboard Beta base.

### Known gaps
- No Deye-specific fault/warning code table yet.
- This add-on reads HA entities only; it does not itself speak
  Modbus/Solarman to the dongle. Requires a separate Deye/Solarman HA
  integration (e.g. davidrapan/ha-solarman) already installed and
  configured - see README.
