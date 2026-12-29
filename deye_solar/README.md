![Palsoft](brand/palsoft-wordmark-light.png)

# Deye Solar

*Deye Solar, by Palsoft.* A step-by-step setup walkthrough with screenshots
is in [SETUP.md](SETUP.md).

A dashboard and automation add-on for a Deye, Sunsynk, or LuxPower hybrid
inverter - pick the brand that matches your hardware, or switch any time if
it changes. Built off the same proven base as Power Dashboard / Solar,
originally extended for Deye's 3-MPPT setup (vs Luxpower's 1-MPPT/2-string).

Runs as a **completely separate add-on** (own slug `deye_solar`, own data
folder, own port) - installing this never touches your existing LuxPower
Solar/Power Dashboard install or its historical data. Run both side by side
for as long as you need during the changeover.

## Bringing in history from Power Dashboard / Solar

If you've been running the older Power Dashboard (or "Solar") add-on, the **"Import from Power
Dashboard / Solar"** card (Generation & Forecast tab) brings its history into this add-on. Since
the two run as separate, isolated add-ons even on the same Home Assistant instance, this works by
uploading a copy of the old add-on's `storage.json` file (grab it via the File editor, Samba, or
Terminal/SSH add-on - whichever you have set up - from that add-on's own data folder), rather than
any live connection between them. It shows exactly what it found - generation log, monthly totals,
battery cycle log, usage profile, equipment log, and your ROI/system/array settings - with
before/after numbers, before anything is touched; nothing merges in silently.

It also accepts a full backup-export bundle (the `{exportedAt, files: {...}}` shape Power
Dashboard/Solar's own "Export backup" produces), not just a bare `storage.json` - same preview,
same nothing-overwritten-silently behaviour, just more to show: a **daily capture log** row
(merged in by date, existing days always win on a clash) when the backup has one, and a **legacy
data** row listing anything else the backup contains that this add-on has no matching feature for
yet (per-appliance energy history, voltage/PV sample logs, the old spike/notification log, and
similar) - checked by default to archive verbatim under this add-on's own data folder rather than
being silently dropped, so it's kept even before there's somewhere for it to go.

## Warranty records

The **Warranty** tab is a place to keep receipts and serial numbers for your
inverter, battery, panels and dongle - so a future warranty claim doesn't
depend on finding a paper receipt or an old email. For each item, record a
name, serial number, purchase date, seller/reseller and any notes (e.g. a
warranty registration reference or COC number), and optionally attach a
photo or PDF of the receipt. Everything is stored server-side under this
add-on's own data folder, the same way the rest of its historical data is -
it survives add-on restarts and updates, and isn't tied to whichever phone
took the photo.

## Backup & restore

The **System** tab has "Export backup" and "Restore from backup" buttons, matching the pair
from Power Dashboard/Solar v1.18.1. Export downloads one zip of everything this add-on stores
under its own data folder - generation history, settings, the warranty log and its receipt
files, inverter connection config, and cache files - not just `storage.json`. Restore reads
that zip back in.

Restoring only adds or overwrites the files the backup contains; it never deletes a file that's
here but missing from the backup, so loading an older or partial backup can't quietly lose
something newer. It also always saves its own safety zip of what's here right now before
changing anything (kept as the 5 most recent, under this add-on's data folder in
`_pre_restore_backups/`), and needs a confirmation click since it replaces data. After a
restore, restart the add-on (Settings → Add-ons → Deye Solar → Restart) - some of what changed
is only read into memory on startup.

If what you have is a single `.json` file instead of a zip - the shape Power Dashboard/Solar
v1.18.1's own "export backup" button produces - drop that on "Restore from backup" too. It's
detected automatically and handled by the same safe importer as "Bringing in history from Power
Dashboard / Solar" above (recognised fields only, nothing overwritten blindly, a preview before
anything's applied) rather than the full-folder zip restore, with the screen switching to that
tab for you so you can review it.

## Remote access

**Settings > Remote access** can open a read-only view of this system to outside the home
network, through a [Tailscale](https://tailscale.com) Funnel URL pointed at this add-on - no VPN,
no port-forwarding, and nobody viewing it needs a Tailscale account or app, just a password and a
6-digit authenticator-app code you set up for them (TOTP - Google Authenticator, Authy, etc.),
with an optional Face ID/Touch ID/Windows Hello unlock afterwards on whichever device they set
that up from. Sessions last 30 days.

Local access - this Settings page and everything else in the add-on, reached from inside the
home network or Home Assistant's own ingress - is completely unaffected and stays exactly as open
as it's always been. Remote access only ever governs the one `/remote` URL, which is its own
small, dependency-free page (not the full Settings UI) showing live battery/solar/load numbers
and today's energy totals - nothing editable, no settings, no controls. See
[SETUP.md](SETUP.md#seeing-it-from-outside-the-house) for the full walkthrough with screenshots,
including the Tailscale Funnel side.

Honestly: Face ID/Touch ID/Windows Hello (WebAuthn) was verified end-to-end against a simulated
platform authenticator (Chromium's own virtual-authenticator support), not real biometric
hardware, since this add-on has no way to test against an actual device here - the registration
and login ceremonies themselves use the standard `@simplewebauthn/server` library rather than
anything hand-rolled, so this should carry over to a real device's Face ID/Touch ID/Windows Hello
without surprises, but it's worth trying once on your own device after setup.

## Setup: connects to your dongle directly - no other integration needed

This add-on talks to the dongle itself over WiFi - you do **not** need to
install a separate HACS integration first. It supports three brands and
remembers each one's connection details independently, so you can switch
without re-entering the others later.

1. Open this add-on. The connection card ("Connect to your inverter") shows
   on the Overview tab during first-run setup, and permanently afterwards
   under **Settings (System tab) > Inverter connection** - so you can switch
   brands or reconfigure the active one at any time, not just once.
2. Pick your brand: **Deye**, **Sunsynk**, or **LuxPower**.
   - **Deye** and **Sunsynk** both speak the Solarman V5 + Modbus RTU
     protocol (TCP port 8899) and need the dongle's **IP address** and
     **logger serial number** (both on a sticker on the dongle, or its own
     WiFi config page). Sunsynk only works this way if your unit has a
     **Solarman-branded WiFi logger** (often model LSW-3) - Sunsynk also
     ships units with an "E-Linter" logger, which is cloud-connected only as
     far as community research could confirm, not reachable directly over
     WiFi. Check your actual dongle's sticker before relying on this.
   - **LuxPower** speaks its own protocol (TCP port 8000) and needs the
     dongle's **IP address**, its own **datalog serial number**, and the
     **inverter serial number** (all on stickers on the dongle/inverter).
3. Click **"Test connection"**. It shows the raw numbers it read back
   (battery SOC, PV1/2/3 power, load power) so you can eyeball whether they
   look plausible before saving anything.
4. For Deye/Sunsynk only: if asked, confirm whether the battery-power number
   shown means "charging" or "discharging" right now - the protocol
   documentation didn't state that sign convention outright, so this
   one-time check calibrates it against what's actually happening on your
   system rather than assuming. LuxPower doesn't need this step - its
   protocol reports charge and discharge as two separate registers already.
5. Click **"Use this connection"**. This add-on then polls the dongle (every
   15 seconds for Deye/Sunsynk, every ~30 seconds for LuxPower - see
   "Honestly" below) and publishes its own Home Assistant entities
   (`sensor.deye_solar_*`, regardless of which brand is actually active),
   which the rest of the dashboard (ROI calculator, daily tracker,
   automation rules, etc.) reads the same way it would read any other
   integration's entities.

### If your router reassigns the dongle's IP

If the dongle's IP changes later (a DHCP lease renewal, a router reboot or a
new router), this add-on doesn't just keep failing against the old address.
After 3 consecutive failed polls, it scans the rest of your local network for
a device that answers using the same serial number already on file, and
updates the stored IP automatically if it finds one - no manual re-entry
needed. This is rate-limited to once every 5 minutes.

You don't have to wait for that: a **"Rediscover now"** button next to "Test
connection" (Settings > System > Inverter connection) runs the same scan on
demand - useful right after you've changed routers. It only ever treats a
device as a match if it answers the real protocol handshake using your
configured serial number, not just because something is listening on the
right port. If the configured port has been changed away from this brand's
normal default (8899 for Deye/Sunsynk, 8000 for LuxPower), both the automatic
and manual rescan also check the dongle's default port - at the same IP
first, before scanning the rest of the network - and fix that too if it's
the actual problem.

If the scan comes back with no match, it doesn't just say so - it lists
every address on your network that had the right port open but didn't
answer as a match, along with a plain-English guess at why (silently
rejected - likely the real dongle answering to a different serial;
answered but not this protocol at all - likely an unrelated device; and so
on), so there's something concrete to go check by hand (your router's
connected-devices list, or opening that address directly in a browser -
several of these logger sticks host a small built-in config page).

### When "Test connection" fails

The error message comes with a short list of concrete things to check,
specific to what actually went wrong - a refused connection, a timeout, a
reset mid-reply, or no route to the address at all each get different
suggestions. A connection that's refused outright is usually a port problem,
not a flaky network: these dongles listen on one fixed port set by their own
firmware (not something this app's "port" field can change on the dongle's
side), so if that's been edited away from the brand's default, this app
actively checks whether the default port answers correctly on the same
address and offers a one-click "Switch to port X and test again" when it
does. A likely-transient failure (a timeout, or a connection dropped
mid-reply) is retried automatically once before being reported, in case it
was just a dropped packet.

### Bluetooth, as an alternative to WiFi (Deye/Sunsynk only)

Deye and Sunsynk dongles also talk over Bluetooth Low Energy - the same way
the Deye phone app does. A **"Connect over" WiFi/Bluetooth/Deye Cloud/Link2**
toggle in Settings (next to the brand picker) switches between them at any
time.
Bluetooth needs no IP address - it finds the dongle by its own logger serial
number (which is also its advertised Bluetooth name) every time it connects,
so there's nothing to go stale the way a WiFi IP can, and the WiFi-only
rediscovery scan above is hidden while it's active since there's no IP
involved. "Test connection" also reports how long the read took, so you can
compare WiFi vs Bluetooth speed for your own setup rather than guessing which
is faster.

Two things worth knowing before you switch: the dongle only accepts **one**
Bluetooth connection at a time, so this can't run alongside the Deye phone
app or another Bluetooth integration while it's active - and this needs the
add-on's new Bluetooth permission, which only takes effect after it's
reinstalled or restarted once following an update that adds it (Settings
explains this inline too).

**Already running a separate HA integration for your inverter** (e.g.
davidrapan/ha-solarman, StephanJoubert/home_assistant_solarman, or
Luxpower's own)? You don't need it anymore, but you can still use it instead
of the direct connection - there's a link under the main setup card
("Already have this on Home Assistant through a different integration?")
that reveals the older manual entity-mapping flow, with its own searchable
fields and an "Auto-fill" guess button (flagged as unconfirmed, since
entity names depend on your own integration's parameter file/naming).

### Deye Cloud, when the dongle won't answer locally at all (Deye/Sunsynk only)

Some dongles never answer on the local network no matter what's configured here -
not a port problem or a stale IP, just a dongle/firmware that doesn't expose a local
connection at all (older WiFi loggers in particular). For that case, the third
**"Connect over"** option, **Deye Cloud**, talks to Deye's own cloud servers instead
of the dongle directly - the same link the Deye phone app's cloud view uses.

To use it, you need a free developer account:

1. Register at [developer.deyecloud.com](https://developer.deyecloud.com) (separate
   from, and quicker than, the older email-and-wait process for Solarman's full
   Business API - this is a self-service signup).
2. Create an app there to get an **AppID** and **AppSecret**.
3. In this add-on's Settings, under **Connect over > Deye Cloud**, enter that AppID/
   AppSecret, the email/password you log into the Deye Cloud app with, and the
   inverter or logger's device serial number.
4. Click "Test connection" - it logs in, fetches the latest reading, and shows it
   the same way WiFi/Bluetooth do.

Worth knowing before you switch:

- **This is not realtime.** The dongle itself uploads to Deye's cloud only every
  few minutes (typically 3-5) - that cadence is set by the dongle's own firmware,
  not anything this app controls. Deye support (cloudservice@deye.com) can
  sometimes speed up a specific device on request, but there's no way to make it
  instant from this end.
- The login session is cached and reused automatically, and renews itself on
  expiry - you only need to re-enter your email/password or AppID/AppSecret if one
  of them actually changes.
- Once saved, the password/AppSecret/login token are never shown back - Settings
  only reports whether each is set, not the value.
- Rediscovery ("Rediscover now") and the IP-address field don't apply here (same as
  Bluetooth) - there's no local IP to search for.
- Deye Cloud's exact field names for a given account/device couldn't be verified
  ahead of building this (no live account available to test against). Recognised
  fields map onto the normal dashboard cards; anything returned under a name this
  app doesn't recognise yet is kept and shown as-is in a "Cloud data (unmapped)"
  panel on the Test connection result, rather than being dropped or guessed into
  the wrong card - if you see fields there, that's worth sharing so the mapping can
  be corrected.

### Link2, a faster local connection alongside WiFi (Deye/Sunsynk only)

Some loggers expose a *second*, independent local service alongside the
WiFi/Solarman connection this add-on has always used (port 8899, "Link1") -
plain, standard Modbus TCP, usually on port 502, labelled **Link2** on the
logger's own Network Settings page. The fourth **"Connect over"** option,
**Link2**, talks to that service directly.

To use it:

1. Connect to the logger's own setup WiFi hotspot or its IP in a browser (the
   same way as the WiFi method above) and look in its Network Settings for a
   Link2 or "Modbus TCP" toggle - the exact wording varies by firmware, and
   older firmware doesn't offer it at all (the fix there is a firmware
   update from Deye support, not a setting in this add-on).
2. Once it's switched on, in this add-on's Settings choose **Connect over >
   Link2**. It shares the same IP address and logger serial number as WiFi
   above (same physical dongle, just a second port) - only the port itself
   (502 by default) is a separate field, under "Advanced".
3. Click "Test connection".

Worth knowing before you switch:

- Link2 can run **alongside** WiFi/Link1 and Deye Cloud on the same dongle -
  switching this add-on's toggle to Link2 only changes which one *this
  add-on* polls, it doesn't turn anything off on the dongle itself.
- Same register map as WiFi/Bluetooth (confirmed by community reports of the
  same Solarman integration profile working unchanged against port 502 and
  port 8899), so decoded readings should match exactly - only the wire
  framing is different (a standard Modbus TCP header instead of the
  Solarman-proprietary envelope WiFi uses).
- **Rediscovery ("Rediscover now") isn't available for Link2.** Plain Modbus
  TCP carries no serial number anywhere in its own wire format, so there's
  no way to confirm a device found while scanning the network is actually
  this dongle rather than some other Modbus device nearby. If the IP
  changes, switch to WiFi temporarily (same dongle, same IP) and use
  "Rediscover now" there, then switch back to Link2 - it picks up the
  corrected IP automatically since the two share that field.

## Honestly, about the direct connections

**Deye**: the Solarman V5 frame format and register map were verified
against published Deye/Solarman protocol documentation (not against a
Sungrow or other vendor's document - that mix-up was caught and discarded
during research). **Sunsynk** reuses that same client, since Sunsynk units
are Deye-manufactured hardware (confirmed via multiple independent sources)
- but only when the unit has the Solarman-branded logger, not the E-Linter
one (see above). **LuxPower** is built from community reverse-engineering
(`celsworth/lxp-bridge`'s wiki, `jefflaplante/lux`'s protocol docs) rather
than an official spec - meaningfully less certain than the other two. One of
those source documents flagged its own read-request frame-length calculation
as internally inconsistent; this add-on resolves it using the explicit
field-by-field offset table rather than the stated formula, which is itself
an unconfirmed choice. There are also community reports that polling a
LuxPower dongle faster than ~20 seconds can crash it, which is why LuxPower
polls slower (~30s) than Deye/Sunsynk (~15s).

**Link2** uses plain Modbus TCP - a standard, public protocol (not a
Deye/Solarman-proprietary one like the WiFi envelope above), cross-checked
against multiple independent Modbus TCP client library docs rather than a
single source, and verified end-to-end against a hand-built test server
(a normal read, a Modbus exception response, and a truncated frame) before
trusting it. The register map it reads is the same one WiFi/Bluetooth
already use, reused on the strength of community reports that the same
integration profile works unchanged on both ports - not independently
re-verified against Deye's own documentation for port 502 specifically.

**None of the three has been tested against real hardware** - there's no
exactly why "Test connection" shows you raw numbers before anything is
saved, and why a few registers per brand (Deye/Sunsynk's battery voltage
scaling and charge/discharge sign before calibration; LuxPower's PV-string
voltage registers, whose source document itself flagged a labeling
ambiguity) are treated as lower-confidence and kept out of the main
dashboard cards until confirmed. If the first real connection throws an
error, that error message is meant to be specific enough to debug from
(wrong IP, wrong serial, timeout, unexpected response, etc.) rather than a
generic failure.

## Three UI looks

Settings (System tab) is now a collapsible accordion - one section open at a
time, so switching between Appearance, Inverter connection, the connection
guide, and the rest doesn't mean scrolling past everything else. Open
**Appearance** to pick between three full visual looks, switchable any time -
the color change applies across every tab, and the Overview tab's hero
treatment (battery state of charge) changes with it:

- **Instrument Panel** - dark tiles, teal/amber/coral accents. Closest to
  the original look.
- **Power Flow** - darker, glassier, mission-control feel. A gradient ring
  shows battery state of charge as the Overview hero, with the rest of the
  headline numbers in translucent glass chips below it.
- **Daylight** - light, minimal, editorial. A thin outlined dial instead of
  a filled ring, and a plain divided list instead of boxed tiles for the
  rest of the Overview numbers.

The header's quick-toggle button (top right) cycles through all three. A
previous plain light/dark preference is migrated automatically the first
time this version runs (light -> Daylight, dark -> Instrument Panel) rather
than silently reset.

## What's carried over from the Luxpower build

Everything: the ROI/payback calculator, daily-capture historical tracker
(now watching PV1/PV2/PV3 instead of just PV1/PV2), hourly usage
auto-sampling, grid-reliance & reserve estimate, battery cycle/health
tracking, automation rules engine, grid-loss notifications, EskomSePush
load-shedding integration, and weather forecast/current-conditions cards.

## What's different for Deye

- A third PV/MPPT input (PV3) throughout - live display, daily-energy
  tracking, and clipping warnings.
- Default per-MPPT clipping threshold raised to **6,400W** (the Deye
  SUN-12K-SG02LP1-EU-AM3's verified per-MPPT ceiling) instead of
  Luxpower's 3,200W single-MPPT figure. Change it in System Settings if
  your exact model differs.
- Default rated inverter power set to **12kW**.
- The asset log starts **empty** - the Luxpower build's default entries
  described that system's actual purchase history, which doesn't belong
  here; add your own once the Deye unit is actually bought and installed
  (as of this build, that purchase is still pending the seller's
  warranty-transfer confirmation).
- The Luxpower-style XLS/CSV workbook import is still here (untouched
  parser), but it was built against Luxpower's export column layout -
  it's not confirmed to match whatever Deye's monitoring portal exports.
  Try it; trust the live data over it if they ever disagree.

## Known gaps in this version

- Not yet tested against real Deye, Sunsynk, or LuxPower hardware (see
  "Honestly" above) - the diagnostics in "Test connection" are there to
  make that first real test safe and debuggable, for all three.
- No fault/warning code table for any of the three brands yet. Raw
  warning/fault register values are read and exposed (so you can at least
  see *that* something's flagged), but not decoded into human-readable
  messages - no bit-meaning table was available in any source documentation.
- **Deye/Sunsynk**: grid import/export instantaneous power and the "grid
  connected" indicator aren't exposed by the direct connection yet (the one
  combined grid-power register found has an unconfirmed sign convention, so
  it's left out of the main dashboard rather than guessed at). Grid-loss
  notifications and the Luxpower-style grid-connected badge won't work via
  the direct connection for these two brands until that's resolved.
  **LuxPower** does expose grid import/export power directly (its own
  separate registers), kept diagnostic-only pending real-world confirmation.
  The manual HA-entity-mapping fallback can still supply these if your
  existing integration provides them.
- **Deye/Sunsynk Bluetooth**: the register addresses it reads were
  community-verified against a different exact Deye model than the one the
  WiFi path's own source documentation covers (same underlying Modbus
  interface either way, so expected to carry over - flagged rather than
  assumed). Also not yet tested against real hardware over Bluetooth
  specifically, separately from the WiFi path above. And since the dongle
  only accepts one Bluetooth connection at a time, it can't be active
  alongside the Deye phone app or another Bluetooth integration.
- Per-string "energy today" (as opposed to total PV energy today) isn't
  separately available from any of the three brands' register maps found,
  so PV1/PV2/PV3 show live power only, not individual daily totals.
- **Deye Cloud**: not yet tested against a real Deye Cloud account (no
  live account was available while building this) - the exact field names
  a real account returns couldn't be confirmed ahead of time, so anything
  unrecognised is surfaced raw in a "Cloud data (unmapped)" panel rather
  than guessed into the wrong dashboard card (see "Deye Cloud" above).
  The request path (login, then fetch latest reading, including
  automatic re-login on an expired session) was verified end-to-end
  against the real code with a stand-in for Deye's servers, since this
  sandbox can't reach the real deyecloud.com to test against directly.
- **Deye/Sunsynk Link2**: the wire framing (Modbus TCP's MBAP header) was
  verified end-to-end against a hand-built test server, including a Modbus
  exception response and a truncated frame - but the register map itself is
  reused from the WiFi path on the strength of community reports, not
  independently re-verified against Deye's own documentation for port 502,
  and like the other three connection methods, not yet tested against real
  hardware. "Rediscover now" is unavailable for Link2 (see "Link2" above).
- **Remote access**: Face ID/Touch ID/Windows Hello was verified against a simulated platform
  authenticator rather than real biometric hardware (see "Remote access" above) - try it once on
  your own device after setup. Importing Deye Cloud's own historical export (as opposed to the
  live Deye Cloud *connection* method, which is covered separately above) is planned but not
  built yet - still waiting on a sample export to build the importer against.
- The per-MPPT clipping threshold, inverter rating, and entity suffix
  guesses described above are the best verified figures available for the
  SUN-12K-SG02LP1-EU-AM3 at build time - double-check against your unit's
  actual nameplate/datasheet if you end up with a different model or brand.
- LuxPower's registers 1-3 (PV string voltages) are kept diagnostic-only -
  the source document itself flags register 2's label as self-contradictory
  ("listed as String 1 but the key implies PV string 2").
- The IP auto-rediscovery scan (see above) assumes your dongle stays on the
  same /24 network it was last seen on - true for the overwhelming majority
  of home routers, since a DHCP lease renewal changes the host part of an
  address, never the network part. It won't find the dongle if it moves to
  a genuinely different subnet (e.g. a new router with a different LAN
  range) - re-enter the IP manually once in that case, and rediscovery
  takes over again from there. It also can't cross VLANs/subnets by design,
  same reasoning.
