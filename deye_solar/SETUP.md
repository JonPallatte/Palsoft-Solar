![Palsoft](brand/palsoft-wordmark-light.png)

# Setting up Deye Solar

A walkthrough of first-run setup, with screenshots of what you'll actually
see. For everything this add-on does once it's running, see
[README.md](README.md) - this page is just the "get it talking to my
inverter" part.

## 1. Install the add-on

Add this repository to Home Assistant's add-on store the normal way, then
install and start **Deye Solar**. It runs as its own add-on - own slug, own
data folder, own port - so it never touches an existing Power Dashboard or
Solar install if you're running one of those too.

## 2. Open it and pick your brand

On first run, the Overview tab leads with a **"Connect to your inverter"**
card. Pick **Deye**, **Sunsynk**, or **LuxPower** - whichever matches your
hardware:

![The first-run Overview tab, with the inverter connection card and brand selector](docs/screenshots/overview-first-run.png)

- **Deye** and **Sunsynk** both need the dongle's **IP address** and its
  **logger serial number** - both are printed on a sticker on the dongle
  itself, or visible on the dongle's own WiFi setup page.
- **LuxPower** needs the dongle's **IP address**, its **datalog serial
  number**, and the **inverter serial number** (also on stickers).

This card also lives permanently under **Settings (the System tab) >
Inverter connection**, so you can come back and switch brands or
reconfigure later - it's not a one-time-only screen:

![Settings > System, showing the inverter connection card with brand tabs, the "Connect over" toggle (WiFi/Bluetooth/Deye Cloud/Link2), and the Link2 fields it reveals](docs/screenshots/settings-connection.png)

Settings itself is a collapsible accordion - one section open at a time, so the page stays scannable even with this many cards (there's a full connection-method walkthrough under **Dongle connection guide** if you want more detail on WiFi vs Bluetooth vs Deye Cloud vs Link2 before picking one):

![Settings > System's full accordion, collapsed to show every section's title and icon](docs/screenshots/settings-accordion.png)

## 3. Test before saving anything

Click **Test connection**. It reads live values straight from the dongle
and shows the raw numbers back to you (battery SOC, PV power, load power)
*before* anything is saved - so a wrong IP, wrong serial, or wiring problem
shows up immediately as an obviously-wrong number, not as a silent failure
three steps later.

## 4. Confirm the battery-power sign (Deye/Sunsynk only)

If asked, confirm whether the battery-power number you're seeing means
"charging" or "discharging" right now. The protocol documentation doesn't
state this sign convention outright, so this one-time check calibrates it
against what's actually happening on your system. LuxPower doesn't need
this - its protocol reports charge and discharge as two separate registers
already.

## 5. Save, and you're live

Click **Use this connection**. From here, Deye Solar polls the dongle on
its own (every 15 seconds for Deye/Sunsynk, ~30 seconds for LuxPower) and
publishes Home Assistant entities under `sensor.deye_solar_*` - the rest of
the dashboard (ROI calculator, daily tracker, automation rules, and so on)
just reads those like it would read any other integration's entities.

## If your router reassigns the dongle's IP later

You don't have to do anything - after a few failed polls in a row, Deye
Solar scans your local network for a device answering with the same serial
number already on file, and updates the stored IP automatically. The
**"Rediscover now"** button (visible in the screenshot above) runs that
same scan on demand, for right after you've changed routers rather than
waiting on it.

## Seeing it from outside the house

**Settings > Remote access** turns on a read-only view reachable from
outside your home network, through a [Tailscale](https://tailscale.com)
Funnel URL - no VPN or port-forwarding, and nobody needs a Tailscale
account to open the link, just the password + authenticator-app code (and
optionally Face ID/Touch ID/Windows Hello afterwards) you set up for them
here:

![Settings > Remote access, open to show the explanation, a pending person, and the QR/secret panel for setting up their authenticator app](docs/screenshots/settings-remote-access.png)

Add a person with a name and password, scan the QR (or enter the key by
hand) in any authenticator app (Google Authenticator, Authy, etc.), and
confirm with the 6-digit code it shows. Once confirmed they're ready to
sign in - the same panel lists everyone who's set up, who's still pending,
and lets you sign out a session or remove someone entirely:

![Settings > Remote access after confirming, showing the person listed (no longer pending), the "Add a person" form ready for the next one, and the Tailscale Funnel setup guide below](docs/screenshots/settings-remote-access-confirmed.png)

The guide right below the people list walks through the Tailscale side:
installing it on the Home Assistant host, pointing Funnel at this add-on's
own port (not Home Assistant's), and sharing the `/remote` page rather than
the bare Funnel URL. That `/remote` page is its own small, dependency-free
page - not the full Settings UI - so a signed-in viewer only ever sees
read-only numbers, nothing they could change:

![The standalone /remote login page, as seen by someone outside the home network](docs/screenshots/remote-login.png)

Local access (this Settings page, and everything else in the add-on) stays
exactly as open as it's always been to anyone on your home network / Home
Assistant - Remote access only governs who can reach that one `/remote`
URL from outside it.

## Already have this inverter connected through a different HA integration?

You don't need this add-on's direct connection at all in that case - under
the main setup card there's a link ("Already have this on Home Assistant
through a different integration?") that reveals an older manual
entity-mapping flow instead, with its own searchable fields.

---

*Deye Solar is one of several Home Assistant add-ons built by* **Palsoft**.
