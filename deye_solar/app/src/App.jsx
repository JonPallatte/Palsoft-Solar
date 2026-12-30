import { useState, useEffect, useRef } from 'react';
import { BarChart, Bar, XAxis, YAxis, ResponsiveContainer, LabelList, Cell, Tooltip, AreaChart, Area, ReferenceLine } from 'recharts';
import { Droplets, Shirt, UtensilsCrossed, Flame, Waves, CloudRain, Sun, Fish, Cloud, Plus, Trash2, SunDim, Settings, Home, BatteryMedium, Moon, Zap, CalendarDays, Upload, Activity, TrendingUp, Wallet, Tv, Fan, Lightbulb, Laptop, Car, Wind, Plug, AlertTriangle, ChevronDown, HelpCircle, Globe, Smartphone, ShieldCheck, Cpu, Github, Send, Linkedin, Mail, Camera, ScanText, Loader2, CheckCircle2, Receipt } from 'lucide-react';
import * as XLSX from 'xlsx';

// Replaces the original prototype's window.storage with the add-on's own backend, which persists
// to /data/storage.json server-side - same data whichever device/browser opens this.
// Same async get/set shape as before, so every existing call site works unchanged.
const storage = {
  get: async (key) => {
    const res = await fetch(`api/storage/${encodeURIComponent(key)}`);
    if (!res.ok) return null;
    return res.json();
  },
  set: async (key, value) => {
    const res = await fetch(`api/storage/${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value }),
    });
    return res.json();
  },
};

// Fetches a live Home Assistant entity's state via the backend proxy (SUPERVISOR_TOKEN
// never reaches the browser). Returns null on any failure rather than throwing, so a bad
// or not-yet-configured entity ID just quietly falls back to manual entry.
async function fetchHaEntity(entityId) {
  if (!entityId) return null;
  try {
    const res = await fetch(`api/ha/states/${encodeURIComponent(entityId)}`);
    if (!res.ok) return null;
    return res.json();
  } catch (e) {
    return null;
  }
}

// --- Inverter direct-connection helpers (talks to this add-on's own backend, which speaks
// Solarman V5 + Modbus RTU to Deye/Sunsynk dongles, or LuxPower's own TCP protocol to a
// LuxPower dongle - see server.cjs). Unlike fetchHaEntity above, these don't assume Home
// Assistant is involved at all during setup. Brand is always one of 'deye' | 'sunsynk' | 'luxpower'.
// Home location, for sunrise/sunset - see getLocation() in server.cjs for where it comes from.
async function fetchLocation() {
  try {
    const res = await fetch('api/location');
    return res.ok ? await res.json() : null;
  } catch (e) {
    return null;
  }
}

async function fetchActiveInverterBrand() {
  try {
    const res = await fetch('api/inverter/brand');
    if (!res.ok) return null;
    const body = await res.json();
    return body.activeBrand;
  } catch (e) {
    return null;
  }
}

async function setActiveInverterBrandApi(brand) {
  try {
    const res = await fetch('api/inverter/brand', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ brand }),
    });
    return res.ok ? res.json() : null;
  } catch (e) {
    return null;
  }
}

async function fetchInverterConfig(brand) {
  try {
    const res = await fetch(`api/inverter/config/${encodeURIComponent(brand)}`);
    if (!res.ok) return null;
    return res.json();
  } catch (e) {
    return null;
  }
}

async function saveInverterConfigApi(brand, partial) {
  try {
    const res = await fetch(`api/inverter/config/${encodeURIComponent(brand)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(partial),
    });
    return res.ok ? res.json() : null;
  } catch (e) {
    return null;
  }
}

async function testInverterConnectionApi(brand) {
  try {
    const res = await fetch(`api/inverter/test-connection/${encodeURIComponent(brand)}`, { method: 'POST' });
    const body = await res.json();
    // On failure the body carries more than just the message - suggestions, whether a retry was
    // already tried, and (for a refused WiFi connection) whether the brand's default port answers
    // instead - so pass all of it through rather than collapsing it down to one string.
    if (!res.ok) return { ...body, error: body.error || `Request failed (${res.status})` };
    return body;
  } catch (e) {
    return { error: e.message };
  }
}

// Triggers the backend's local-network scan on demand ("Rediscover now") - same scan that runs
// automatically after repeated connection failures, just not waiting for that to happen.
async function discoverInverterApi(brand) {
  try {
    const res = await fetch(`api/inverter/discover/${encodeURIComponent(brand)}`, { method: 'POST' });
    const body = await res.json();
    if (!res.ok) return { error: body.error || `Request failed (${res.status})` };
    return body;
  } catch (e) {
    return { error: e.message };
  }
}

async function fetchDiscoveryStatusApi(brand) {
  try {
    const res = await fetch(`api/inverter/discovery-status/${encodeURIComponent(brand)}`);
    if (!res.ok) return null;
    return res.json();
  } catch (e) {
    return null;
  }
}

// TEMPORARY diagnostic (see the matching backend route/comment in server.cjs): reads a wide span
// of raw Link2 registers directly off the dongle, bypassing the normal register-map/decoding
// entirely, so a wrong or model-specific register map shows up as "nothing non-zero where it
// should be" rather than silently looking like a connection problem. Not part of the normal
// connect/save flow - meant to come back out once the real map for this model is confirmed.
async function scanLink2RegistersApi(brand, start, end) {
  try {
    const res = await fetch(`api/inverter/link2-register-scan/${encodeURIComponent(brand)}?start=${start}&end=${end}`);
    const body = await res.json();
    if (!res.ok) return { error: body.error || `Request failed (${res.status})` };
    return body;
  } catch (e) {
    return { error: e.message };
  }
}

function connectionMethodLabel(method) {
  return method === 'bluetooth' ? 'Bluetooth' : method === 'cloud' ? 'Deye Cloud' : method === 'link2' ? 'Link2' : 'WiFi';
}

// Builds the "cloud" slice of inverterConn state from a fetched/saved config - a password or
// appSecret already on file is never sent back by the API (see redactInverterConfig server-side),
// so this never pre-fills those two fields; passwordSet/appSecretSet/tokenValid just drive the
// "already saved" placeholders and status line in the UI instead.
function cloudConnFromCfg(cfg) {
  const c = (cfg && cfg.cloud) || {};
  return {
    email: c.email || '',
    password: '',
    appId: c.appId || '',
    appSecret: '',
    region: c.region || 'eu1',
    deviceSn: c.deviceSn || '',
    passwordSet: !!c.passwordSet,
    appSecretSet: !!c.appSecretSet,
    tokenValid: !!c.tokenValid,
  };
}

// Builds the "link2" slice of inverterConn state from a fetched/saved config - just a port
// override (502 by default), no secrets involved, so nothing to redact either way.
function link2ConnFromCfg(cfg) {
  const l = (cfg && cfg.link2) || {};
  return { port: l.port || 502 };
}

async function calibrateBatterySignApi(brand, sign) {
  try {
    const res = await fetch(`api/inverter/calibrate-battery-sign/${encodeURIComponent(brand)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sign }),
    });
    return res.ok ? res.json() : null;
  } catch (e) {
    return null;
  }
}

// Three selectable "looks" (see Settings > Appearance), each a full color-token set consumed
// everywhere in the app through the single C object - so picking one is a real, app-wide
// change, not just a different Overview tab. Tokens for 'instrument' and 'flow' and 'daylight'
// come from the three mockups shown to Jon (ui-mockups/a-instrument-panel.html,
// b-power-flow.html, c-daylight.html respectively) - same hex values, not reinterpreted.
const INSTRUMENT_COLORS = {
  bg: '#0B0E12',
  panel: '#171B20',
  panelAlt: '#1F252B',
  amber: '#FFB020',
  amberDark: '#4A3610',
  amberTint: 'rgba(255,176,32,0.14)',
  teal: '#2DD4BF',
  tealDark: '#123B34',
  tealTint: 'rgba(45,212,191,0.14)',
  coral: '#FF5D5D',
  coralDark: '#3A1818',
  coralTint: 'rgba(255,93,93,0.14)',
  textPrimary: '#F3F5F6',
  textSecondary: '#8A94A0',
  textFaint: '#566070',
  border: '#2A3038',
  borderStrong: '#3A4049',
};

// Flow's own mockup uses gradient pairs (sun1/sun2, batt1/batt2, grid1/grid2) rather than flat
// semantic colors, since its hero is a gradient ring/diagram - here teal/amber/coral map to the
// battery/sun/alert ends of those gradients so the rest of the app (which needs flat colors for
// things like socColor()) still reads correctly. No alert-red existed in the mockup (it never
// needed one), so coral here is a new but consistent pick, not from the mockup file.
const FLOW_COLORS = {
  bg: '#05070B',
  panel: 'rgba(255,255,255,0.035)',
  panelAlt: 'rgba(255,255,255,0.06)',
  amber: '#FFC94A',
  amberDark: '#3D2B10',
  amberTint: 'rgba(255,201,74,0.14)',
  teal: '#3DE8CE',
  tealDark: '#123B34',
  tealTint: 'rgba(61,232,206,0.14)',
  coral: '#FF4D6D',
  coralDark: '#3A1420',
  coralTint: 'rgba(255,77,109,0.14)',
  textPrimary: '#F7F8FA',
  textSecondary: '#8D97A8',
  textFaint: '#4D5666',
  border: 'rgba(255,255,255,0.09)',
  borderStrong: 'rgba(255,255,255,0.16)',
};

const DAYLIGHT_COLORS = {
  bg: '#F6F6F3',
  panel: '#FFFFFF',
  panelAlt: '#EFEFEA',
  amber: '#C07E00',
  amberDark: '#F3E4C8',
  amberTint: 'rgba(192,126,0,0.12)',
  teal: '#0D7F72',
  tealDark: '#D9EAE7',
  tealTint: 'rgba(13,127,114,0.12)',
  coral: '#C1432E',
  coralDark: '#F2DAD3',
  coralTint: 'rgba(193,67,46,0.12)',
  textPrimary: '#1B1D1E',
  textSecondary: '#6C7066',
  textFaint: '#A3A79B',
  border: '#E4E4DF',
  borderStrong: '#D8D8D2',
};

// --- Light/dark counterparts for the other two looks (Settings > Appearance), added so every
// theme works either way rather than tying "light" to Daylight alone. Each keeps its theme's own
// character - same hue family and layout as its sibling - rather than a flat color inversion:
// Instrument Light is a cool, clean dashboard (not Daylight's warm editorial paper); Flow Light
// keeps the glass/blur panels and gradient ring, just in light glass instead of dark glass.
const INSTRUMENT_COLORS_LIGHT = {
  bg: '#EEF1F3',
  panel: '#FFFFFF',
  panelAlt: '#E3E7EB',
  amber: '#B6790A',
  amberDark: '#FBECD2',
  amberTint: 'rgba(182,121,10,0.12)',
  teal: '#0E8C7F',
  tealDark: '#D7EFEC',
  tealTint: 'rgba(14,140,127,0.12)',
  coral: '#D13F3F',
  coralDark: '#FADAD8',
  coralTint: 'rgba(209,63,63,0.12)',
  textPrimary: '#14181B',
  textSecondary: '#5B6670',
  textFaint: '#95A0A9',
  border: '#DDE2E6',
  borderStrong: '#C9D0D6',
};

const FLOW_COLORS_LIGHT = {
  bg: '#EAF0F2',
  panel: 'rgba(255,255,255,0.65)',
  panelAlt: 'rgba(255,255,255,0.85)',
  amber: '#B8860B',
  amberDark: '#F6E7C9',
  amberTint: 'rgba(184,134,11,0.14)',
  teal: '#0E9488',
  tealDark: '#D7EFEC',
  tealTint: 'rgba(14,148,136,0.14)',
  coral: '#C23A55',
  coralDark: '#F7DCE1',
  coralTint: 'rgba(194,58,85,0.14)',
  textPrimary: '#16191C',
  textSecondary: '#596470',
  textFaint: '#8D98A3',
  border: 'rgba(0,0,0,0.08)',
  borderStrong: 'rgba(0,0,0,0.14)',
};

// Daylight's dark counterpart stays true to its "minimal, editorial" character (muted, slightly
// warm, restrained accents) rather than borrowing Instrument's punchier dark palette or Flow's
// glassy one - the outlined-dial layout (uiTheme === 'daylight' in the Overview hero) is unchanged.
const DAYLIGHT_COLORS_DARK = {
  bg: '#14151A',
  panel: '#1C1E24',
  panelAlt: '#24262E',
  amber: '#D9A54B',
  amberDark: '#3C2F18',
  amberTint: 'rgba(217,165,75,0.12)',
  teal: '#4FAE9E',
  tealDark: '#17322C',
  tealTint: 'rgba(79,174,158,0.12)',
  coral: '#D06B5C',
  coralDark: '#3A2019',
  coralTint: 'rgba(208,107,92,0.12)',
  textPrimary: '#EDEDEA',
  textSecondary: '#9A9D92',
  textFaint: '#5C5F56',
  border: '#2C2E34',
  borderStrong: '#3A3D44',
};

// Keyed [theme][mode] now, rather than one fixed palette per theme - see uiMode (light/dark),
// which is independent of uiTheme (instrument/flow/daylight - the layout/choreography choice).
const UI_THEME_COLORS = {
  instrument: { dark: INSTRUMENT_COLORS, light: INSTRUMENT_COLORS_LIGHT },
  flow: { dark: FLOW_COLORS, light: FLOW_COLORS_LIGHT },
  daylight: { dark: DAYLIGHT_COLORS_DARK, light: DAYLIGHT_COLORS },
};
const UI_THEME_META = {
  instrument: { label: 'Instrument Panel', description: 'Dark tiles, teal/amber/coral accents - closest to the original look.' },
  flow: { label: 'Power Flow', description: 'Darker, glassy, mission-control feel with a gradient SOC ring.' },
  daylight: { label: 'Daylight', description: 'Minimal, editorial - an outlined dial instead of boxed tiles.' },
};

// Footer follow/contact links - see the icon row near the bottom of the Settings page.
const PALSOFT_LINKS = {
  linkedin: 'https://www.linkedin.com/in/jon-p-74b31122a/',
  github: 'https://github.com/JonPallatte/Palsoft-Solar',
  email: 'mailto:pallattej+palsoft@gmail.com',
};

const ICONS = { shirt: Shirt, utensils: UtensilsCrossed, flame: Flame, waves: Waves, fish: Fish, custom: Plus, tv: Tv, fan: Fan, lightbulb: Lightbulb, laptop: Laptop, car: Car, wind: Wind, zap: Zap };
const ICON_PICKER_OPTIONS = ['zap', 'tv', 'fan', 'lightbulb', 'laptop', 'car', 'wind', 'flame', 'waves', 'shirt', 'utensils', 'fish', 'custom'];
const WEATHER_ICONS = { sun: Sun, cloud: Cloud, rain: CloudRain };

const DEFAULT_APPLIANCES = {
  washer: { label: 'Washing machine', kwh: 0.41, icon: 'shirt', hasCount: true, count: 1 },
  dishwasher: { label: 'Dishwasher', kwh: 1.46, icon: 'utensils' },
  geyser: { label: 'Electric geyser', kwh: 2.5, icon: 'flame' },
  hottub: { label: 'Hot tub heating', kwh: 4, icon: 'waves' },
  waterchange: { label: 'Fish tank water change (daytime)', kwh: 5.5, icon: 'fish', seasonToggle: true, season: 'warm', scheduleToggle: true, schedule: 'overnight', cleanToggle: true, type: 'regular' },
};

// mpptLimitWatts default of 6400 is the Deye SUN-12K-SG02LP1-EU-AM3's verified per-MPPT ceiling
// (3 MPPT x 6,400W, 19,200W total PV input) - not the Luxpower's 3,200W single-MPPT figure this
// app used before. inverterKw default of 12 matches that unit's rated AC output; adjust both if
// your actual model differs. inverterModel below ties these two back to a specific model in
// DEYE_SG02LP1_FAMILY so the "Inverter specifications" settings section can show the right sheet
// and keep these two numbers aligned with whichever model is selected there.
const DEFAULT_SETTINGS = { batteryKwh: 22, floorPct: 20, inverterKw: 12, dailyAvgKwh: 8.93, mpptLimitWatts: 6400, inverterModel: 'sun-12k' };

// Deye SUN-(5-12)K-SG02LP1-EU-AM2/AM3 family technical specs, compiled from Deye's own public
// datasheets (deyeinverter.com) in Dec 2026. Jon's own unit is the SUN-12K-SG02LP1-EU-AM3-AU - the
// "-AU" grid-compliance variant only changes which AC grid standard it certifies against (AS4777.2
// vs the EU sheet's VDE/G99/NRS097 list, the latter of which already covers South Africa), not any
// DC-side number below, so the EU-AM3 sheet's figures are used as-is for it.
//
// Confidence: high for the 7.6K/8K/10K/12K columns - each number below was cross-checked against at
// least two independent reproductions of Deye's own table, and for the 12K specifically, the derived
// per-MPPT figure (maxPvInputW / mpptCount) lands on exactly 6,400W - the same figure this app already
// had calibrated against Jon's real unit before this research (see DEFAULT_SETTINGS comment above).
// Lower confidence, flagged per-field below: the 10K's maxPvInputW/maxPvAccessW split is inferred by
// scaling from the 12K's (not independently confirmed per-model); the 5K/6K's PV-side current/Isc and
// max charge/discharge current numbers could not be reliably assigned to the right column in the
// source tables, so those are left blank rather than guessed. Verify anything safety- or
// warranty-critical against your own unit's datasheet PDF or dongle sticker.
const DEYE_SPEC_SOURCE_URL = 'https://www.deyeinverter.com/deyeinverter/2026/09/14/BDatasheetSUN-76-12K-SG02LP1-EU-AM220260911en.pdf';
const DEYE_SG02LP1_FAMILY = [
  {
    id: 'sun-5k', label: 'SUN-5K-SG02LP1-EU-AM2', inverterKw: 5, mpptCount: 2, strings: '1+1',
    maxPvInputW: 6500, maxPvAccessW: null, mpptVoltageRange: '150-425V', ratedPvVoltage: 370, startupVoltage: null,
    maxPvOpCurrent: null, maxPvIscCurrent: null, batteryVoltageRange: '40-60V', maxChargeDischargeA: null,
    ratedAcW: 5000, maxAcVA: 5500, ratedAcA230: 21.8, maxAcA230: 24,
    confidence: 'Rated/max AC figures and MPPT config are well-sourced; PV-side current and charge-current figures for this model could not be reliably read off the source table, so are left blank here - check your own unit\'s datasheet.',
  },
  {
    id: 'sun-6k', label: 'SUN-6K-SG02LP1-EU-AM2', inverterKw: 6, mpptCount: 2, strings: '2+1',
    maxPvInputW: 7800, maxPvAccessW: null, mpptVoltageRange: '150-425V', ratedPvVoltage: 370, startupVoltage: null,
    maxPvOpCurrent: null, maxPvIscCurrent: null, batteryVoltageRange: '40-60V', maxChargeDischargeA: null,
    ratedAcW: 6000, maxAcVA: 6600, ratedAcA230: 26.1, maxAcA230: 28.7,
    confidence: 'Rated/max AC figures and MPPT config are well-sourced; PV-side current and charge-current figures for this model could not be reliably read off the source table, so are left blank here - check your own unit\'s datasheet.',
  },
  {
    id: 'sun-7-6k', label: 'SUN-7.6K-SG02LP1-EU-AM2', inverterKw: 7.6, mpptCount: 2, strings: '2+2',
    maxPvInputW: 12160, maxPvAccessW: 15200, mpptVoltageRange: '150-425V', ratedPvVoltage: 370, startupVoltage: 190,
    maxPvOpCurrent: '26+26A', maxPvIscCurrent: '44+44A', batteryVoltageRange: '40-60V', maxChargeDischargeA: null,
    ratedAcW: 7600, maxAcVA: 8360, ratedAcA230: 33.1, maxAcA230: 36.4,
    confidence: 'High confidence - cross-checked against two independent sources, with rated/max current figures verified by dividing the rated/max power by 230V.',
  },
  {
    id: 'sun-8k', label: 'SUN-8K-SG02LP1-EU-AM2', inverterKw: 8, mpptCount: 2, strings: '2+2',
    maxPvInputW: 12800, maxPvAccessW: 16000, mpptVoltageRange: '150-425V', ratedPvVoltage: 370, startupVoltage: 190,
    maxPvOpCurrent: '26+26A', maxPvIscCurrent: '44+44A', batteryVoltageRange: '40-60V', maxChargeDischargeA: null,
    ratedAcW: 8000, maxAcVA: 8800, ratedAcA230: 34.8, maxAcA230: 38.3,
    confidence: 'High confidence - cross-checked against two independent sources, with rated/max current figures verified by dividing the rated/max power by 230V.',
  },
  {
    id: 'sun-10k', label: 'SUN-10K-SG02LP1-EU-AM3', inverterKw: 10, mpptCount: 3, strings: '2+2+2',
    maxPvInputW: 16000, maxPvAccessW: 20000, mpptVoltageRange: '150-425V', ratedPvVoltage: 370, startupVoltage: 220,
    maxPvOpCurrent: '26+26+26A', maxPvIscCurrent: '44+44+44A', batteryVoltageRange: '40-60V', maxChargeDischargeA: 220,
    ratedAcW: 10000, maxAcVA: 11000, ratedAcA230: 43.5, maxAcA230: 47.9,
    confidence: 'Rated/max AC figures verified by dividing power by 230V - high confidence. The max-PV-input/max-PV-access split (16,000W / 20,000W) is inferred by scaling from the 12K\'s confirmed split rather than independently confirmed for this model - moderate confidence.',
  },
  {
    id: 'sun-12k', label: 'SUN-12K-SG02LP1-EU-AM3-AU', inverterKw: 12, mpptCount: 3, strings: '2+2+2',
    maxPvInputW: 19200, maxPvAccessW: 24000, mpptVoltageRange: '150-425V', ratedPvVoltage: 370, startupVoltage: 250,
    maxPvOpCurrent: '26+26+26A', maxPvIscCurrent: '44+44+44A', batteryVoltageRange: '40-60V', maxChargeDischargeA: 250,
    ratedAcW: 12000, maxAcVA: 13200, ratedAcA230: 52.2, maxAcA230: 57.4,
    confidence: "High confidence - this is Jon's own unit. Every figure cross-checked against 3 independent reproductions of Deye's table, rated/max current verified by dividing power by 230V, and the derived per-MPPT figure (19,200W / 3 = 6,400W) matches this app's already-calibrated mpptLimitWatts default exactly.",
  },
];

// Sunsynk's hybrid-inverter line spans many generations and sub-brands (SG01/02/03/04/05LP1,
// "Ecco", "Elite HYB", "-SM2 Compact", single- and three-phase) that don't share one spec sheet -
// scoped down deliberately to just the 5kW and 8kW compact models (the current, commonly-sold
// variants) rather than guess at every generation. Anything else Sunsynk, and all LuxPower models,
// show up in the "not yet supported" panel below instead.
const SUNSYNK_SPEC_SOURCE_URL = 'https://acdirect.co.za/wp-content/uploads/2026/04/SYNK-8K-SG05LP1-SM2_Datasheet_1.pdf';
const SUNSYNK_FAMILY = [
  {
    id: 'synk-5k', label: 'SYNK-5K-SG04LP1-SM2 ("5kW Compact")', inverterKw: 5, mpptCount: 2, strings: '1+1',
    maxPvInputW: 8000, maxPvAccessW: 10000, mpptVoltageRange: '150-425V', ratedPvVoltage: 370, startupVoltage: 125,
    maxPvOpCurrent: '18+18A', maxPvIscCurrent: '27+27A', batteryVoltageRange: '40-60V', maxChargeDischargeA: 120,
    ratedAcW: 5000, maxAcVA: 5500, ratedAcA230: 21.8, maxAcA230: 24,
    confidence: 'High confidence on PV/AC figures (AC current verified by dividing power by 230V). The 120A charge/discharge figure is a single combined number on the source datasheet, which doesn\'t split charging from discharging separately.',
  },
  {
    id: 'synk-8k', label: 'SYNK-8K-SG05LP1-SM2', inverterKw: 8, mpptCount: 2, strings: '2+2',
    maxPvInputW: 12800, maxPvAccessW: 16000, mpptVoltageRange: '150-425V', ratedPvVoltage: 370, startupVoltage: 125,
    maxPvOpCurrent: '32+32A', maxPvIscCurrent: '48+48A', batteryVoltageRange: '40-60V', maxChargeDischargeA: 190,
    ratedAcW: 8000, maxAcVA: 8800, ratedAcA230: 34.8, maxAcA230: 38.3,
    confidence: 'High confidence on PV/AC figures (AC current verified by dividing power by 230V). The charge/discharge current is shared across a 3-model table on the source sheet (175A/190A) without a clear per-model split - shown here as 190A on the assumption the largest model gets the highest figure, but treat this one number as unconfirmed.',
  },
];

// Brands with no researched spec family yet (LuxPower entirely, and every Sunsynk model besides
// the two above) - the "Inverter specifications" section shows the request/contribute panel
// instead of a dropdown for these. Add a brand key here (mapping to its family array) once it's
// been researched with the same rigor as the two above.
const INVERTER_SPEC_FAMILIES = { deye: DEYE_SG02LP1_FAMILY, sunsynk: SUNSYNK_FAMILY };

const DEFAULT_SOLAR = {
  arrays: [
    { id: 'pv1', string: 'String 1', name: 'JA Solar 620W', count: 6, watt: 620 },
    { id: 'pv2a', string: 'String 2', name: 'Canadian Solar 455W', count: 4, watt: 455 },
    { id: 'pv2b', string: 'String 2', name: 'Jinko 550W', count: 2, watt: 550 },
  ],
  lastCleaned: '',
};

const COOK_PROFILES = {
  beef_fillet: {
    label: 'Beef Fillet (Tenderloin)',
    mode: 'Smoke, then hot sear',
    stages: [
      { label: 'Smoke', tempC: 107, tempF: 225, durationMin: 45, note: 'Smoke until internal reaches ~46-52C (rare to medium-rare)' },
      { label: 'Rest / ramp up', tempC: null, tempF: null, durationMin: 10, note: 'Pull off, tent loosely, let the grill ramp up to searing heat' },
      { label: 'Sear', tempC: 232, tempF: 450, durationMin: 6, note: 'High heat, 2-3 min per side, for crust' },
    ],
    targetInternalC: 54, targetInternalF: 130,
    safetyNoteC: 63, safetyNoteF: 145,
    safetyText: 'USDA safe minimum for whole-muscle beef is 63C/145F + 3 min rest. Many prefer it rarer - that is a personal doneness choice, not a food-safety requirement, since whole-muscle cuts (unlike mince) carry contamination risk mainly on the surface, which searing addresses.',
    rub: {
      name: 'Simple steakhouse rub',
      ingredients: ['2 tsp coarse salt', '2 tsp cracked black pepper', '1 tsp granulated garlic', '1/2 tsp onion powder (optional)'],
      method: 'Pat the fillet dry, coat lightly on all sides, and apply just before it goes on the grill - tenderloin is lean and mild, so a heavy cure or long sit isn\u2019t needed the way it is on a fatty cut.',
    },
  },
  ribs: {
    label: 'BBQ Ribs (Pork)',
    mode: 'Low & slow smoke (3-2-1 method)',
    stages: [
      { label: 'Smoke, unwrapped', tempC: 107, tempF: 225, durationMin: 180, note: 'Bone side down, spritz with apple juice or similar every hour' },
      { label: 'Wrap & braise', tempC: 107, tempF: 225, durationMin: 120, note: 'Wrap in foil with a splash of liquid and a little butter' },
      { label: 'Sauce & set', tempC: 121, tempF: 250, durationMin: 60, note: 'Unwrap, sauce, let the glaze set uncovered' },
    ],
    targetInternalC: 93, targetInternalF: 200,
    safetyNoteC: 63, safetyNoteF: 145,
    safetyText: 'Ribs are food-safe well below this - the higher target here is purely for fall-off-the-bone texture, not safety.',
    rub: {
      name: 'Sweet & smoky rib rub',
      ingredients: ['1/4 cup brown sugar', '2 tbsp paprika', '1 tbsp chili powder', '1 tbsp garlic powder', '1 tbsp onion powder', '2 tsp coarse salt', '1 tsp black pepper', '1/4-1/2 tsp cayenne (optional, to taste)'],
      method: 'Peel off the membrane on the bone side first (bitter and chewy otherwise), then coat both sides generously and press in. Works straight away, but 1-2 hours in the fridge first lets it tack into more of a crust.',
    },
  },
  fish: {
    label: 'Fish (whole or fillet)',
    mode: 'Gentle smoke',
    stages: [
      { label: 'Smoke', tempC: 100, tempF: 210, durationMin: 40, note: 'Check early and often - fish cooks fast and overcooks easily' },
    ],
    targetInternalC: 63, targetInternalF: 145,
    safetyNoteC: 63, safetyNoteF: 145,
    safetyText: 'USDA safe minimum for fish is 63C/145F - this also happens to be the ideal doneness point, unlike beef.',
    rub: {
      name: 'Light lemon-herb seasoning',
      ingredients: ['1 tsp salt', '1/2 tsp black pepper', '1 tsp dried dill (or fresh, chopped)', 'A few lemon slices', 'Light drizzle of olive oil'],
      method: 'Oil the flesh first so the seasoning sticks, season lightly (fish needs far less salt than red meat), and lay lemon slices on top or inside the cavity for a whole fish. Apply right before it goes on - fish doesn\u2019t benefit from sitting in a cure.',
    },
  },
  whole_chicken: {
    label: 'Whole Chicken',
    mode: 'Smoke, higher heat for crisp skin',
    stages: [
      { label: 'Smoke', tempC: 132, tempF: 270, durationMin: 195, note: 'Roughly 40-45 min/lb - confirm with a thermometer in breast and thigh, not time alone' },
      { label: 'Rest', tempC: null, tempF: null, durationMin: 15, note: 'Tent with foil, let juices redistribute before carving' },
    ],
    targetInternalC: 74, targetInternalF: 165,
    safetyNoteC: 74, safetyNoteF: 165,
    safetyText: 'USDA safe minimum for poultry is 74C/165F in the thickest part of both breast and thigh - unlike beef, there is no safe "rarer" option here.',
    rub: {
      name: 'Crispy-skin poultry rub',
      ingredients: ['1 tbsp coarse salt (dry-brine)', '1 tbsp paprika', '1 tsp garlic powder', '1 tsp onion powder', '1/2 tsp black pepper', '1/2 tsp brown sugar (optional, for extra colour)'],
      method: 'Dry-brine first: salt the skin all over and leave uncovered in the fridge for 12-24 hours - this pulls moisture out of the skin so it crisps rather than steams. Pat fully dry, then add the rest of the rub under and over the skin right before it goes on the smoker.',
    },
  },
  brisket: {
    label: 'Brisket (Full Packer)',
    mode: 'Low & slow smoke, wrap through the stall, long rest',
    stages: [
      { label: 'Smoke, unwrapped', tempC: 121, tempF: 250, durationMin: 480, note: 'Fat side per your airflow (usually up). Spritz with water or diluted apple cider vinegar every hour or two after the first 3 hours. For a genuinely massive packer (14-16+ lb), budget closer to 10-14 hours total smoke+wrap time, not the 8h shown here - go by internal temp and the stall, never the clock.' },
      { label: 'Wrap through the stall', tempC: 121, tempF: 250, durationMin: 180, note: 'Once internal hits ~71C/160F and stalls (a long plateau is normal - that\u2019s evaporative cooling, not a problem), wrap tightly in butcher paper (or foil for faster, slightly softer bark) to push through it.' },
      { label: 'Rest (non-negotiable)', tempC: null, tempF: null, durationMin: 90, note: 'Rest wrapped in a dry cooler, or an oven left off/on its lowest "warm" setting, for at least 1 hour and ideally 2-4 on a brisket this size. Slicing early loses most of the juice you just spent half a day rendering.' },
    ],
    targetInternalC: 96, targetInternalF: 203,
    safetyNoteC: 63, safetyNoteF: 145,
    safetyText: 'Brisket is food-safe well below this target - like ribs, the high internal temp here is entirely about rendering collagen and connective tissue for texture ("probes like butter"), not food safety. Total time scales with the size and thickness of the specific brisket far more than with weight alone, so treat the schedule above as a planning estimate (roughly 1-1.5 hr/lb at this pit temperature) and finish by probe-tenderness in the thickest part of the flat, not by the clock.',
    rub: {
      name: 'Texas-style brisket rub (coarse salt & pepper)',
      ingredients: ['1/4 cup coarse kosher salt', '1/4 cup coarse-ground black pepper', '2 tbsp garlic powder (optional)', '1 tbsp onion powder (optional)'],
      method: 'Trim the fat cap to roughly 1/4 inch and remove any hard fat or silver skin first. Apply the rub generously and evenly on all sides, pressing it in - classic Texas style is just salt and pepper in equal parts, with garlic/onion powder as the common optional extras. For the best bark, season and leave uncovered in the fridge overnight; at minimum, rub it at least an hour before it goes on the smoker.',
    },
  },
};


function socColor(soc, floorPct, C) {
  if (soc < floorPct + 10) return C.coral;
  if (soc < 80) return C.amber;
  return C.teal;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

const CATEGORY_KWH = { Clear: 15, Overcast: 8.5, Rain: 4 };
const CATEGORY_ICON = { Clear: 'sun', Overcast: 'cloud', Rain: 'rain' };

function categorize(code) {
  if (code <= 1) return { label: 'Clear', kwh: 15, icon: 'sun' };
  if (code <= 3) return { label: 'Overcast', kwh: 8.5, icon: 'cloud' };
  return { label: 'Rain', kwh: 4, icon: 'rain' };
}

function formatTime(d) {
  return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

function effectiveKwh(app, sunset) {
  const mult = app.hasCount ? Math.max(1, app.count || 1) : 1;
  if (app.scheduleToggle && app.schedule === 'overnight') {
    const sunsetHour = sunset ? sunset.getHours() + sunset.getMinutes() / 60 : 18;
    const batteryHours = Math.max(0, sunsetHour - 16);
    const windowHours = 15;
    const frac = Math.min(1, batteryHours / windowHours);
    return app.kwh * frac * mult;
  }
  return app.kwh * mult;
}

function getSolarGuidance(now, sunrise, sunset, todayCategory) {
  if (!sunrise || !sunset) return null;
  const solarNoon = new Date((sunrise.getTime() + sunset.getTime()) / 2);
  const peakStart = new Date(solarNoon.getTime() - 90 * 60000);
  const peakEnd = new Date(solarNoon.getTime() + 90 * 60000);

  let phase, message;
  if (now < sunrise) {
    phase = 'Before sunrise';
    message = `No solar yet - generation starts around ${formatTime(sunrise)}. Hold non-urgent loads until then.`;
  } else if (now < peakStart) {
    phase = 'Morning ramp-up';
    message = `Generation is still climbing. Peak window is ${formatTime(peakStart)}-${formatTime(peakEnd)} - worth waiting if the load isn't urgent.`;
  } else if (now <= peakEnd) {
    phase = 'Peak window';
    message = `Close to today's best generation window right now - a good time to run extra loads.`;
  } else if (now < sunset) {
    phase = 'Afternoon decline';
    message = `Generation is tapering off. If you're running something today, sooner is better than later.`;
  } else {
    phase = 'After sunset';
    message = `No solar until tomorrow - anything run now comes straight from the battery.`;
  }

  if (todayCategory === 'Rain') {
    message += ' Today is forecast for rain, so even the peak window will produce far less than a clear day - lean on stored battery rather than timing.';
  } else if (todayCategory === 'Overcast') {
    message += ' Today is overcast, so expect noticeably less than a clear day even during the peak window.';
  }

  return { phase, message, peakStart, peakEnd };
}

function daysBetween(a, b) {
  return Math.floor((a.getTime() - b.getTime()) / 86400000);
}

function historicalAverage(history, category) {
  const matches = history.filter((h) => h.category === category);
  if (matches.length === 0) return null;
  const sum = matches.reduce((s, h) => s + h.kwh, 0);
  return { avg: sum / matches.length, count: matches.length };
}

// Builds a projected instantaneous-power (kW) curve across today's daylight hours, using the
// same sine-based energy-distribution model as the end-of-day prediction (its derivative gives
// power rather than cumulative energy) - so this is the same math already trusted elsewhere in
// the app, not a separate, unvalidated model. Scaled to whatever the current best estimate of
// today's total is - real yield-so-far if entered, else historical average, else the generic
// category default - so the curve gets more accurate as the day actually unfolds.
function buildForecastCurve(sunrise, sunset, totalKwhToday, now) {
  if (!sunrise || !sunset || !totalKwhToday) return [];
  const daylightHours = (sunset.getTime() - sunrise.getTime()) / 3600000;
  if (daylightHours <= 0) return [];
  const points = [];
  const stepMinutes = 30;
  for (let mins = 0; mins <= daylightHours * 60; mins += stepMinutes) {
    const t = mins / (daylightHours * 60);
    const kw = totalKwhToday * ((Math.PI / 2) * Math.sin(Math.PI * t)) / daylightHours;
    const pointTime = new Date(sunrise.getTime() + mins * 60000);
    points.push({
      time: pointTime,
      label: pointTime.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
      kw: Math.max(0, round1(kw)),
      isNow: pointTime <= now && now.getTime() - pointTime.getTime() < stepMinutes * 60000,
    });
  }
  return points;
}

function predictEndOfDay(now, sunrise, sunset, yieldedToday, storedKwh, totalKwh, dailyAvgKwh) {
  if (!sunrise || !sunset || yieldedToday <= 0) return null;
  const daylightMs = sunset.getTime() - sunrise.getTime();
  const elapsedMs = now.getTime() - sunrise.getTime();
  const fracElapsed = Math.max(0, Math.min(1, elapsedMs / daylightMs));
  if (fracElapsed < 0.05) return null;
  const fracEnergy = (1 - Math.cos(Math.PI * fracElapsed)) / 2;
  const impliedFullDay = yieldedToday / fracEnergy;
  const remainingGen = Math.max(0, impliedFullDay - yieldedToday);

  const ceilingKwh = Math.min(totalKwh, storedKwh + remainingGen);
  const ceilingPct = (ceilingKwh / totalKwh) * 100;

  const dayMs = 86400000;
  const msSinceMidnight = now.getHours() * 3600000 + now.getMinutes() * 60000;
  const fracDayElapsed = msSinceMidnight / dayMs;
  const remainingLoadEstimate = dailyAvgKwh * (1 - fracDayElapsed);
  const realisticKwh = Math.max(0, Math.min(totalKwh, storedKwh + remainingGen - remainingLoadEstimate));
  const realisticPct = (realisticKwh / totalKwh) * 100;

  return { impliedFullDay, remainingGen, ceilingKwh, ceilingPct, realisticKwh, realisticPct, remainingLoadEstimate };
}

function calcSunTimes(date, lat, lon) {
  if (lat == null || lon == null) return { sunrise: null, sunset: null };
  const rad = Math.PI / 180;
  const start = new Date(date.getFullYear(), 0, 0);
  const dayOfYear = Math.floor((date - start) / 86400000);
  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1);
  const eqTime =
    229.18 *
    (0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma) - 0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma));
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);
  const latRad = lat * rad;
  const haArg = (Math.cos(90.833 * rad) - Math.sin(latRad) * Math.sin(decl)) / (Math.cos(latRad) * Math.cos(decl));
  const ha = (Math.acos(Math.max(-1, Math.min(1, haArg))) / rad);
  const solarNoonUTCmin = 720 - 4 * lon - eqTime;
  const sunriseUTCmin = solarNoonUTCmin - 4 * ha;
  const sunsetUTCmin = solarNoonUTCmin + 4 * ha;
  function minsToDate(mins) {
    const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    d.setUTCMinutes(Math.round(mins));
    return d;
  }
  return { sunrise: minsToDate(sunriseUTCmin), sunset: minsToDate(sunsetUTCmin) };
}

function buildCookSchedule(profile, startTimeStr) {
  if (!profile || !startTimeStr) return [];
  const [h, m] = startTimeStr.split(':').map(Number);
  let cursor = new Date();
  cursor.setHours(h, m, 0, 0);
  return profile.stages.map((stage) => {
    const start = new Date(cursor);
    cursor = new Date(cursor.getTime() + stage.durationMin * 60000);
    return { ...stage, startTime: start, endTime: new Date(cursor) };
  });
}

function fmtClock(d) {
  return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

// Cycle-life curve fitted from Hubble AM-2 datasheet anchor points: 3000 cycles @ 80% DOD,
// 6000 cycles @ 50% DOD. Power-law fit: cycles = C / DOD^n.
const DOD_ANCHOR_1 = { dod: 0.80, cycles: 3000 };
const DOD_ANCHOR_2 = { dod: 0.50, cycles: 6000 };
const CYCLE_CURVE_N = Math.log(DOD_ANCHOR_2.cycles / DOD_ANCHOR_1.cycles) / Math.log(DOD_ANCHOR_1.dod / DOD_ANCHOR_2.dod);
const CYCLE_CURVE_C = DOD_ANCHOR_1.cycles * Math.pow(DOD_ANCHOR_1.dod, CYCLE_CURVE_N);
const BATTERY_DESIGN_LIFE_YEARS = 15;

// pv1/pv2 suffixes below were confirmed against a real Luxpower HACS install's entity dump,
// which names every entity sensor.<prefix>_<suffix> - a genuinely standard, confirmed pattern.
// pv3* and the Deye-oriented defaults are a BEST-GUESS starting point only, based on how
// davidrapan/ha-solarman's parameter definitions are typically named - NOT confirmed against
// a real Deye/Solarman install the way the Luxpower ones were (ha-solarman's exact entity_id
// depends on its parameter YAML and the device name you give it, which can vary). Auto-fill is
// a convenience guess here, not a reliable shortcut - verify every field it fills against your
// own real entities below before trusting it.
const HA_ENTITY_SUFFIXES = {
  batterySoc: 'battery_battery_soc',
  pv1Power: 'pv_pv1_power',
  pv2Power: 'pv_pv2_power',
  pv3Power: 'pv_pv3_power',
  pvTotalPower: 'pv_pv_power',
  loadPower: 'load_power',
  batteryChargePower: 'battery_battery_charge_power',
  batteryDischargePower: 'battery_battery_discharge_power',
  gridImportPower: 'grid_power_from_grid',
  gridExportPower: 'grid_power_to_grid',
  pvTodayTotal: 'pv_pv_energy_today',
  pv1EnergyToday: 'pv_pv1_energy_today',
  pv2EnergyToday: 'pv_pv2_energy_today',
  pv3EnergyToday: 'pv_pv3_energy_today',
  batteryChargeTodayEntity: 'charge_energy_today',
  batteryDischargeTodayEntity: 'discharge_energy_today',
  batteryTemperature: 'battery_battery_temperature',
  gridConnected: 'grid_grid_connected',
  gridFromGridTodayEntity: 'grid_energy_from_grid_today',
  loadTodayEntity: 'home_consumption_today_calculated',
};

// Most of these are sensor.* - grid-connected specifically is a binary_sensor.* in the
// Luxpower integration (its state is the literal string "on"/"off", not a number). Unconfirmed
// whether ha-solarman's grid-connected equivalent (if it exposes one at all) is also a
// binary_sensor - worth checking against your own entity list rather than assuming.
const HA_ENTITY_DOMAIN_OVERRIDE = { gridConnected: 'binary_sensor' };

function autoFillHaEntities(prefix) {
  const clean = prefix.trim().replace(/^(sensor|binary_sensor)\./, '');
  const result = {};
  Object.entries(HA_ENTITY_SUFFIXES).forEach(([key, suffix]) => {
    const domain = HA_ENTITY_DOMAIN_OVERRIDE[key] || 'sensor';
    result[key] = `${domain}.${clean}_${suffix}`;
  });
  return result;
}

// Maps this add-on's OWN self-published entities (sensor.deye_solar_*, created by server.cjs's
// direct Solarman connection) onto the same haConfig shape the manual/ha-solarman flow uses.
// This one is high-confidence, not a guess, because we chose these entity names ourselves -
// unlike autoFillHaEntities() above, which is guessing at a third-party integration's naming.
// A few keys are deliberately left blank: pvTotalPower (the app already sums pv1+pv2+pv3 when
// it's blank), gridImportPower/gridExportPower/gridConnected and per-string "today" energy
// (not separately available from the register map found - see README "Known gaps").
function autoFillFromDeyeSolar() {
  return {
    batterySoc: 'sensor.deye_solar_battery_soc',
    pv1Power: 'sensor.deye_solar_pv1_power',
    pv2Power: 'sensor.deye_solar_pv2_power',
    pv3Power: 'sensor.deye_solar_pv3_power',
    pvTotalPower: '',
    loadPower: 'sensor.deye_solar_load_power',
    batteryChargePower: 'sensor.deye_solar_battery_charge_power',
    batteryDischargePower: 'sensor.deye_solar_battery_discharge_power',
    gridImportPower: '',
    gridExportPower: '',
    pvTodayTotal: 'sensor.deye_solar_pv_energy_today',
    pv1EnergyToday: '',
    pv2EnergyToday: '',
    pv3EnergyToday: '',
    batteryChargeTodayEntity: 'sensor.deye_solar_battery_charge_energy_today',
    batteryDischargeTodayEntity: 'sensor.deye_solar_battery_discharge_energy_today',
    batteryTemperature: 'sensor.deye_solar_battery_temperature',
    gridConnected: '',
    gridFromGridTodayEntity: 'sensor.deye_solar_grid_import_energy_today',
    loadTodayEntity: 'sensor.deye_solar_load_energy_today',
  };
}

// Per-brand copy and field shape for the direct-connection setup card. Deye and Sunsynk share
// the same Solarman-based identification fields (logger serial + Modbus slave ID); LuxPower's
// own protocol instead needs two different serials (the WiFi datalogger's and the inverter's).
const INVERTER_BRAND_META = {
  deye: {
    label: 'Deye',
    defaultPort: 8899,
    idFields: 'solarman',
    blurb: "Enter your dongle's IP address and logger serial number (both are on a sticker on the dongle itself, or in its own WiFi config page) and this app talks to it directly over your WiFi network - no separate Home Assistant integration needed first.",
    honesty: "this has been built against the published Solarman/Deye protocol and register documentation, but hasn't been tested against a real dongle yet - \"Test connection\" below shows the raw and decoded values specifically so a wiring or scaling problem is obvious immediately, before anything is saved.",
  },
  sunsynk: {
    label: 'Sunsynk',
    defaultPort: 8899,
    idFields: 'solarman',
    blurb: "Sunsynk inverters are Deye-manufactured hardware, so this uses the same Solarman protocol as Deye above - but only works if your unit has a Solarman-branded WiFi logger (often model LSW-3). Sunsynk also sells units with an \"E-Linter\" logger, which the community has only confirmed as cloud-connected, not reachable directly over WiFi - check the sticker on your actual dongle before relying on this.",
    honesty: "like the Deye path above, this hasn't been tested against a real Sunsynk unit - \"Test connection\" below shows the raw and decoded values specifically so a wiring, scaling, or wrong-logger-type problem is obvious immediately, before anything is saved.",
  },
  luxpower: {
    label: 'LuxPower',
    defaultPort: 8000,
    idFields: 'luxpower',
    blurb: "Enter your dongle's IP address, its own datalog serial number, and the inverter's serial number (all three are on stickers on the dongle/inverter, or in the dongle's own WiFi config page) and this app talks to it directly over your WiFi network.",
    honesty: "this is built from community reverse-engineering of LuxPower's protocol (not an official spec like Deye's), so it's meaningfully less certain - \"Test connection\" below is exactly for catching a wiring or framing problem before anything is saved. Also: there are real reports that polling a LuxPower dongle too fast can crash it, so once connected this polls every ~30 seconds rather than Deye/Sunsynk's ~15.",
  },
};

// Builds a step-function timeline of installed PV capacity (kW) over time from asset log
// entries that specify wattEach. Entries without a known wattage (e.g. a mixed bundle) are
// skipped rather than guessed at.
function computeCapacityTimeline(assetLog) {
  const panelEntries = assetLog
    .filter((a) => a.category === 'panel' && a.wattEach)
    .map((a) => ({ date: a.date, kwAdded: (a.wattEach * a.quantity) / 1000 }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  let cumulative = 0;
  return panelEntries.map((p) => {
    cumulative += p.kwAdded;
    return { date: p.date, kwAdded: round1(p.kwAdded), cumulativeKw: round1(cumulative) };
  });
}

// Splits monthly generation into "regimes" between capacity-change points, and computes the
// real observed kWh/kW/month rate for each regime from actual imported data - not an assumption.
function computeGenerationRegimes(monthlyGeneration, capacityTimeline) {
  if (monthlyGeneration.length === 0 || capacityTimeline.length === 0) return [];
  const sortedMonths = [...monthlyGeneration].sort((a, b) => (a.month < b.month ? -1 : 1));
  const changePoints = capacityTimeline.map((c) => ({ monthKey: c.date.slice(0, 7), cumulativeKw: c.cumulativeKw }));

  const regimes = [];
  let regimeStart = 0;
  for (let i = 0; i <= changePoints.length; i++) {
    const boundaryMonth = i < changePoints.length ? changePoints[i].monthKey : null;
    const regimeMonths = boundaryMonth
      ? sortedMonths.filter((m, idx) => idx >= regimeStart && m.month < boundaryMonth)
      : sortedMonths.slice(regimeStart);
    const kwDuringRegime = i > 0 ? changePoints[i - 1].cumulativeKw : null;
    if (regimeMonths.length > 0 && kwDuringRegime) {
      const avgKwh = regimeMonths.reduce((s, m) => s + m.kwh, 0) / regimeMonths.length;
      regimes.push({
        fromMonth: regimeMonths[0].month,
        toMonth: regimeMonths[regimeMonths.length - 1].month,
        monthCount: regimeMonths.length,
        cumulativeKw: kwDuringRegime,
        avgMonthlyKwh: round1(avgKwh),
        kwhPerKwPerMonth: round1(avgKwh / kwDuringRegime),
      });
    }
    regimeStart = sortedMonths.findIndex((m) => boundaryMonth && m.month >= boundaryMonth);
    if (regimeStart === -1) break;
  }
  return regimes;
}

// Empty by design - this is a NEW app for the Deye unit, which (as of this build) hasn't been
// bought yet, pending the seller's warranty-transfer confirmation. The old Luxpower bundle/
// battery/panel entries that seeded Power Dashboard/Solar's asset log belong to that system,
// not this one, and carrying them over here would misrepresent an unconfirmed Deye purchase as
// a done deal. Add your own entries once the Deye unit (and anything bought alongside it) is
// actually in hand.
const DEFAULT_ASSET_LOG = [];

const ASSET_CATEGORY_LABELS = { bundle: 'Bundle', inverter: 'Inverter', battery: 'Battery', panel: 'Panel', cabling: 'Cabling/labour', other: 'Other' };

function searchUrlFor(description) {
  return `https://www.google.com/search?q=${encodeURIComponent(description + ' price South Africa replacement')}`;
}

// One collapsible card for the Settings ("System") tab - only one open at a time, tracked by the
// caller's openSettingsSection/setOpenSettingsSection (passed in as props, not closed over).
// MUST stay at module scope, not defined inside PowerDashboard() below: a component declared
// inside another component's render body gets a brand-new function identity every single render,
// so React treats every <AccordionSection> as a different component type each time and fully
// unmounts + remounts the whole subtree under it - every time ANY state changes ANYWHERE in the
// app, including one keystroke in any input inside any accordion. That's the "screen refreshes on
// every character" bug reported when typing a remote-access name/password (that form lives inside
// one of these) - the remount doesn't erase the typed text (the new instance gets it straight back
// from the controlled input's value prop) but it does drop focus/cursor position after every
// keystroke, which is exactly what reads as "refreshes every character". Keeping this at module
// scope gives it a stable identity across renders, so normal React reconciliation just updates the
// existing DOM nodes in place instead of recreating them.
function AccordionSection({ id, title, icon, animationDelay, children, openSettingsSection, setOpenSettingsSection, C }) {
  const isOpen = openSettingsSection === id;
  return (
    <div className="card fade-card" style={{ animationDelay, padding: 0, overflow: 'hidden' }}>
      <button
        onClick={() => setOpenSettingsSection(isOpen ? null : id)}
        aria-expanded={isOpen}
        style={{
          width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: 20,
          background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left',
          color: 'inherit', font: 'inherit',
        }}
      >
        {icon}
        <span style={{ fontSize: 13, color: isOpen ? C.textPrimary : C.textSecondary, fontWeight: isOpen ? 700 : 500, flex: 1 }}>
          {title}
        </span>
        <ChevronDown
          size={16}
          color={C.textFaint}
          style={{ transform: isOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s ease', flexShrink: 0 }}
        />
      </button>
      {isOpen && <div style={{ padding: '0 20px 20px' }}>{children}</div>}
    </div>
  );
}

// Best-effort, heuristic-only date/amount sniffing out of OCR text - never treated as
// authoritative. Date: tries ISO (yyyy-mm-dd), then a numeric dd/mm/yyyy (South African
// convention, matching roiSettings' own locale assumption elsewhere in this app), then a
// "15 Mar 2024" textual form, in that order, and normalizes whatever matches first to the
// yyyy-mm-dd shape <input type="date"> expects. Amount: takes the LARGEST decimal-cents number
// found (a receipt's grand total is usually the largest or last figure on it, bigger than any
// per-item line above it) rather than the first. Both are just suggestions a person clicks to
// accept - see FileCaptureOcr below.
function extractDateGuess(text) {
  if (!text) return null;
  const iso = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const numeric = text.match(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})\b/);
  if (numeric) {
    const d = numeric[1].padStart(2, '0');
    const m = numeric[2].padStart(2, '0');
    let y = numeric[3];
    if (y.length === 2) y = `20${y}`;
    if (Number(d) <= 31 && Number(m) <= 12) return `${y}-${m}-${d}`;
  }
  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const textual = text.match(/\b(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{2,4})\b/);
  if (textual) {
    const mm = MONTHS[textual[2].slice(0, 3).toLowerCase()];
    if (mm) {
      let y = textual[3];
      if (y.length === 2) y = `20${y}`;
      return `${y}-${String(mm).padStart(2, '0')}-${textual[1].padStart(2, '0')}`;
    }
  }
  return null;
}

function extractAmountGuess(text) {
  if (!text) return null;
  // Lookbehind/lookahead instead of \b on both ends: \b fails right after a currency letter
  // glued to the digits with no space ("R1,127.00" - R and 1 are both word characters, so \b
  // doesn't hold between them), which would otherwise silently skip straight to the amount's
  // own thousands group ("127.00") and miss the real total. Excluding digit/comma/dot before
  // the match (rather than any non-word char) still stops a match starting mid-number.
  const matches = [...text.matchAll(/(?<![\d,.])(\d{1,3}(?:[ ,]\d{3})*\.\d{2})(?!\d)/g)];
  let best = null;
  let bestVal = -1;
  for (const m of matches) {
    const val = parseFloat(m[1].replace(/[ ,]/g, ''));
    if (!Number.isNaN(val) && val > bestVal) {
      bestVal = val;
      best = val.toFixed(2);
    }
  }
  return best;
}

// Shared camera/file capture + optional OCR text-read, used by both the Warranty and Bills
// accordion sections below. "Take photo" uses capture="environment" so a phone browser opens
// its camera directly instead of a file picker; "Choose file" has no capture attribute, for
// picking an existing photo or PDF. The OCR button only appears for image files - tesseract.js
// does not read PDFs - and tesseract.js itself is dynamically imported only when actually used,
// so it doesn't add to the main bundle for the (likely common) case nobody scans anything.
// Extracted text is always shown as-is, never silently applied - the date/amount "use it"
// buttons are the only way a scan can reach a form field, and the person has to click them.
// MUST stay at module scope - same reconciliation-identity reason as AccordionSection above.
function FileCaptureOcr({ C, file, onFileChange, accept, onDateSuggestion, onAmountSuggestion }) {
  const [ocrStatus, setOcrStatus] = useState('idle'); // idle | running | done | error
  const [ocrText, setOcrText] = useState('');
  const [ocrError, setOcrError] = useState('');
  const [dateGuess, setDateGuess] = useState(null);
  const [amountGuess, setAmountGuess] = useState(null);

  useEffect(() => {
    setOcrStatus('idle');
    setOcrText('');
    setOcrError('');
    setDateGuess(null);
    setAmountGuess(null);
  }, [file]);

  const isImage = !!(file && file.type && file.type.startsWith('image/'));

  async function runOcr() {
    if (!file || !isImage) return;
    setOcrStatus('running');
    setOcrError('');
    try {
      const { createWorker } = await import('tesseract.js');
      const worker = await createWorker('eng');
      const { data } = await worker.recognize(file);
      await worker.terminate();
      const text = ((data && data.text) || '').trim();
      setOcrText(text);
      setDateGuess(extractDateGuess(text));
      setAmountGuess(onAmountSuggestion ? extractAmountGuess(text) : null);
      setOcrStatus('done');
    } catch (e) {
      setOcrError(`Could not read text from this image: ${e.message}`);
      setOcrStatus('error');
    }
  }

  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <label style={{ fontSize: 12, padding: '7px 12px', borderRadius: 8, border: `1px solid ${C.border}`, background: C.panelAlt, color: C.textSecondary, cursor: 'pointer', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Camera size={13} />
          Take photo
          <input
            type="file" accept="image/*" capture="environment" style={{ display: 'none' }}
            onChange={(e) => onFileChange(e.target.files && e.target.files[0] ? e.target.files[0] : null)}
          />
        </label>
        <label style={{ fontSize: 12, padding: '7px 12px', borderRadius: 8, border: `1px solid ${C.border}`, background: C.panelAlt, color: C.textSecondary, cursor: 'pointer', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Upload size={13} />
          {file ? 'Change file' : 'Choose file'}
          <input
            type="file" accept={accept} style={{ display: 'none' }}
            onChange={(e) => onFileChange(e.target.files && e.target.files[0] ? e.target.files[0] : null)}
          />
        </label>
        {file && <span style={{ fontSize: 11, color: C.textFaint }}>{file.name}</span>}
        {isImage && (
          <button
            type="button"
            onClick={runOcr}
            disabled={ocrStatus === 'running'}
            style={{ fontSize: 11, padding: '6px 11px', borderRadius: 8, border: `1px solid ${C.teal}`, background: 'none', color: C.teal, cursor: ocrStatus === 'running' ? 'default' : 'pointer', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5, opacity: ocrStatus === 'running' ? 0.6 : 1 }}
          >
            {ocrStatus === 'running' ? <Loader2 size={12} className="spin-icon" /> : <ScanText size={12} />}
            {ocrStatus === 'running' ? 'Reading photo...' : 'Scan for text (OCR)'}
          </button>
        )}
      </div>

      {file && !isImage && (
        <div style={{ fontSize: 10, color: C.textFaint, marginTop: 6 }}>
          OCR only works on photos, not PDFs - this file will just be attached as-is.
        </div>
      )}

      {ocrError && <div style={{ fontSize: 11, color: C.coral, marginTop: 8 }}>{ocrError}</div>}

      {ocrStatus === 'done' && (
        <div style={{ marginTop: 10, background: C.panelAlt, borderRadius: 10, padding: 10 }}>
          <div style={{ fontSize: 10, color: C.textFaint, marginBottom: 6 }}>
            Best-effort text read from the photo - often partly garbled, so check it against the original rather than relying on it outright:
          </div>
          <textarea
            readOnly value={ocrText || '(no text found)'}
            style={{ width: '100%', minHeight: 60, maxHeight: 120, fontSize: 11, fontFamily: "'JetBrains Mono', monospace", color: C.textSecondary, background: 'none', border: `1px solid ${C.border}`, borderRadius: 6, padding: 8, resize: 'vertical' }}
          />
          {(dateGuess || amountGuess) && (
            <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              {dateGuess && (
                <button
                  type="button"
                  onClick={() => onDateSuggestion && onDateSuggestion(dateGuess)}
                  style={{ fontSize: 11, padding: '5px 10px', borderRadius: 7, border: `1px solid ${C.teal}`, background: C.tealTint, color: C.teal, cursor: 'pointer', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}
                >
                  <CheckCircle2 size={12} />
                  Looks like date {dateGuess} - use it
                </button>
              )}
              {amountGuess && onAmountSuggestion && (
                <button
                  type="button"
                  onClick={() => onAmountSuggestion(amountGuess)}
                  style={{ fontSize: 11, padding: '5px 10px', borderRadius: 7, border: `1px solid ${C.teal}`, background: C.tealTint, color: C.teal, cursor: 'pointer', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}
                >
                  <CheckCircle2 size={12} />
                  Looks like amount R{amountGuess} - use it
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function downloadCsv(filename, rows) {
  const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// --- Import the insurance-ready asset-register CSV (the exact round-trip of exportAssetLogCsv's
// own download above, via downloadCsv's "" x escaped RFC4180-ish quoting) ---

const ASSET_CATEGORY_LABELS_REVERSE = Object.fromEntries(Object.entries(ASSET_CATEGORY_LABELS).map(([k, v]) => [v.toLowerCase(), k]));

// Minimal RFC4180-ish parser: quoted fields, "" as an escaped quote inside one, commas and
// \r\n/\n both handled. Good enough for downloadCsv's own output and anything Excel/Sheets
// would save from it - not a general-purpose CSV library.
function parseCsvText(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else { inQuotes = false; }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field); field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else {
      field += c;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

// Deterministic id from the row's own content (date|description|cost), so importing the same CSV
// twice - or an updated export with most rows unchanged - merges as a safe no-op via
// mergeArrayByKey below, rather than ever duplicating an entry. occurrenceIndex disambiguates
// genuinely separate rows that happen to share the same date/description/cost (e.g. three solar
// panels bought on the same day at the same price, entered as three separate line items rather
// than one row with quantity 3) - without it they'd hash to the same id and mergeArrayByKey
// would silently collapse all three into one, quietly dropping two real purchases. Counting
// occurrences in file order is still deterministic across repeat imports of the same file, so
// re-importing it twice stays a safe no-op.
function stableAssetCsvId(date, description, totalCost, occurrenceIndex) {
  const raw = `${date}|${description}|${totalCost}|${occurrenceIndex}`;
  let hash = 0;
  for (let i = 0; i < raw.length; i++) hash = (hash * 31 + raw.charCodeAt(i)) | 0;
  return 'asset_csv_' + Math.abs(hash).toString(36);
}

function parseAssetLogCsv(text) {
  const allRows = parseCsvText(text);
  if (allRows.length < 2) return { error: 'Empty or unreadable file - expected the header row plus at least one item.' };
  const header = allRows[0].map((h) => h.trim());
  if (header[0] !== 'Date' || header[1] !== 'Category' || header[2] !== 'Description') {
    return { error: `Doesn't look like an insurance-ready asset register CSV - expected columns Date, Category, Description, Quantity, Total Cost (R), Cost Per Unit (R), got: ${header.join(', ')}.` };
  }
  const items = [];
  let skipped = 0;
  const seenCounts = new Map();
  for (const r of allRows.slice(1)) {
    const [date, categoryLabel, description, quantityStr, totalCostStr] = r;
    if (!date && description === 'TOTAL SYSTEM VALUE') continue; // the export's own trailer row, not a real item
    const totalCost = Number(totalCostStr);
    const quantity = Math.max(1, Number(quantityStr) || 1);
    if (!date || !description || !totalCost || totalCost <= 0) { skipped++; continue; }
    const dupKey = `${date}|${description}|${totalCost}`;
    const occurrenceIndex = seenCounts.get(dupKey) || 0;
    seenCounts.set(dupKey, occurrenceIndex + 1);
    const category = ASSET_CATEGORY_LABELS_REVERSE[(categoryLabel || '').trim().toLowerCase()] || 'other';
    // Best-effort only: the exported CSV never carried wattEach/capacityKwhEach (the capacity-
    // timeline fields) to begin with, so these are pulled back out of the description text when
    // it plainly states them ("JA Solar 620W solar panel", "Hubble AM-2 116Ah 5.5kWh battery") -
    // never invented when the text doesn't say so; left null otherwise, same as adding the row
    // by hand without filling that optional field in.
    const wattMatch = category === 'panel' && description.match(/(\d+(?:\.\d+)?)\s*W\b/i);
    const kwhMatch = category === 'battery' && description.match(/(\d+(?:\.\d+)?)\s*kWh\b/i);
    items.push({
      id: stableAssetCsvId(date, description, totalCost, occurrenceIndex),
      date, category, description, quantity, totalCost,
      capacityKwhEach: kwhMatch ? Number(kwhMatch[1]) : null,
      wattEach: wattMatch ? Number(wattMatch[1]) : null,
    });
  }
  return { items, skipped };
}

function cyclesAtDod(dod) {
  const clamped = Math.max(0.05, Math.min(1, dod));
  return CYCLE_CURVE_C / Math.pow(clamped, CYCLE_CURVE_N);
}

function computeBatteryHealth(batteryLogs, capacityKwh, installDateStr) {
  if (!batteryLogs || batteryLogs.length === 0 || !capacityKwh) return null;
  const sorted = [...batteryLogs].sort((a, b) => (a.date < b.date ? -1 : 1));
  const cumulativeDischargeKwh = sorted.reduce((s, d) => s + (d.dischargeKwh || 0), 0);
  const avgDailyDischarge = cumulativeDischargeKwh / sorted.length;
  const avgDod = Math.max(0.02, Math.min(1, avgDailyDischarge / capacityKwh));

  const lifetimeCyclesAtAvgDod = cyclesAtDod(avgDod);
  const equivalentCyclesUsed = cumulativeDischargeKwh / (capacityKwh * avgDod);
  const cyclesRemaining = Math.max(0, lifetimeCyclesAtAvgDod - equivalentCyclesUsed);
  const healthPct = Math.max(0, Math.min(100, 100 * (1 - equivalentCyclesUsed / lifetimeCyclesAtAvgDod)));

  const spanDays = Math.max(1, daysBetween(new Date(sorted[sorted.length - 1].date), new Date(sorted[0].date)));
  const cyclesPerYear = equivalentCyclesUsed / (spanDays / 365);
  const yearsRemainingByCycles = cyclesPerYear > 0.01 ? cyclesRemaining / cyclesPerYear : null;

  const installDate = installDateStr ? new Date(installDateStr) : new Date(sorted[0].date);
  const yearsSinceInstall = daysBetween(new Date(), installDate) / 365;
  const yearsRemainingByCalendar = Math.max(0, BATTERY_DESIGN_LIFE_YEARS - yearsSinceInstall);

  let yearsRemaining, bindingFactor;
  if (yearsRemainingByCycles === null || yearsRemainingByCalendar < yearsRemainingByCycles) {
    yearsRemaining = yearsRemainingByCalendar;
    bindingFactor = 'calendar age';
  } else {
    yearsRemaining = yearsRemainingByCycles;
    bindingFactor = 'cycle wear';
  }

  const estimatedReplacementDate = new Date(Date.now() + yearsRemaining * 365 * 86400000);

  return {
    daysLogged: sorted.length,
    cumulativeDischargeKwh: round1(cumulativeDischargeKwh),
    avgDod: round1(avgDod * 100),
    lifetimeCyclesAtAvgDod: Math.round(lifetimeCyclesAtAvgDod),
    equivalentCyclesUsed: round1(equivalentCyclesUsed),
    healthPct: round1(healthPct),
    yearsSinceInstall: round1(yearsSinceInstall),
    yearsRemaining: round1(yearsRemaining),
    bindingFactor,
    estimatedReplacementDate,
    spanDays,
  };
}

function cleaningRecommendation(lastCleaned, daysSinceRain) {
  if (!lastCleaned) {
    return { level: 'unknown', message: 'Set a last-cleaned date to get a recommendation.' };
  }
  const days = daysBetween(new Date(), new Date(lastCleaned));
  if (days > 90) {
    return { level: 'due', message: `${days} days since last clean - over 3 months is a reasonable ceiling regardless of rain. Worth cleaning soon.` };
  }
  if (days > 60 && daysSinceRain !== null && daysSinceRain > 14) {
    return { level: 'due', message: `${days} days since last clean and ${daysSinceRain} days since meaningful rain - dust has likely built up with nothing to wash it off.` };
  }
  if (daysSinceRain !== null && daysSinceRain > 21) {
    return { level: 'watch', message: `${daysSinceRain} days without meaningful rain - worth keeping an eye on output even though it's only been ${days} days since cleaning.` };
  }
  return { level: 'ok', message: `${days} days since last clean, ${daysSinceRain !== null ? daysSinceRain + ' days since rain' : 'rain data unavailable'} - no action needed yet.` };
}

// --- Panel compatibility checker (Settings > System) -----------------------------------------
// A pure "what-if" calculator, not a panel-spec lookup: it never guesses a panel's own numbers.
// Brand/watt/count are required; Voc/Isc are optional and must come from the panel's own
// datasheet if supplied - the voltage/current checks below simply don't run without them, rather
// than falling back to an assumed value. It reads settings/inverter-model figures that are
// already verified elsewhere in this file (mpptLimitWatts, INVERTER_SPEC_FAMILIES) but never
// writes anything back to solar.arrays.

// mpptVoltageRange on an inverter-model record looks like "150-425V" - pull out the two numbers.
function parseRangeV(rangeStr) {
  if (!rangeStr) return null;
  const m = String(rangeStr).match(/([\d.]+)\s*-\s*([\d.]+)/);
  if (!m) return null;
  return { min: Number(m[1]), max: Number(m[2]) };
}

// maxPvIscCurrent looks like "44+44+44A" (one figure per MPPT, same order as mpptCount) - pull
// out the single per-string ceiling (they're always equal across strings on every model in
// INVERTER_SPEC_FAMILIES today, so the first figure is the per-string figure).
function parsePerStringA(ampStr) {
  if (!ampStr) return null;
  const m = String(ampStr).match(/([\d.]+)/);
  return m ? Number(m[1]) : null;
}

// existingWatts/existingVoc: what's already committed to the target string, when mode === 'add' -
// existingWatts is computable directly from solar.arrays (watt*count is already stored per array),
// but existingVoc isn't (arrays don't store Voc), so the caller passes whatever the person typed
// in for "what the existing string already stacks to," left at 0 if they didn't supply one - the
// voltage check then only reflects the new panels' own contribution, same as mode === 'new'.
function computePanelCompatibility({ watt, count, voc, isc, mpptLimitWatts, model, mode, existingWatts = 0, existingVoc = 0 }) {
  const newWatts = watt * count;
  const totalWatts = existingWatts + newWatts;
  const checks = [];
  let verdict = 'compatible';

  // 1. Power budget against the per-MPPT ceiling - always computable, the one check that never
  // depends on optional panel-datasheet fields.
  if (mpptLimitWatts) {
    if (totalWatts > mpptLimitWatts) {
      verdict = 'incompatible';
      checks.push({ ok: false, label: 'Power budget', detail: `${totalWatts.toLocaleString()}W total exceeds the ${mpptLimitWatts.toLocaleString()}W per-MPPT limit - the inverter will clip the excess rather than lose the panels, but you're paying for capacity it can't use.` });
    } else {
      const pctOfLimit = Math.round((totalWatts / mpptLimitWatts) * 100);
      checks.push({ ok: true, label: 'Power budget', detail: `${totalWatts.toLocaleString()}W total is ${pctOfLimit}% of the ${mpptLimitWatts.toLocaleString()}W per-MPPT limit.` });
    }
  }

  // 2. Voltage stacking against the inverter model's MPPT voltage window - only if Voc was given.
  if (voc) {
    const stringVoc = existingVoc + voc * count;
    const range = model ? parseRangeV(model.mpptVoltageRange) : null;
    if (range) {
      if (stringVoc > range.max) {
        verdict = 'incompatible';
        checks.push({ ok: false, label: 'String voltage (Voc)', detail: `Stacks to ${Math.round(stringVoc)}V Voc, above this model's ${range.max}V MPPT ceiling - risk of inverter shutdown or damage in cold weather, when Voc runs highest.` });
      } else if (stringVoc < range.min) {
        verdict = 'incompatible';
        checks.push({ ok: false, label: 'String voltage (Voc)', detail: `Stacks to only ${Math.round(stringVoc)}V Voc, below this model's ${range.min}V MPPT floor - the string may fail to start tracking, especially at low light.` });
      } else {
        checks.push({ ok: true, label: 'String voltage (Voc)', detail: `Stacks to ${Math.round(stringVoc)}V Voc, within this model's ${range.min}-${range.max}V MPPT window.` });
      }
    }
  }

  // 3. Per-string current against the inverter model's max PV Isc - only if Isc was given.
  // Caveat: this is the per-STRING figure for one MPPT on its own. Wiring two strings in
  // parallel onto a single MPPT roughly doubles the current the inverter sees, which this
  // calculator has no way to know about - worth rechecking by hand if that's the wiring.
  if (isc) {
    const perStringA = model ? parsePerStringA(model.maxPvIscCurrent) : null;
    if (perStringA) {
      if (isc > perStringA) {
        verdict = 'incompatible';
        checks.push({ ok: false, label: 'String current (Isc)', detail: `${isc}A Isc exceeds this model's ${perStringA}A per-string ceiling, assuming this string has its own MPPT.` });
      } else {
        checks.push({ ok: true, label: 'String current (Isc)', detail: `${isc}A Isc is within this model's ${perStringA}A per-string ceiling, assuming this string has its own MPPT. Two strings paralleled onto one MPPT roughly double the current seen there - recheck against ${perStringA}A if that's the wiring.` });
      }
    }
  }

  let recommendation;
  if (verdict === 'incompatible') {
    recommendation = mode === 'add'
      ? 'Start a new string on a free MPPT instead of adding to this one, or reduce the panel count so the combined string stays within the limits above.'
      : 'Reduce the panel count, or split them across more than one MPPT/string so each stays within the limits above.';
  } else {
    recommendation = mode === 'add'
      ? 'Safe to add to the existing string, based on the figures entered.'
      : 'Safe to wire as a new string on a free MPPT, based on the figures entered.';
  }

  return { verdict, checks, recommendation, totalWatts };
}

const LUX_COLS = {
  time: 'Time',
  soc: 'SOC(%)',
  pv1: 'ePv1Day',
  pv2: 'ePv2Day',
  pv3: 'ePv3Day',
  chg: 'eChgDay',
  disChg: 'eDisChgDay',
  toGrid: 'eToGridDay',
  toUser: 'eToUserDay',
  load: 'pLoad',
};

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function inferCategory(pvKwh, capacityKw) {
  if (!capacityKw || capacityKw <= 0) {
    if (pvKwh >= 12) return 'Clear';
    if (pvKwh >= 6) return 'Overcast';
    return 'Rain';
  }
  const estimatedClear = capacityKw * 4.5;
  const ratio = pvKwh / estimatedClear;
  if (ratio >= 0.65) return 'Clear';
  if (ratio >= 0.32) return 'Overcast';
  return 'Rain';
}

// Parses one Luxpower-style workbook (xls/xlsx/csv). Each sheet is treated as one day of
// 5-10 minute interval readings. Returns per-day summaries plus per-hour load samples
// (hour -> array of instantaneous pLoad watt readings) for building a usage profile.
function parseLuxpowerWorkbook(arrayBuffer, capacityKw) {
  const wb = XLSX.read(arrayBuffer, { type: 'array', cellDates: false });
  const days = [];
  const hourlyWattSamples = Array.from({ length: 24 }, () => []);
  const hourlyPvKwh = Array(24).fill(0);

  wb.SheetNames.forEach((sheetName) => {
    const sheet = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null });
    if (!rows || rows.length < 2) return;
    const headers = rows[0].map((h) => (h == null ? '' : String(h).trim()));
    const idx = {};
    Object.entries(LUX_COLS).forEach(([key, label]) => {
      idx[key] = headers.indexOf(label);
    });
    if (idx.pv1 === -1 && idx.pv2 === -1 && idx.pv3 === -1) return;

    const dataRows = rows.slice(1).filter((r) => r && r.length);
    if (dataRows.length === 0) return;

    let pvMax = 0, chgMax = 0, disChgMax = 0, toGridMax = 0, toUserMax = 0;
    let firstTime = null;
    let prevPv = null;

    dataRows.forEach((r) => {
      const pv = num(r[idx.pv1]) + num(r[idx.pv2]) + num(r[idx.pv3]);
      if (pv > pvMax) pvMax = pv;
      if (idx.chg !== -1) chgMax = Math.max(chgMax, num(r[idx.chg]));
      if (idx.disChg !== -1) disChgMax = Math.max(disChgMax, num(r[idx.disChg]));
      if (idx.toGrid !== -1) toGridMax = Math.max(toGridMax, num(r[idx.toGrid]));
      if (idx.toUser !== -1) toUserMax = Math.max(toUserMax, num(r[idx.toUser]));

      if (idx.time !== -1 && r[idx.time]) {
        const t = String(r[idx.time]);
        if (!firstTime) firstTime = t;
        const match = t.match(/(\d{1,2}):(\d{2})/);
        const hour = match ? Math.min(23, Math.max(0, parseInt(match[1], 10))) : null;
        if (hour !== null && idx.load !== -1) {
          hourlyWattSamples[hour].push(num(r[idx.load]));
        }
        if (hour !== null && prevPv !== null) {
          const delta = pv - prevPv;
          if (delta > 0 && delta < 5) hourlyPvKwh[hour] += delta; // ignore resets/glitches
        }
      }
      prevPv = pv;
    });

    let date = /^\d{4}-\d{2}-\d{2}$/.test(sheetName) ? sheetName : null;
    if (!date && firstTime) {
      const dm = firstTime.match(/(\d{4})[/-](\d{2})[/-](\d{2})/);
      if (dm) date = `${dm[1]}-${dm[2]}-${dm[3]}`;
    }
    if (!date) return;

    const loadKwh = Math.max(0, pvMax + disChgMax + toUserMax - chgMax - toGridMax);
    const category = inferCategory(pvMax, capacityKw);

    days.push({
      date,
      pvKwh: round1(pvMax),
      loadKwh: round1(loadKwh),
      gridImportKwh: round1(toUserMax),
      gridExportKwh: round1(toGridMax),
      chgKwh: round1(chgMax),
      disChgKwh: round1(disChgMax),
      category,
      sampleCount: dataRows.length,
    });
  });

  return { days, hourlyWattSamples, hourlyPvKwh };
}

function readFileAsArrayBuffer(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsArrayBuffer(file);
  });
}

// For warranty-receipt uploads: reads the file and returns just the base64 payload (stripping
// the "data:<mime>;base64," prefix FileReader's readAsDataURL adds), since the backend stores
// receipts as plain base64 in JSON rather than multipart form data.
function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result || '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx === -1 ? result : result.slice(commaIdx + 1));
    };
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

const WARRANTY_CATEGORIES = [
  { id: 'inverter', label: 'Inverter' },
  { id: 'battery', label: 'Battery' },
  { id: 'panels', label: 'Panels' },
  { id: 'dongle', label: 'Dongle / logger' },
  { id: 'other', label: 'Other' },
];

const WARRANTY_FORM_DEFAULT = { category: 'inverter', label: '', serialNumber: '', purchaseDate: '', seller: '', notes: '' };

// Neutral record-keeping labels only - not a claim about what SARS accepts as deductible or
// how to categorise expenses for tax purposes. This is just a photo/paper-trail keeper so a
// bill isn't lost before tax time; any actual tax treatment is between the user and SARS/their
// accountant.
const BILLS_CATEGORIES = [
  { id: 'electricity', label: 'Electricity' },
  { id: 'municipal', label: 'Municipal / rates' },
  { id: 'maintenance', label: 'Maintenance / repairs' },
  { id: 'insurance', label: 'Insurance' },
  { id: 'other', label: 'Other' },
];

const BILLS_FORM_DEFAULT = { category: 'electricity', vendor: '', amount: '', billDate: '', notes: '' };

// Parses a monthly PV export ("Multi Column Chart Data" style: a Month column plus an
// E_pv_all(kWh)-style column). Works across sheets in case the export splits years.
// Parses a "Multi Column Chart Data" style Luxpower export with per-string monthly columns
// (E_pv1(kWh), E_pv2(kWh), ... - detected dynamically so it works with any number of strings).
// Also captures E_pv_all(kWh) as the combined total where present.
function parseMultiStringMonthlyWorkbook(arrayBuffer) {
  const wb = XLSX.read(arrayBuffer, { type: 'array', cellDates: false });
  const results = [];
  wb.SheetNames.forEach((sheetName) => {
    const sheet = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null });
    if (!rows || rows.length < 2) return;
    const headers = rows[0].map((h) => (h == null ? '' : String(h).trim()));
    const monthIdx = headers.findIndex((h) => /^month$/i.test(h));
    const allIdx = headers.findIndex((h) => /E_pv_all/i.test(h));
    const stringCols = [];
    headers.forEach((h, i) => {
      const m = h.match(/^E_pv(\d+)\s*\(kWh\)$/i);
      if (m) stringCols.push({ idx: i, key: 'pv' + m[1] });
    });
    if (monthIdx === -1 || stringCols.length === 0) return;
    rows.slice(1).forEach((r) => {
      if (!r || r[monthIdx] == null) return;
      const s = String(r[monthIdx]).trim();
      const m = s.match(/(\d{4})[-/](\d{1,2})/);
      if (!m) return;
      const monthKey = `${m[1]}-${String(Number(m[2])).padStart(2, '0')}`;
      const entry = { month: monthKey };
      stringCols.forEach((c) => {
        entry[c.key] = round1(num(r[c.idx]));
      });
      entry.total = allIdx !== -1 ? round1(num(r[allIdx])) : round1(stringCols.reduce((sum, c) => sum + entry[c.key], 0));
      results.push(entry);
    });
  });
  const byMonth = new Map();
  results.forEach((r) => byMonth.set(r.month, r));
  return Array.from(byMonth.values()).sort((a, b) => (a.month < b.month ? -1 : 1));
}

export default function PowerDashboard() {
  // 'instrument' | 'flow' | 'daylight' - the layout/choreography choice only, see UI_THEME_META above.
  const [uiTheme, setUiTheme] = useState('instrument');
  // 'dark' | 'light' - the color choice, independent of uiTheme now that every theme has both
  // (see UI_THEME_COLORS above). Each theme used to be locked to one color mode (Daylight = light,
  // the other two = always dark); this is what makes "switch to light mode" and "switch to dark
  // mode" work no matter which of the 3 layouts is selected.
  const [uiMode, setUiMode] = useState('dark');
  const isLightUi = uiMode === 'light'; // used for a couple of shadow tweaks below
  const [useLiveHa, setUseLiveHa] = useState(false);
  const [haSetupDone, setHaSetupDone] = useState(false);
  const [haPrefix, setHaPrefix] = useState('deye_inverter');
  const [haConfig, setHaConfig] = useState({
    batterySoc: '', pv1Power: '', pv2Power: '', pv3Power: '', pvTotalPower: '', loadPower: '',
    batteryChargePower: '', batteryDischargePower: '', gridImportPower: '', gridExportPower: '', pvTodayTotal: '',
  });
  const [haStatus, setHaStatus] = useState({ lastFetch: null, error: '' });
  const [liveData, setLiveData] = useState({});
  // Direct Deye-dongle connection state (Solarman V5 over WiFi, no separate HACS integration
  // needed) - see server.cjs for the actual protocol client this talks to.
  // 'deye' | 'sunsynk' | 'luxpower' - whichever is selected is both what the setup card below
  // edits AND the one the backend actively polls/publishes (server.cjs's activeBrand). Each
  // brand remembers its own connection config independently, so switching back doesn't lose
  // what was already entered for the other two.
  const [inverterBrand, setInverterBrand] = useState('deye');
  const [inverterConn, setInverterConn] = useState({
    ip: '', port: 8899, loggerSerial: '', slaveId: 1, datalogSerial: '', inverterSerial: '', connectionMethod: 'wifi',
    cloud: { email: '', password: '', appId: '', appSecret: '', region: 'eu1', deviceSn: '', passwordSet: false, appSecretSet: false, tokenValid: false },
    link2: { port: 502 },
  });
  const [inverterConfigured, setInverterConfigured] = useState(false);
  const [inverterTesting, setInverterTesting] = useState(false);
  const [inverterTestResult, setInverterTestResult] = useState(null); // { raw, decoded } | { error }
  // Feedback for "Save & use this connection" below - that save was silent before (it worked,
  // but nothing on screen ever said so, which read as broken). { ok: true } | { ok: false } | null.
  const [inverterSaveFeedback, setInverterSaveFeedback] = useState(null);
  // TEMPORARY diagnostic state (see scanLink2RegistersApi / the server.cjs route it calls).
  const [link2ScanRunning, setLink2ScanRunning] = useState(false);
  const [link2ScanResult, setLink2ScanResult] = useState(null); // { nonZero, registers, failures, scannedRange } | { error }
  const [inverterBatterySignConfirmed, setInverterBatterySignConfirmed] = useState(false);
  const [inverterDiscovering, setInverterDiscovering] = useState(false);
  const [inverterDiscoveryResult, setInverterDiscoveryResult] = useState(null); // { found, ip, changed } | { found: false, reason } | { error }
  const [inverterDiscoveryStatus, setInverterDiscoveryStatus] = useState(null); // last known health from the backend (auto-rediscovery too)
  const [showManualHaMapping, setShowManualHaMapping] = useState(false);
  // Warranty records (receipts + serial numbers) - metadata and files both live server-side
  // under /data, so they survive restarts/updates the same way the rest of this app's
  // historical data does, and aren't lost if a phone with the only photo of a receipt is lost.
  const [warrantyItems, setWarrantyItems] = useState([]);
  const [warrantyForm, setWarrantyForm] = useState(WARRANTY_FORM_DEFAULT);
  const [warrantyPendingFile, setWarrantyPendingFile] = useState(null); // File object, not yet uploaded
  const [warrantyEditingId, setWarrantyEditingId] = useState(null);
  const [warrantySaving, setWarrantySaving] = useState(false);
  const [warrantyError, setWarrantyError] = useState('');

  const [billsItems, setBillsItems] = useState([]);
  const [billsForm, setBillsForm] = useState(BILLS_FORM_DEFAULT);
  const [billsPendingFile, setBillsPendingFile] = useState(null); // File object, not yet uploaded
  const [billsEditingId, setBillsEditingId] = useState(null);
  const [billsSaving, setBillsSaving] = useState(false);
  const [billsError, setBillsError] = useState('');
  const [soc, setSoc] = useState(50);
  const [rainDay, setRainDay] = useState(false);
  const [appliances, setAppliances] = useState(DEFAULT_APPLIANCES);
  const [selected, setSelected] = useState({});
  const [loaded, setLoaded] = useState(false);
  const [now, setNow] = useState(new Date());
  const [location, setLocation] = useState({ lat: null, lon: null });
  useEffect(() => {
    fetchLocation().then((loc) => { if (loc) setLocation(loc); });
  }, []);
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  // Pending change when the inverter-model dropdown (see DEYE_SG02LP1_FAMILY) is switched to a
  // model whose inverterKw/mpptLimitWatts differ from the current settings - held here rather than
  // applied immediately so a customized value never gets silently overwritten.
  const [pendingModelSpecApply, setPendingModelSpecApply] = useState(null); // { modelId, inverterKw, mpptLimitWatts } | null
  const [solar, setSolar] = useState(DEFAULT_SOLAR);
  const [daysSinceRain, setDaysSinceRain] = useState(7);
  const [newLoadName, setNewLoadName] = useState('');
  const [newLoadKwh, setNewLoadKwh] = useState('');
  const [newLoadIcon, setNewLoadIcon] = useState('zap');
  const [switchEntities, setSwitchEntities] = useState([]);
  const [sensorEntities, setSensorEntities] = useState([]);
  const [detectedDevices, setDetectedDevices] = useState([]);
  const [selectedDetected, setSelectedDetected] = useState({});
  const [entitySearchOpen, setEntitySearchOpen] = useState(null);
  const [lightEntities, setLightEntities] = useState([]);
  const [automationRules, setAutomationRules] = useState([]);
  const [newRule, setNewRule] = useState({
    name: '', enabled: true, triggerType: 'batteryBelow', triggerValue: '50',
    action: 'turnOn', targetEntities: [], warningDurationMin: '5',
    applianceKey: '', dailyCapKwh: '3', excessOverrideWatts: '200', batterySafetyFloorPct: '30',
  });
  const [newArrayName, setNewArrayName] = useState('');
  const [newArrayCount, setNewArrayCount] = useState('');
  const [newArrayWatt, setNewArrayWatt] = useState('');
  const [manualForecast, setManualForecast] = useState([
    { label: 'Today', category: 'Clear' },
    { label: 'Tomorrow', category: 'Clear' },
    { label: 'Day 3', category: 'Overcast' },
    { label: 'Day 4', category: 'Clear' },
  ]);
  const [newArrayString, setNewArrayString] = useState('');
  const [weatherForecastStatus, setWeatherForecastStatus] = useState({ fetched: null, error: null });
  const [currentWeather, setCurrentWeather] = useState(null);
  const [yieldedToday, setYieldedToday] = useState('');
  const [generationHistory, setGenerationHistory] = useState([]);
  const [logKwhInput, setLogKwhInput] = useState('');
  const [logDateInput, setLogDateInput] = useState(() => new Date().toISOString().slice(0, 10));
  const [logCategoryInput, setLogCategoryInput] = useState('Clear');
  const [cookMeal, setCookMeal] = useState('ribs');
  const [cookStartTime, setCookStartTime] = useState(() => {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  });
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');
  const [importSummary, setImportSummary] = useState([]);
  const [hourlyWattSum, setHourlyWattSum] = useState(() => Array(24).fill(0));
  const [hourlyWattCount, setHourlyWattCount] = useState(() => Array(24).fill(0));
  const [profileDayCount, setProfileDayCount] = useState(0);
  const [hourlyPvSum, setHourlyPvSum] = useState(() => Array(24).fill(0));
  const [liveHourlyUsage, setLiveHourlyUsage] = useState(null);
  const [backfillMonth, setBackfillMonth] = useState('');
  const [backfillPv1, setBackfillPv1] = useState('');
  const [backfillPv2, setBackfillPv2] = useState('');
  const [backfillGridKwh, setBackfillGridKwh] = useState('');
  const [webhookStatus, setWebhookStatus] = useState({});
  const [monthlyGeneration, setMonthlyGeneration] = useState([]);
  const [batteryLogs, setBatteryLogs] = useState([]);
  const [batteryInstallDate, setBatteryInstallDate] = useState('2026-08-18');
  const [assetLog, setAssetLog] = useState(DEFAULT_ASSET_LOG);
  // Requests from "Inverter specifications" for a brand/model that isn't researched yet (see
  // INVERTER_SPEC_FAMILIES) - just a visible list for now, newest first, not sent anywhere.
  const [modelRequests, setModelRequests] = useState([]);
  const [newModelRequestText, setNewModelRequestText] = useState('');
  // Panel compatibility checker (Settings > System, next to "Inverter specifications") - a pure
  // what-if calculator, never written to solar.arrays. See computePanelCompatibility above.
  const [panelCheckBrand, setPanelCheckBrand] = useState('');
  const [panelCheckWatt, setPanelCheckWatt] = useState('');
  const [panelCheckCount, setPanelCheckCount] = useState('');
  const [panelCheckVoc, setPanelCheckVoc] = useState('');
  const [panelCheckIsc, setPanelCheckIsc] = useState('');
  const [panelCheckMode, setPanelCheckMode] = useState('new'); // 'new' string on a free MPPT, or 'add' to an existing one
  const [panelCheckTargetString, setPanelCheckTargetString] = useState('');
  const [panelCheckExistingVoc, setPanelCheckExistingVoc] = useState('');
  const [newAsset, setNewAsset] = useState({ date: '', category: 'battery', description: '', quantity: '1', totalCost: '', capacityKwhEach: '', wattEach: '' });
  const [assetCsvImporting, setAssetCsvImporting] = useState(false);
  const [assetCsvResult, setAssetCsvResult] = useState(null); // { addedCount, dupCount, skipped, totalRows } | { error }
  const [expansionKw, setExpansionKw] = useState('');
  const [pvViewMode, setPvViewMode] = useState('combined');
  const [eskomToken, setEskomToken] = useState('');
  const [eskomAreaId, setEskomAreaId] = useState('');
  const [eskomAreaName, setEskomAreaName] = useState('');
  const [eskomSearchText, setEskomSearchText] = useState('');
  const [eskomSearchResults, setEskomSearchResults] = useState([]);
  const [eskomStatus, setEskomStatus] = useState(null);
  const [notifyService, setNotifyServiceState] = useState('');
  const [notifyServiceOptions, setNotifyServiceOptions] = useState([]);
  const [activeTab, setActiveTab] = useState('overview');
  // Which single section of the Settings ("System") tab's accordion is expanded - one at a time,
  // matching how the existing Appearance picker's own 3-looks grouping already reads. Starts on
  // the connection card since that's the one most likely to need attention right after an update
  // like this one (new Link2 option); any section collapses the rest when opened.
  const [openSettingsSection, setOpenSettingsSection] = useState('connection');
  // Which single method's instructions are expanded within the Settings > "Dongle connection
  // guide" accordion section - same one-at-a-time pattern as openSettingsSection, just one level
  // deeper and independent of it (switching Settings sections doesn't reset which guide is open).
  const [openConnectionGuideMethod, setOpenConnectionGuideMethod] = useState(null);
  const [apiKey, setApiKey] = useState(null);
  // Settings > "Remote access" - local management of who can reach /remote from outside the home
  // network (e.g. through a Tailscale Funnel URL). remoteUsers mirrors the server's publicRemoteUser
  // shape ({id, name, confirmed, webAuthnCount, sessions: [{id, createdAt, userAgent}]}) - never a
  // password/TOTP secret, which the server never sends back here either.
  const [remoteUsers, setRemoteUsers] = useState([]);
  const [remoteUsersLoading, setRemoteUsersLoading] = useState(true);
  const [openRemoteGuideStep, setOpenRemoteGuideStep] = useState(null);
  const [newRemotePersonName, setNewRemotePersonName] = useState('');
  const [newRemotePersonPassword, setNewRemotePersonPassword] = useState('');
  const [remotePersonBusy, setRemotePersonBusy] = useState(false);
  const [remotePersonError, setRemotePersonError] = useState(null);
  // Set right after a person is created (holds the QR/secret so they can enrol their authenticator
  // app) until the 6-digit code they generate from it is confirmed - never persisted, never re-shown.
  const [pendingRemoteEnrollment, setPendingRemoteEnrollment] = useState(null);
  const [remoteConfirmCode, setRemoteConfirmCode] = useState('');
  const [remoteConfirmBusy, setRemoteConfirmBusy] = useState(false);
  const [remoteConfirmError, setRemoteConfirmError] = useState(null);
  // Two-step "click again to confirm" for removing a person or revoking a single session, matching
  // this add-on's generally click-to-act style elsewhere without a modal for something this final.
  const [remoteArmedDelete, setRemoteArmedDelete] = useState(null); // `user:${id}` or `session:${id}`
  const [efficiencyUpliftPct, setEfficiencyUpliftPct] = useState('0');
  const [monthlyPvByString, setMonthlyPvByString] = useState([]);
  const [capturedPvLog, setCapturedPvLog] = useState({});
  const [stringImporting, setStringImporting] = useState(false);
  const [stringImportError, setStringImportError] = useState('');
  const [roiSettings, setRoiSettings] = useState({
    systemCost: 0,
    currency: 'R',
    tariff: 3.0,
    feedInRate: 0,
    selfConsumptionPct: 90,
    installMonth: '',
  });

  // Importing history from the older Power Dashboard / Solar add-on (same HA instance, but a
  // separate add-on with its own isolated data folder - there's no file-system access between
  // the two, so this reads a storage.json file Jon exports from that add-on by hand, built the
  // same client-side way the Luxpower workbook import above already works: parse, show exactly
  // what was found vs what's already here, let him pick what to bring in, merge into the SAME
  // React state the rest of this app already uses (so it's saved via the existing storage.set
  // effects below, no separate backend endpoint needed).
  const [pdImportFile, setPdImportFile] = useState(null); // { name, parsed } - kept so re-ticking checkboxes doesn't need a re-upload
  const [pdImportPreview, setPdImportPreview] = useState(null); // [{ key, label, group, found, note, defaultSelected }] | { error }
  const [pdImportSelected, setPdImportSelected] = useState({});
  const [pdImportReading, setPdImportReading] = useState(false);
  const [pdImportResult, setPdImportResult] = useState(null);
  const [pdImportCommitting, setPdImportCommitting] = useState(false); // daily-capture-log/legacy-park rows need a server round trip, unlike the rest of this which is pure client state

  // Full backup export/restore (everything under this add-on's own /data, zipped) - see the
  // matching /api/backup/* endpoints for why this is a whole-folder zip rather than just
  // storage.json (warranty receipts are separate files on disk, not inline in there).
  const [backupExporting, setBackupExporting] = useState(false);
  const [backupRestoring, setBackupRestoring] = useState(false);
  const [backupResult, setBackupResult] = useState(null); // { error } | { restoredCount, skipped, preRestoreSnapshot, warning }
  const [backupRestoreConfirming, setBackupRestoreConfirming] = useState(null); // the File, once chosen, awaiting the "yes, really restore" confirmation
  const [crossTabNotice, setCrossTabNotice] = useState(null); // a short note that needs to survive an auto tab-switch (e.g. dropping a .json on "Restore from backup")

  async function handleBackupExport() {
    setBackupExporting(true);
    setBackupResult(null);
    try {
      const res = await fetch('api/backup/export');
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setBackupResult({ error: body.error || `Export failed (${res.status})` });
        return;
      }
      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') || '';
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match ? match[1] : `deye-solar-backup-${Date.now()}.zip`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setBackupResult({ error: `Export failed: ${e.message}` });
    } finally {
      setBackupExporting(false);
    }
  }

  async function handleBackupRestoreConfirmed(file) {
    setBackupRestoreConfirming(null);
    setBackupRestoring(true);
    setBackupResult(null);
    try {
      const fileBase64 = await readFileAsBase64(file);
      const res = await fetch('api/backup/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileBase64 }),
      });
      const body = await res.json().catch(() => ({}));
      setBackupResult(res.ok ? body : { error: body.error || `Restore failed (${res.status})` });
    } catch (e) {
      setBackupResult({ error: `Restore failed: ${e.message}` });
    } finally {
      setBackupRestoring(false);
    }
  }

  const C = (UI_THEME_COLORS[uiTheme] && UI_THEME_COLORS[uiTheme][uiMode]) || INSTRUMENT_COLORS;

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    async function load() {
      try {
        const res = await storage.get('appliance-estimates');
        if (res && res.value) {
          const saved = JSON.parse(res.value);
          const merged = {};
          Object.keys(saved).forEach((k) => {
            const base = DEFAULT_APPLIANCES[k];
            merged[k] = base ? { ...base, ...saved[k], label: saved[k].label || base.label, icon: saved[k].icon || base.icon } : saved[k];
          });
          setAppliances(merged);
        }
      } catch (e) {}
      try {
        const res2 = await storage.get('last-soc');
        if (res2 && res2.value) setSoc(Number(res2.value));
      } catch (e) {}
      try {
        const res3 = await storage.get('system-settings');
        if (res3 && res3.value) setSettings({ ...DEFAULT_SETTINGS, ...JSON.parse(res3.value) });
      } catch (e) {}
      try {
        const res4 = await storage.get('solar-setup');
        if (res4 && res4.value) setSolar({ ...DEFAULT_SOLAR, ...JSON.parse(res4.value) });
      } catch (e) {}
      try {
        const res5 = await storage.get('weather-manual');
        if (res5 && res5.value) {
          const w = JSON.parse(res5.value);
          if (w.manualForecast) setManualForecast(w.manualForecast);
          if (typeof w.daysSinceRain === 'number') setDaysSinceRain(w.daysSinceRain);
        }
      } catch (e) {}
      try {
        const res6 = await storage.get('generation-history');
        if (res6 && res6.value) setGenerationHistory(JSON.parse(res6.value));
      } catch (e) {}
      let resolvedUiTheme = 'instrument';
      try {
        const resUiTheme = await storage.get('ui-theme-pref');
        if (resUiTheme && resUiTheme.value && UI_THEME_COLORS[resUiTheme.value]) {
          resolvedUiTheme = resUiTheme.value;
          setUiTheme(resUiTheme.value);
        } else {
          // Migrate the old binary light/dark preference (pre-v0.4.0) rather than silently
          // resetting someone's chosen look - 'light' maps to the one light option, 'dark' to
          // the closest-to-before dark option.
          const resOldTheme = await storage.get('theme-pref');
          if (resOldTheme && resOldTheme.value === 'light') { resolvedUiTheme = 'daylight'; setUiTheme('daylight'); }
          else if (resOldTheme && resOldTheme.value === 'dark') { resolvedUiTheme = 'instrument'; setUiTheme('instrument'); }
        }
      } catch (e) {}
      try {
        const resUiMode = await storage.get('ui-mode-pref');
        if (resUiMode && (resUiMode.value === 'dark' || resUiMode.value === 'light')) {
          setUiMode(resUiMode.value);
        } else {
          // No explicit mode saved yet (pre-light/dark-split install). Derive a default that
          // matches what the person already saw rather than surprising them: Daylight used to be
          // the only light look, so carry that forward; the other two were always dark.
          setUiMode(resolvedUiTheme === 'daylight' ? 'light' : 'dark');
        }
      } catch (e) {}
      try {
        const resPvMode = await storage.get('pv-view-mode');
        if (resPvMode && resPvMode.value) setPvViewMode(resPvMode.value);
      } catch (e) {}
      try {
        const resTab = await storage.get('active-tab');
        // 'warranty' was its own top-level tab before 0.13.22 - it now lives inside System
        // settings, so anyone upgrading with that tab remembered as active gets sent to System
        // instead of landing on a now-nonexistent tab with a blank content area.
        if (resTab && resTab.value) setActiveTab(resTab.value === 'warranty' ? 'system' : resTab.value);
      } catch (e) {}
      try {
        const resTok = await storage.get('eskom-token');
        if (resTok && resTok.value) setEskomToken(resTok.value);
        const resArea = await storage.get('eskom-area-id');
        if (resArea && resArea.value) setEskomAreaId(resArea.value);
        const resAreaName = await storage.get('eskom-area-name');
        if (resAreaName && resAreaName.value) setEskomAreaName(resAreaName.value);
      } catch (e) {}
      try {
        const resNotify = await storage.get('notify-service');
        if (resNotify && resNotify.value) setNotifyServiceState(resNotify.value);
      } catch (e) {}
      try {
        const resHa = await storage.get('ha-live-config');
        if (resHa && resHa.value) {
          const h = JSON.parse(resHa.value);
          if (h.haConfig) setHaConfig(h.haConfig);
          if (typeof h.useLiveHa === 'boolean') setUseLiveHa(h.useLiveHa);
          if (typeof h.haSetupDone === 'boolean') setHaSetupDone(h.haSetupDone);
          if (h.haPrefix) setHaPrefix(h.haPrefix);
        }
      } catch (e) {}
      try {
        const res8 = await storage.get('usage-profile');
        if (res8 && res8.value) {
          const p = JSON.parse(res8.value);
          if (Array.isArray(p.hourlyWattSum)) setHourlyWattSum(p.hourlyWattSum);
          if (Array.isArray(p.hourlyWattCount)) setHourlyWattCount(p.hourlyWattCount);
          if (typeof p.profileDayCount === 'number') setProfileDayCount(p.profileDayCount);
          if (Array.isArray(p.hourlyPvSum)) setHourlyPvSum(p.hourlyPvSum);
        }
      } catch (e) {}
      try {
        const res9 = await storage.get('monthly-pv-generation');
        if (res9 && res9.value) setMonthlyGeneration(JSON.parse(res9.value));
      } catch (e) {}
      try {
        const res11 = await storage.get('battery-cycle-log');
        if (res11 && res11.value) {
          const b = JSON.parse(res11.value);
          if (Array.isArray(b.logs)) setBatteryLogs(b.logs);
          if (b.installDate) setBatteryInstallDate(b.installDate);
        }
      } catch (e) {}
      try {
        const res12 = await storage.get('asset-log');
        if (res12 && res12.value) setAssetLog(JSON.parse(res12.value));
      } catch (e) {}
      try {
        const resReqs = await storage.get('model-support-requests');
        if (resReqs && resReqs.value) setModelRequests(JSON.parse(resReqs.value));
      } catch (e) {}
      try {
        const resRules = await storage.get('automation-rules');
        if (resRules && resRules.value) {
          const parsed = JSON.parse(resRules.value);
          if (Array.isArray(parsed.rules)) setAutomationRules(parsed.rules);
        }
      } catch (e) {}
      try {
        const res10 = await storage.get('roi-settings');
        if (res10 && res10.value) setRoiSettings((prev) => ({ ...prev, ...JSON.parse(res10.value) }));
      } catch (e) {}
      try {
        const res13 = await storage.get('monthly-pv-by-string');
        if (res13 && res13.value) setMonthlyPvByString(JSON.parse(res13.value));
      } catch (e) {}
      try {
        const brand = (await fetchActiveInverterBrand()) || 'deye';
        setInverterBrand(brand);
        const cfg = await fetchInverterConfig(brand);
        if (cfg) {
          setInverterConn({
            ip: cfg.ip || '',
            port: cfg.port || (brand === 'luxpower' ? 8000 : 8899),
            loggerSerial: cfg.loggerSerial || '',
            slaveId: cfg.slaveId || 1,
            datalogSerial: cfg.datalogSerial || '',
            inverterSerial: cfg.inverterSerial || '',
            connectionMethod: cfg.connectionMethod || 'wifi',
            cloud: cloudConnFromCfg(cfg),
            link2: link2ConnFromCfg(cfg),
          });
          setInverterConfigured(!!cfg.configured);
          if (cfg.batteryPowerSign) setInverterBatterySignConfirmed(true);
        }
        setInverterDiscoveryStatus(await fetchDiscoveryStatusApi(brand));
      } catch (e) {}
      try {
        const res = await fetch('api/warranty/items');
        if (res.ok) setWarrantyItems(await res.json());
      } catch (e) {}
      try {
        const res = await fetch('api/bills/items');
        if (res.ok) setBillsItems(await res.json());
      } catch (e) {}
      setLoaded(true);
    }
    load();
  }, []);

  useEffect(() => {
    if (!loaded) return;
    storage.set('appliance-estimates', JSON.stringify(appliances)).catch(() => {});
  }, [appliances, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('last-soc', String(soc)).catch(() => {});
  }, [soc, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('system-settings', JSON.stringify(settings)).catch(() => {});
  }, [settings, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('solar-setup', JSON.stringify(solar)).catch(() => {});
  }, [solar, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('weather-manual', JSON.stringify({ manualForecast, daysSinceRain })).catch(() => {});
  }, [manualForecast, daysSinceRain, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('generation-history', JSON.stringify(generationHistory)).catch(() => {});
  }, [generationHistory, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('ui-theme-pref', uiTheme).catch(() => {});
  }, [uiTheme, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('ui-mode-pref', uiMode).catch(() => {});
  }, [uiMode, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('pv-view-mode', pvViewMode).catch(() => {});
  }, [pvViewMode, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('active-tab', activeTab).catch(() => {});
  }, [activeTab, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('eskom-token', eskomToken).catch(() => {});
  }, [eskomToken, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('eskom-area-id', eskomAreaId).catch(() => {});
    storage.set('eskom-area-name', eskomAreaName).catch(() => {});
  }, [eskomAreaId, eskomAreaName, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('notify-service', notifyService).catch(() => {});
  }, [notifyService, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('ha-live-config', JSON.stringify({ haConfig, useLiveHa, haSetupDone, haPrefix })).catch(() => {});
  }, [haConfig, useLiveHa, haSetupDone, haPrefix, loaded]);

  // Polls every configured inverter entity every 20s while live mode is on, updating SOC,
  // today's yield, and the full live-wattage picture automatically instead of manual entry.
  // Silently does nothing if an entity ID is blank or the fetch fails - manual entry always
  // still works as a fallback either way, nothing is forced.
  useEffect(() => {
    if (!useLiveHa) return;
    let cancelled = false;
    const keys = Object.keys(HA_ENTITY_SUFFIXES);
    async function poll() {
      const results = await Promise.all(keys.map((key) => fetchHaEntity(haConfig[key])));
      if (cancelled) return;
      const parsed = {};
      let anyFetched = false;
      keys.forEach((key, i) => {
        const r = results[i];
        if (key === 'gridConnected') {
          if (r && (r.state === 'on' || r.state === 'off')) {
            parsed[key] = r.state === 'on';
            anyFetched = true;
          } else {
            parsed[key] = null;
          }
        } else if (r && r.state != null && !isNaN(Number(r.state))) {
          parsed[key] = Number(r.state);
          anyFetched = true;
        } else {
          parsed[key] = null;
        }
      });
      setLiveData(parsed);
      if (parsed.batterySoc !== null) setSoc(parsed.batterySoc);
      if (parsed.pvTodayTotal !== null) setYieldedToday(String(parsed.pvTodayTotal));
      setHaStatus({
        lastFetch: new Date(),
        error: anyFetched ? '' : 'Could not reach configured entities - check the entity IDs and that this add-on has been restarted since enabling homeassistant_api.',
      });
    }
    poll();
    const interval = setInterval(poll, 20000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [useLiveHa, haConfig]);

  // Fetches the backend's auto-captured per-string daily log (built server-side, independent of
  // whether this tab is even open) - refreshed on load and every 10 minutes so a newly-completed
  // day shows up in the string chart without needing a manual reload.
  useEffect(() => {
    let cancelled = false;
    async function fetchCapturedLog() {
      try {
        const res = await fetch('api/daily-capture-log');
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (!cancelled) setCapturedPvLog(data);
      } catch (e) {}
    }
    fetchCapturedLog();
    const interval = setInterval(fetchCapturedLog, 10 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  // Auto-fills the 4-day forecast from a real weather API - this only ever needed manual
  // entry because the original sandboxed environment blocked outbound calls; that limitation
  // is gone now, so there's no reason to keep typing this in by hand. Independent of the HA
  // connection entirely - only needs internet, which the backend always has. Still editable
  // per-day afterward if you want to override a specific day for any reason.
  useEffect(() => {
    let cancelled = false;
    async function fetchForecast() {
      try {
        const res = await fetch('api/weather-forecast');
        if (!res.ok || cancelled) return;
        const data = await res.json();
        setWeatherForecastStatus({ fetched: data.fetched, error: data.error });
        if (Array.isArray(data.days) && data.days.length > 0) {
          setManualForecast((prev) => prev.map((day, i) => (data.days[i] ? { ...day, category: data.days[i].category } : day)));
        }
      } catch (e) {}
    }
    fetchForecast();
    const interval = setInterval(fetchForecast, 3 * 60 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  // Current conditions, separate from the 4-day forecast above - refreshed every 15 min,
  // though Open-Meteo itself only updates roughly hourly, so this is already as "live" as
  // the underlying data gets.
  useEffect(() => {
    let cancelled = false;
    async function fetchCurrent() {
      try {
        const res = await fetch('api/weather-current');
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (!cancelled) setCurrentWeather(data);
      } catch (e) {}
    }
    fetchCurrent();
    const interval = setInterval(fetchCurrent, 15 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  // Fetches available notify.* targets (e.g. your phone's mobile_app entry) so this can be
  // picked from a real list rather than typed blind - only meaningful once live HA access
  // is on, since it needs the same backend proxy as everything else live.
  useEffect(() => {
    if (!useLiveHa) return;
    let cancelled = false;
    async function fetchNotifyServices() {
      try {
        const res = await fetch('api/ha/notify-services');
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (Array.isArray(data.services)) setNotifyServiceOptions(data.services);
      } catch (e) {}
    }
    fetchNotifyServices();
    return () => {
      cancelled = true;
    };
  }, [useLiveHa]);

  // Polls the backend's cached load-shedding status (never a live API call itself - the
  // backend's own slower poll handles that, this just reads whatever it last cached).
  useEffect(() => {
    let cancelled = false;
    async function fetchStatus() {
      try {
        const res = await fetch('api/eskom/status');
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (!cancelled) setEskomStatus(data);
      } catch (e) {}
    }
    fetchStatus();
    const interval = setInterval(fetchStatus, 5 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  // Fetches the backend's own continuously-growing hourly usage sample (separate from the
  // manual-import baseline above, which stays untouched) - combined with it at display time
  // only, never persisted merged, so repeated fetches can never double-count.
  useEffect(() => {
    let cancelled = false;
    async function fetchHourly() {
      try {
        const res = await fetch('api/hourly-usage');
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (!cancelled) setLiveHourlyUsage(data);
      } catch (e) {}
    }
    fetchHourly();
    const interval = setInterval(fetchHourly, 15 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  // Fetches the API key for display - this request itself arrives via ingress (already
  // authenticated by Home Assistant), so it needs no key of its own to read it.
  useEffect(() => {
    let cancelled = false;
    fetch('api/ios-api-key')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) setApiKey(data.key);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Loads the list of people allowed to sign in to /remote - also arrives via ingress, same
  // reasoning as api-key above. Re-run after any add/confirm/delete so the list stays current.
  async function refreshRemoteUsers() {
    try {
      const res = await fetch('api/remote/users');
      if (!res.ok) return;
      const data = await res.json(); // the endpoint returns a bare array, not {users: [...]}
      setRemoteUsers(Array.isArray(data) ? data : []);
    } catch (e) {
      // leave the previous list showing rather than clearing it on a transient fetch error
    } finally {
      setRemoteUsersLoading(false);
    }
  }
  useEffect(() => {
    refreshRemoteUsers();
  }, []);

  async function handleAddRemotePerson() {
    const name = newRemotePersonName.trim();
    const password = newRemotePersonPassword;
    if (!name || password.length < 8) {
      setRemotePersonError(password.length < 8 ? 'Password needs to be at least 8 characters.' : 'Name is required.');
      return;
    }
    setRemotePersonBusy(true);
    setRemotePersonError(null);
    try {
      const res = await fetch('api/remote/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, password }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRemotePersonError(body.error || `Could not add ${name} (${res.status}).`);
        return;
      }
      setPendingRemoteEnrollment({ id: body.id, name: body.name, qrDataUrl: body.qrDataUrl, secret: body.secret });
      setNewRemotePersonName('');
      setNewRemotePersonPassword('');
      setRemoteConfirmCode('');
      setRemoteConfirmError(null);
      refreshRemoteUsers();
    } catch (e) {
      setRemotePersonError(`Could not add ${name}: ${e.message}`);
    } finally {
      setRemotePersonBusy(false);
    }
  }

  async function handleConfirmRemotePerson() {
    if (!pendingRemoteEnrollment) return;
    const code = remoteConfirmCode.trim();
    if (!/^\d{6}$/.test(code)) {
      setRemoteConfirmError('Enter the current 6-digit code from the authenticator app.');
      return;
    }
    setRemoteConfirmBusy(true);
    setRemoteConfirmError(null);
    try {
      const res = await fetch(`api/remote/users/${encodeURIComponent(pendingRemoteEnrollment.id)}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRemoteConfirmError(body.error || `That code didn't match (${res.status}) - the codes refresh every 30s, try the latest one.`);
        return;
      }
      setPendingRemoteEnrollment(null);
      setRemoteConfirmCode('');
      refreshRemoteUsers();
    } catch (e) {
      setRemoteConfirmError(`Could not confirm: ${e.message}`);
    } finally {
      setRemoteConfirmBusy(false);
    }
  }

  async function handleDeleteRemotePerson(id) {
    const key = `user:${id}`;
    if (remoteArmedDelete !== key) {
      setRemoteArmedDelete(key);
      return;
    }
    setRemoteArmedDelete(null);
    try {
      await fetch(`api/remote/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch (e) {}
    refreshRemoteUsers();
  }

  async function handleRevokeRemoteSession(sessionId) {
    const key = `session:${sessionId}`;
    if (remoteArmedDelete !== key) {
      setRemoteArmedDelete(key);
      return;
    }
    setRemoteArmedDelete(null);
    try {
      await fetch(`api/remote/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
    } catch (e) {}
    refreshRemoteUsers();
  }

  // Admin is a per-user flag, not a global switch: a remote session that belongs to an admin user
  // passes straight through the app's normal API gate (full read/write, same as being on the home
  // network), while everyone else keeps the original read-only /remote dashboard. Optimistic update
  // first so the toggle feels instant, then reconciled against the server's own record.
  async function handleToggleRemoteAdmin(id, nextIsAdmin) {
    setRemoteUsers((list) => list.map((u) => (u.id === id ? { ...u, isAdmin: nextIsAdmin } : u)));
    try {
      const res = await fetch(`api/remote/users/${encodeURIComponent(id)}/admin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isAdmin: nextIsAdmin }),
      });
      if (!res.ok) throw new Error(`${res.status}`);
    } catch (e) {
      // revert on failure rather than leaving the toggle showing a state the server didn't accept
      setRemoteUsers((list) => list.map((u) => (u.id === id ? { ...u, isAdmin: !nextIsAdmin } : u)));
    }
    refreshRemoteUsers();
  }

  // Fetches real switch/light/sensor entities for the appliance and automation dropdowns, and
  // for the Sonoff/eWeLink detector below - live from HA, not a stale manual upload, so a newly
  // added smart plug shows up next time this loads. Independent of useLiveHa: that toggle is
  // only about where the PV/battery/load numbers on Overview come from (this add-on's own
  // dongle vs. HA entities as a fallback) - pulling in Sonoff plugs for load tracking is a
  // separate thing and works the same way whether or not useLiveHa is on, as long as this
  // add-on's own Home Assistant API access (homeassistant_api: true, always on) is available.
  useEffect(() => {
    let cancelled = false;
    async function fetchEntities() {
      try {
        const [switchRes, lightRes, sensorRes] = await Promise.all([
          fetch('api/ha/entity-list?domain=switch'),
          fetch('api/ha/entity-list?domain=light'),
          fetch('api/ha/entity-list?domain=sensor'),
        ]);
        if (cancelled) return;
        if (switchRes.ok) setSwitchEntities(await switchRes.json());
        if (lightRes.ok) setLightEntities(await lightRes.json());
        if (sensorRes.ok) setSensorEntities(await sensorRes.json());
      } catch (e) {}
    }
    fetchEntities();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!loaded) return;
    storage.set('usage-profile', JSON.stringify({ hourlyWattSum, hourlyWattCount, profileDayCount, hourlyPvSum })).catch(() => {});
  }, [hourlyWattSum, hourlyWattCount, profileDayCount, hourlyPvSum, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('monthly-pv-generation', JSON.stringify(monthlyGeneration)).catch(() => {});
  }, [monthlyGeneration, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('battery-cycle-log', JSON.stringify({ logs: batteryLogs, installDate: batteryInstallDate })).catch(() => {});
  }, [batteryLogs, batteryInstallDate, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('asset-log', JSON.stringify(assetLog)).catch(() => {});
  }, [assetLog, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('model-support-requests', JSON.stringify(modelRequests)).catch(() => {});
  }, [modelRequests, loaded]);

  function submitModelRequest() {
    const text = newModelRequestText.trim();
    if (!text) return;
    setModelRequests((prev) => [{ id: `req-${Date.now()}`, text, date: new Date().toISOString() }, ...prev]);
    setNewModelRequestText('');
  }

  useEffect(() => {
    if (!loaded) return;
    storage.set('automation-rules', JSON.stringify({ rules: automationRules })).catch(() => {});
  }, [automationRules, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('roi-settings', JSON.stringify(roiSettings)).catch(() => {});
  }, [roiSettings, loaded]);

  useEffect(() => {
    if (!loaded) return;
    storage.set('monthly-pv-by-string', JSON.stringify(monthlyPvByString)).catch(() => {});
  }, [monthlyPvByString, loaded]);

  const totalKwh = settings.batteryKwh;
  const floorKwh = totalKwh * (settings.floorPct / 100);
  const storedKwh = (soc / 100) * totalKwh;
  const usableKwh = Math.max(0, storedKwh - floorKwh);
  const daysBuffer = usableKwh / settings.dailyAvgKwh;
  const sunTimes = calcSunTimes(now, location.lat, location.lon);
  const guidance = getSolarGuidance(now, sunTimes.sunrise, sunTimes.sunset, manualForecast[0] ? manualForecast[0].category : null);
  const isSolarActive = sunTimes.sunrise && sunTimes.sunset && now > sunTimes.sunrise && now < sunTimes.sunset;
  const prediction = predictEndOfDay(now, sunTimes.sunrise, sunTimes.sunset, Number(yieldedToday) || 0, storedKwh, totalKwh, settings.dailyAvgKwh);
  const batteryHeadroom = Math.max(0, totalKwh - storedKwh);
  const netRemainingSurplus = prediction ? Math.max(0, prediction.remainingGen - prediction.remainingLoadEstimate) : 0;
  const potentialLoss = prediction ? Math.max(0, netRemainingSurplus - batteryHeadroom) : 0;
  const mergedGenerationHistory = (() => {
    const byDate = new Map(generationHistory.map((h) => [h.date, h]));
    Object.entries(capturedPvLog).forEach(([date, vals]) => {
      if (vals.pvTotal != null) {
        byDate.set(date, { date, category: vals.category || 'Clear', kwh: vals.pvTotal, gridKwh: vals.gridTodayKwh || 0 });
      }
    });
    return Array.from(byDate.values()).sort((a, b) => (a.date < b.date ? 1 : -1));
  })();
  // Real recent daily usage, not the static settings figure - this project has already hit
  // the problem of a stale manual dailyAvgKwh getting reused for months after it stopped
  // being accurate. Takes the most recent real captured days (up to 30) and averages them.
  const recentRealLoads = Object.entries(capturedPvLog)
    .filter(([, v]) => v.loadTodayKwh > 0)
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .slice(0, 30)
    .map(([, v]) => v.loadTodayKwh);
  const realAvgDailyUsage = recentRealLoads.length > 0
    ? round1(recentRealLoads.reduce((s, v) => s + v, 0) / recentRealLoads.length)
    : null;

  // Grid-reliance history - which captured days actually needed grid power, and how much.
  const gridUsageDays = Object.entries(capturedPvLog)
    .filter(([, v]) => (v.gridTodayKwh || 0) > 0.05)
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([date, v]) => ({ date, gridKwh: round1(v.gridTodayKwh) }));
  const totalCapturedDays = Object.keys(capturedPvLog).length;
  const totalGridKwh = round1(gridUsageDays.reduce((s, d) => s + d.gridKwh, 0));
  // Trailing-30-captured-days grid import, separate from the all-time totalGridKwh above - same
  // "most recent N captured days" window realAvgDailyUsage/recentRealLoads already uses, so a
  // short month with gaps still gets a real 30-day window instead of a half-empty calendar month.
  const recentGridDays = Object.entries(capturedPvLog)
    .filter(([, v]) => v.gridTodayKwh != null)
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .slice(0, 30);
  const last30GridKwh = round1(recentGridDays.reduce((s, [, v]) => s + (v.gridTodayKwh || 0), 0));

  // Reserve/risk estimator: pure capacity math from known real values (battery size, floor,
  // and the real recent usage above) - not from any external data source. Answers "if solar
  // dropped to ~zero (heavy rain) for N days in a row, does the battery alone cover typical
  // usage, or would grid be needed - and for how much?"
  const usableBatteryKwh = round1(settings.batteryKwh * (1 - settings.floorPct / 100));
  const effectiveDailyUsage = realAvgDailyUsage || settings.dailyAvgKwh;
  const daysOfReserveAlone = effectiveDailyUsage > 0 ? round1(usableBatteryKwh / effectiveDailyUsage) : null;

  const mergedBatteryLogs = (() => {
    const byDate = new Map(batteryLogs.map((b) => [b.date, b]));
    Object.entries(capturedPvLog).forEach(([date, vals]) => {
      if (vals.chargeToday != null || vals.dischargeToday != null) {
        byDate.set(date, { date, dischargeKwh: vals.dischargeToday || 0, chargeKwh: vals.chargeToday || 0 });
      }
    });
    return Array.from(byDate.values());
  })();
  const todayCategory = manualForecast[0] ? manualForecast[0].category : 'Clear';
  const histForToday = historicalAverage(mergedGenerationHistory, todayCategory);
  const todaySolarDisplay = yieldedToday ? round1(Number(yieldedToday)) : (histForToday ? round1(histForToday.avg) : CATEGORY_KWH[todayCategory]);
  // Best available estimate of today's eventual total, in order of specificity: a real partial
  // reading implies a calibrated total; failing that, your own logged history for this weather
  // category; failing that, the generic category default.
  const forecastCurveTotal = prediction ? prediction.impliedFullDay : (histForToday ? histForToday.avg : CATEGORY_KWH[todayCategory]);
  const forecastCurve = buildForecastCurve(sunTimes.sunrise, sunTimes.sunset, forecastCurveTotal, now);

  const activeKeys = Object.keys(appliances).filter((k) => {
    if (k === 'geyser' && rainDay) return false;
    return selected[k];
  });
  const selectedKwh = activeKeys.reduce((sum, k) => sum + effectiveKwh(appliances[k], sunTimes.sunset), 0);
  const remainingAfter = storedKwh - selectedKwh;
  const canRun = remainingAfter >= floorKwh;
  const remainingAfterPct = Math.max(0, Math.min(100, (remainingAfter / totalKwh) * 100));

  const totalSolarWatts = solar.arrays.reduce((sum, a) => sum + a.count * a.watt, 0);
  const stringGroups = solar.arrays.reduce((groups, a) => {
    const key = a.string || 'Ungrouped';
    if (!groups[key]) groups[key] = [];
    groups[key].push(a);
    return groups;
  }, {});
  const cleanRec = cleaningRecommendation(solar.lastCleaned, daysSinceRain);
  const hourlyProfile = hourlyWattSum.map((sum, h) => {
    const liveSum = liveHourlyUsage ? sum + liveHourlyUsage.hourlyWattSum[h] : sum;
    const liveCount = liveHourlyUsage ? hourlyWattCount[h] + liveHourlyUsage.hourlyWattCount[h] : hourlyWattCount[h];
    return { hour: h, kwh: liveCount > 0 ? round1((liveSum / liveCount) / 1000) : 0 };
  });
  const peakHour = hourlyProfile.reduce((best, cur) => (cur.kwh > best.kwh ? cur : best), hourlyProfile[0] || { hour: 0, kwh: 0 });
  const importAvgLoad = importSummary.length ? round1(importSummary.reduce((s, d) => s + d.loadKwh, 0) / importSummary.length) : null;

  // Manual baseline is already in kWh (daily-total-derived); the live backend sample is raw
  // instantaneous watts, averaged per hour then divided by 1000 - comparable units (average
  // power over roughly an hour approximates that hour's kWh), but still a different source
  // with a different sampling method. Rather than blend two differently-weighted averages
  // (fragile, hard to verify is actually correct), this follows the same pattern already
  // used everywhere else in this app: once an hour has any live samples, live takes over for
  // that hour; hours live hasn't covered yet keep the manual baseline.
  const hourlyPvProfile = hourlyPvSum.map((sum, h) => {
    const liveCount = liveHourlyUsage ? liveHourlyUsage.hourlyWattCount[h] : 0;
    if (liveCount > 0) {
      const liveAvgKw = (liveHourlyUsage.hourlyPvSum[h] / liveCount) / 1000;
      return { hour: h, kwh: round1(liveAvgKw) };
    }
    return { hour: h, kwh: profileDayCount > 0 ? round1(sum / profileDayCount) : 0 };
  });
  const peakPvHour = hourlyPvProfile.reduce((best, cur) => (cur.kwh > best.kwh ? cur : best), hourlyPvProfile[0] || { hour: 12, kwh: 0 });
  const hasEmpiricalPvData = profileDayCount >= 3 && peakPvHour.kwh > 0;
  let empiricalPeakWindow = null;
  if (hasEmpiricalPvData) {
    const threshold = peakPvHour.kwh * 0.6;
    let start = peakPvHour.hour, end = peakPvHour.hour;
    while (start > 0 && hourlyPvProfile[start - 1].kwh >= threshold) start -= 1;
    while (end < 23 && hourlyPvProfile[end + 1].kwh >= threshold) end += 1;
    empiricalPeakWindow = { start, end };
  }
  const currentHourGoodSolar = hasEmpiricalPvData && empiricalPeakWindow && now.getHours() >= empiricalPeakWindow.start && now.getHours() <= empiricalPeakWindow.end;

  function evaluateTrigger(key, app) {
    const kwhNeeded = effectiveKwh(app, sunTimes.sunset);
    const afterRun = storedKwh - kwhNeeded;
    const batteryOk = afterRun >= floorKwh;
    const wastingSolar = prediction && potentialLoss > 0.1;
    const inGoodWindow = currentHourGoodSolar || (guidance && guidance.phase === 'Peak window');

    let status, reason;
    if (!batteryOk) {
      status = 'hold';
      reason = `Running this now would drop the battery below the ${settings.floorPct}% floor - hold off.`;
    } else if (wastingSolar) {
      status = 'trigger';
      reason = `~${round1(potentialLoss)} kWh of today's solar is projected to go unused once the battery's full - good candidate to soak it up now.`;
    } else if (inGoodWindow) {
      status = 'trigger';
      reason = hasEmpiricalPvData
        ? `Inside your panels' actual best window (${String(empiricalPeakWindow.start).padStart(2, '0')}:00-${String(empiricalPeakWindow.end).padStart(2, '0')}:00, from ${profileDayCount} days of data).`
        : `Inside the estimated solar peak window for today.`;
    } else {
      status = 'wait';
      reason = `Battery has room, but this isn't peak generation time yet - running now would likely pull from the battery instead of surplus solar.`;
    }
    return { key, label: app.label, status, reason, kwhNeeded: round1(kwhNeeded), deviceId: app.deviceId || '', webhookUrl: app.webhookUrl || '' };
  }

  const flexibleTriggers = Object.entries(appliances)
    .filter(([, a]) => a.flexible)
    .map(([key, a]) => evaluateTrigger(key, a));

  const triggerPayload = {
    generatedAt: now.toISOString(),
    socPct: round1(soc),
    batteryFloorPct: settings.floorPct,
    solarPhase: guidance ? guidance.phase : null,
    potentialLossKwh: prediction ? round1(potentialLoss) : null,
    empiricalPeakWindow: empiricalPeakWindow ? { start: empiricalPeakWindow.start, end: empiricalPeakWindow.end } : null,
    triggers: flexibleTriggers.map((t) => ({
      device: t.deviceId || t.key,
      action: t.status === 'trigger' ? 'on' : 'off',
      status: t.status,
      reason: t.reason,
      loadKwh: t.kwhNeeded,
    })),
  };

  const currentMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const cookProfile = COOK_PROFILES[cookMeal];
  const cookSchedule = buildCookSchedule(cookProfile, cookStartTime);
  const cookEndTime = cookSchedule.length ? cookSchedule[cookSchedule.length - 1].endTime : null;
  const batteryAssetEntries = assetLog.filter((a) => a.category === 'battery' || a.category === 'bundle').sort((a, b) => (a.date < b.date ? -1 : 1));
  const earliestBatteryDate = batteryAssetEntries.length ? batteryAssetEntries[0].date : batteryInstallDate;
  const batteryHealth = computeBatteryHealth(mergedBatteryLogs, settings.batteryKwh, earliestBatteryDate);
  const livePvTotal = useLiveHa ? (liveData.pvTotalPower ?? ((liveData.pv1Power || 0) + (liveData.pv2Power || 0) + (liveData.pv3Power || 0))) : null;
  const liveNowKw = useLiveHa && livePvTotal !== null ? round1(livePvTotal / 1000) : null;
  const liveExcessWatts = useLiveHa && livePvTotal !== null && liveData.loadPower != null ? Math.round(livePvTotal - liveData.loadPower) : null;

  // Real simultaneous flow detection - each flow is independent, driven by its own live reading,
  // rather than one binary "mode" - so e.g. solar-to-home and solar-to-battery can both be true
  // at once, matching what the inverter is actually doing (Load Priority: solar covers load
  // first, surplus charges battery; any shortfall comes from battery, then grid).
  const FLOW_THRESHOLD_W = 15; // ignores noise/rounding right at zero
  const liveFlows = useLiveHa ? {
    solarToHome: (livePvTotal || 0) > FLOW_THRESHOLD_W,
    solarToBattery: (liveData.batteryChargePower || 0) > FLOW_THRESHOLD_W,
    batteryToHome: (liveData.batteryDischargePower || 0) > FLOW_THRESHOLD_W,
    gridToHome: (liveData.gridImportPower || 0) > FLOW_THRESHOLD_W,
    homeToGrid: (liveData.gridExportPower || 0) > FLOW_THRESHOLD_W,
  } : null;

  // Clipping check: a string sitting at or near the per-MPPT limit is very likely being capped
  // by the inverter, not genuinely topping out on its own - the panels could do more if the
  // inverter could take it.
  const CLIPPING_THRESHOLD = 0.95;
  const pv1Clipping = useLiveHa && liveData.pv1Power != null && liveData.pv1Power >= settings.mpptLimitWatts * CLIPPING_THRESHOLD;
  const pv2Clipping = useLiveHa && liveData.pv2Power != null && liveData.pv2Power >= settings.mpptLimitWatts * CLIPPING_THRESHOLD;
  const pv3Clipping = useLiveHa && liveData.pv3Power != null && liveData.pv3Power >= settings.mpptLimitWatts * CLIPPING_THRESHOLD;
  const totalSystemValue = assetLog.reduce((s, a) => s + (Number(a.totalCost) || 0), 0);
  const cumulativeInvestment = [...assetLog]
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .reduce((acc, a) => {
      const prevTotal = acc.length ? acc[acc.length - 1].total : 0;
      acc.push({ date: a.date, total: prevTotal + (Number(a.totalCost) || 0) });
      return acc;
    }, []);
  const capacityTimeline = computeCapacityTimeline(assetLog);
  const capturedMonthly = (() => {
    const byMonth = {};
    Object.entries(capturedPvLog).forEach(([date, vals]) => {
      const month = date.slice(0, 7);
      if (!byMonth[month]) byMonth[month] = { month, pv1: 0, pv2: 0 };
      byMonth[month].pv1 = round1(byMonth[month].pv1 + (vals.pv1 || 0));
      byMonth[month].pv2 = round1(byMonth[month].pv2 + (vals.pv2 || 0));
    });
    return Object.values(byMonth).map((m) => ({ ...m, total: round1(m.pv1 + m.pv2) }));
  })();
  // ROI's own monthly total, auto-filled from the same captured data the string chart
  // already uses - this was the actual gap: the other three (string chart, generation
  // history, battery logs) all merge auto-captured data in, ROI never did.
  const mergedMonthlyGeneration = (() => {
    const byMonth = new Map(monthlyGeneration.map((m) => [m.month, m]));
    capturedMonthly.forEach((m) => byMonth.set(m.month, { month: m.month, kwh: m.total }));
    return Array.from(byMonth.values()).sort((a, b) => (a.month < b.month ? -1 : 1));
  })();
  const generationRegimes = computeGenerationRegimes(mergedMonthlyGeneration, capacityTimeline);
  const latestRegime = generationRegimes.length ? generationRegimes[generationRegimes.length - 1] : null;

  const firstGenMonth = mergedMonthlyGeneration.find((m) => m.kwh > 0);
  const installMonthKey = roiSettings.installMonth || (firstGenMonth ? firstGenMonth.month : null);
  const operationalMonths = installMonthKey
    ? mergedMonthlyGeneration.filter((m) => m.month >= installMonthKey && m.month <= currentMonthKey).sort((a, b) => (a.month < b.month ? -1 : 1))
    : [];
  const totalKwhToDate = operationalMonths.reduce((s, m) => s + m.kwh, 0);
  const monthsElapsed = operationalMonths.length;
  const avgMonthlyKwh = monthsElapsed > 0 ? totalKwhToDate / monthsElapsed : 0;
  const selfConsumedKwh = totalKwhToDate * (roiSettings.selfConsumptionPct / 100);
  const exportedKwh = totalKwhToDate * (1 - roiSettings.selfConsumptionPct / 100);
  const totalSavingsToDate = selfConsumedKwh * roiSettings.tariff + exportedKwh * roiSettings.feedInRate;
  const avgMonthlySavings = monthsElapsed > 0 ? totalSavingsToDate / monthsElapsed : 0;
  const remainingToPayback = Math.max(0, roiSettings.systemCost - totalSavingsToDate);
  const monthsToPayback = avgMonthlySavings > 0.01 ? remainingToPayback / avgMonthlySavings : null;
  const paidBack = roiSettings.systemCost > 0 && totalSavingsToDate >= roiSettings.systemCost;
  const paybackProgressPct = roiSettings.systemCost > 0 ? Math.min(100, (totalSavingsToDate / roiSettings.systemCost) * 100) : 0;
  const roiPctToDate = roiSettings.systemCost > 0 ? round1((totalSavingsToDate / roiSettings.systemCost) * 100) : null;
  let projectedPaybackLabel = null;
  if (roiSettings.systemCost <= 0) {
    projectedPaybackLabel = 'Enter a system cost to project payback';
  } else if (paidBack) {
    projectedPaybackLabel = 'Already paid back';
  } else if (monthsToPayback !== null) {
    const paybackDate = new Date(now.getFullYear(), now.getMonth() + Math.ceil(monthsToPayback), 1);
    projectedPaybackLabel = `~${round1(monthsToPayback / 12)} yrs left (around ${paybackDate.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })})`;
  } else {
    projectedPaybackLabel = 'Not enough data yet to project';
  }
  const mergedMonthlyPvByString = (() => {
    const byMonth = new Map(monthlyPvByString.map((m) => [m.month, m]));
    // Auto-captured data takes precedence for any month it covers - it's the more current source
    // going forward. Manually uploaded months outside its coverage (before live data existed) stay.
    capturedMonthly.forEach((m) => byMonth.set(m.month, m));
    return Array.from(byMonth.values()).sort((a, b) => (a.month < b.month ? -1 : 1));
  })();
  const stringKeys = mergedMonthlyPvByString.length ? Object.keys(mergedMonthlyPvByString[0]).filter((k) => k !== 'month' && k !== 'total') : [];
  const stringFirstActiveMonth = {};
  stringKeys.forEach((key) => {
    const firstNonZero = mergedMonthlyPvByString.find((m) => m[key] > 0);
    stringFirstActiveMonth[key] = firstNonZero ? firstNonZero.month : null;
  });
  const stringChartData = mergedMonthlyPvByString.map((m) => {
    const point = { month: new Date(m.month + '-01').toLocaleDateString('en-GB', { month: 'short', year: '2-digit' }) };
    const isFutureMonth = m.month > currentMonthKey;
    stringKeys.forEach((key) => {
      const notYetInstalled = stringFirstActiveMonth[key] && m.month < stringFirstActiveMonth[key];
      point[key] = notYetInstalled || isFutureMonth ? null : m[key];
    });
    return point;
  });
  const STRING_CHART_COLORS = [C.amber, C.teal, C.coral, C.textSecondary];
  function StringChartTooltip({ active, payload, label }) {
    if (!active || !payload || !payload.length) return null;
    return (
      <div style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 10, padding: '10px 12px', fontSize: 12, boxShadow: isLightUi ? '0 2px 8px rgba(0,0,0,0.1)' : 'none' }}>
        <div style={{ color: C.textPrimary, fontWeight: 700, marginBottom: 6 }}>{label}</div>
        {payload.map((p) => (
          <div key={p.dataKey} style={{ display: 'flex', justifyContent: 'space-between', gap: 14 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, color: C.textSecondary }}>
              <span style={{ width: 8, height: 8, borderRadius: 2, background: p.color, display: 'inline-block' }} />
              {p.dataKey.toUpperCase()}
            </span>
            <span style={{ fontFamily: "'JetBrains Mono', monospace", color: C.textPrimary, fontWeight: 700 }}>
              {p.value != null ? `${p.value} kWh` : 'n/a'}
            </span>
          </div>
        ))}
      </div>
    );
  }
  const adjustedKwhPerKwPerMonth = latestRegime ? round1(latestRegime.kwhPerKwPerMonth * (1 + (Number(efficiencyUpliftPct) || 0) / 100)) : null;
  const projectedExtraKwPerMonth = latestRegime && Number(expansionKw) > 0 ? round1(Number(expansionKw) * adjustedKwhPerKwPerMonth) : null;
  const projectedExtraSavingsPerMonth = projectedExtraKwPerMonth !== null ? round1(projectedExtraKwPerMonth * roiSettings.tariff) : null;

  function toggle(key) {
    setSelected((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function updateKwh(key, value) {
    const v = Math.max(0, Number(value) || 0);
    setAppliances((prev) => ({ ...prev, [key]: { ...prev[key], kwh: v } }));
  }

  function updateCount(key, value) {
    const v = Math.max(1, Math.min(6, Number(value) || 1));
    setAppliances((prev) => ({ ...prev, [key]: { ...prev[key], count: v } }));
  }

  function updateSeason(key, season) {
    const kwh = season === 'cold' ? 6.3 : 5.5;
    setAppliances((prev) => ({ ...prev, [key]: { ...prev[key], season, kwh } }));
  }

  function updateSchedule(key, schedule) {
    setAppliances((prev) => ({ ...prev, [key]: { ...prev[key], schedule } }));
  }

  function toggleFlexible(key) {
    setAppliances((prev) => ({ ...prev, [key]: { ...prev[key], flexible: !prev[key].flexible } }));
  }

  function updateDeviceId(key, value) {
    setAppliances((prev) => ({ ...prev, [key]: { ...prev[key], deviceId: value } }));
  }

  function updateWebhookUrl(key, value) {
    setAppliances((prev) => ({ ...prev, [key]: { ...prev[key], webhookUrl: value } }));
  }

  async function sendTestWebhook(key, url, payload) {
    if (!url) return;
    setWebhookStatus((prev) => ({ ...prev, [key]: 'sending' }));
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      setWebhookStatus((prev) => ({ ...prev, [key]: res.ok ? 'ok' : `error ${res.status}` }));
    } catch (err) {
      setWebhookStatus((prev) => ({ ...prev, [key]: 'blocked or unreachable' }));
    }
  }

  function copyTriggerPayload(payload) {
    try {
      navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      setWebhookStatus((prev) => ({ ...prev, _copy: 'copied' }));
      setTimeout(() => setWebhookStatus((prev) => ({ ...prev, _copy: undefined })), 2000);
    } catch (e) {}
  }

  function resetWarrantyForm() {
    setWarrantyForm(WARRANTY_FORM_DEFAULT);
    setWarrantyPendingFile(null);
    setWarrantyEditingId(null);
    setWarrantyError('');
  }

  function startEditWarrantyItem(item) {
    setWarrantyEditingId(item.id);
    setWarrantyForm({
      category: item.category, label: item.label, serialNumber: item.serialNumber || '',
      purchaseDate: item.purchaseDate || '', seller: item.seller || '', notes: item.notes || '',
    });
    setWarrantyPendingFile(null);
    setWarrantyError('');
  }

  async function submitWarrantyForm() {
    if (!warrantyForm.label.trim()) {
      setWarrantyError('Give this record a name (e.g. "Deye SUN-12K inverter").');
      return;
    }
    setWarrantySaving(true);
    setWarrantyError('');
    try {
      const body = { ...warrantyForm };
      if (warrantyPendingFile) {
        if (warrantyPendingFile.size > 15 * 1024 * 1024) {
          setWarrantyError('That file is over 15MB - try a smaller photo or a compressed PDF.');
          setWarrantySaving(false);
          return;
        }
        body.fileBase64 = await readFileAsBase64(warrantyPendingFile);
        body.fileMime = warrantyPendingFile.type;
        body.originalFileName = warrantyPendingFile.name;
      }
      const url = warrantyEditingId ? `api/warranty/items/${warrantyEditingId}` : 'api/warranty/items';
      const res = await fetch(url, {
        method: warrantyEditingId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = await res.json();
      if (!res.ok) {
        setWarrantyError(result.error || `Save failed (${res.status})`);
        setWarrantySaving(false);
        return;
      }
      if (warrantyEditingId) {
        setWarrantyItems((prev) => prev.map((i) => (i.id === warrantyEditingId ? result : i)));
      } else {
        setWarrantyItems((prev) => [...prev, result]);
      }
      resetWarrantyForm();
    } catch (e) {
      setWarrantyError(`Could not save: ${e.message}`);
    }
    setWarrantySaving(false);
  }

  async function removeWarrantyFile(item) {
    setWarrantySaving(true);
    try {
      const res = await fetch(`api/warranty/items/${item.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ removeFile: true }),
      });
      if (res.ok) {
        const result = await res.json();
        setWarrantyItems((prev) => prev.map((i) => (i.id === item.id ? result : i)));
      }
    } catch (e) {}
    setWarrantySaving(false);
  }

  async function deleteWarrantyItem(id) {
    try {
      const res = await fetch(`api/warranty/items/${id}`, { method: 'DELETE' });
      if (res.ok) setWarrantyItems((prev) => prev.filter((i) => i.id !== id));
    } catch (e) {}
  }

  function resetBillsForm() {
    setBillsForm(BILLS_FORM_DEFAULT);
    setBillsPendingFile(null);
    setBillsEditingId(null);
    setBillsError('');
  }

  function startEditBillsItem(item) {
    setBillsEditingId(item.id);
    setBillsForm({
      category: item.category, vendor: item.vendor, amount: item.amount || '',
      billDate: item.billDate || '', notes: item.notes || '',
    });
    setBillsPendingFile(null);
    setBillsError('');
  }

  async function submitBillsForm() {
    if (!billsForm.vendor.trim()) {
      setBillsError('Give this bill a vendor/description (e.g. "City Power - Nov 2026").');
      return;
    }
    setBillsSaving(true);
    setBillsError('');
    try {
      const body = { ...billsForm };
      if (billsPendingFile) {
        if (billsPendingFile.size > 15 * 1024 * 1024) {
          setBillsError('That file is over 15MB - try a smaller photo or a compressed PDF.');
          setBillsSaving(false);
          return;
        }
        body.fileBase64 = await readFileAsBase64(billsPendingFile);
        body.fileMime = billsPendingFile.type;
        body.originalFileName = billsPendingFile.name;
      }
      const url = billsEditingId ? `api/bills/items/${billsEditingId}` : 'api/bills/items';
      const res = await fetch(url, {
        method: billsEditingId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = await res.json();
      if (!res.ok) {
        setBillsError(result.error || `Save failed (${res.status})`);
        setBillsSaving(false);
        return;
      }
      if (billsEditingId) {
        setBillsItems((prev) => prev.map((i) => (i.id === billsEditingId ? result : i)));
      } else {
        setBillsItems((prev) => [...prev, result]);
      }
      resetBillsForm();
    } catch (e) {
      setBillsError(`Could not save: ${e.message}`);
    }
    setBillsSaving(false);
  }

  async function removeBillsFile(item) {
    setBillsSaving(true);
    try {
      const res = await fetch(`api/bills/items/${item.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ removeFile: true }),
      });
      if (res.ok) {
        const result = await res.json();
        setBillsItems((prev) => prev.map((i) => (i.id === item.id ? result : i)));
      }
    } catch (e) {}
    setBillsSaving(false);
  }

  async function deleteBillsItem(id) {
    try {
      const res = await fetch(`api/bills/items/${id}`, { method: 'DELETE' });
      if (res.ok) setBillsItems((prev) => prev.filter((i) => i.id !== id));
    } catch (e) {}
  }

  async function handleStringUpload(e) {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setStringImporting(true);
    setStringImportError('');
    try {
      const allMonths = [];
      for (const file of files) {
        const buf = await readFileAsArrayBuffer(file);
        const months = parseMultiStringMonthlyWorkbook(buf);
        if (months.length === 0) {
          throw new Error(`Couldn't find per-string columns (E_pv1(kWh), E_pv2(kWh), ...) in ${file.name}`);
        }
        allMonths.push(...months);
      }
      setMonthlyPvByString((prev) => {
        const byMonth = new Map(prev.map((m) => [m.month, m]));
        allMonths.forEach((m) => byMonth.set(m.month, m));
        return Array.from(byMonth.values()).sort((a, b) => (a.month < b.month ? -1 : 1));
      });
      // Also feed the combined total into the existing ROI monthly generation, so one upload serves both.
      setMonthlyGeneration((prev) => {
        const byMonth = new Map(prev.map((m) => [m.month, m]));
        allMonths.forEach((m) => byMonth.set(m.month, { month: m.month, kwh: m.total }));
        return Array.from(byMonth.values()).sort((a, b) => (a.month < b.month ? -1 : 1));
      });
    } catch (err) {
      setStringImportError(err.message || 'Could not parse that file.');
    } finally {
      setStringImporting(false);
      e.target.value = '';
    }
  }

  function updateRoiSetting(field, value) {
    setRoiSettings((prev) => ({
      ...prev,
      [field]: field === 'currency' || field === 'installMonth' ? value : Math.max(0, Number(value) || 0),
    }));
  }

  function updateType(key, type) {
    setAppliances((prev) => {
      const app = prev[key];
      const kwh = type === 'clean' ? 10.89 : (app.season === 'cold' ? 6.3 : 5.5);
      return { ...prev, [key]: { ...app, type, kwh } };
    });
  }

  function removeLoad(key) {
    setAppliances((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setSelected((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function addLoad() {
    const name = newLoadName.trim();
    const kwh = Math.max(0, Number(newLoadKwh) || 0);
    if (!name || kwh <= 0) return;
    const key = 'custom_' + Date.now();
    setAppliances((prev) => ({ ...prev, [key]: { label: name, kwh, icon: newLoadIcon } }));
    setNewLoadName('');
    setNewLoadKwh('');
    setNewLoadIcon('zap');
  }

  function updateSetting(field, value) {
    setSettings((prev) => ({ ...prev, [field]: Math.max(0, Number(value) || 0) }));
  }

  // Called when the inverter-model dropdown (see INVERTER_SPEC_FAMILIES, keyed by inverterBrand)
  // changes. Always saves the selection itself; only queues inverterKw/mpptLimitWatts for the
  // model's own figures if they'd actually change something (so re-selecting the current model, or
  // a model whose rated power happens to match what's already set, is a no-op with nothing to confirm).
  function handleSelectInverterModel(modelId) {
    const family = INVERTER_SPEC_FAMILIES[inverterBrand] || [];
    const model = family.find((m) => m.id === modelId);
    if (!model) return;
    setSettings((prev) => ({ ...prev, inverterModel: modelId }));
    const mpptLimit = model.mpptCount > 0 ? Math.round(model.maxPvInputW / model.mpptCount) : settings.mpptLimitWatts;
    if (model.inverterKw !== settings.inverterKw || mpptLimit !== settings.mpptLimitWatts) {
      setPendingModelSpecApply({ modelId, inverterKw: model.inverterKw, mpptLimitWatts: mpptLimit });
    } else {
      setPendingModelSpecApply(null);
    }
  }

  function applyModelSpecsToSettings() {
    if (!pendingModelSpecApply) return;
    const { inverterKw, mpptLimitWatts } = pendingModelSpecApply;
    setSettings((prev) => ({ ...prev, inverterKw, mpptLimitWatts }));
    setPendingModelSpecApply(null);
  }

  function addArray() {
    const name = newArrayName.trim();
    const count = Math.max(1, Number(newArrayCount) || 0);
    const watt = Math.max(1, Number(newArrayWatt) || 0);
    const string = newArrayString.trim() || 'Ungrouped';
    if (!name || !count || !watt) return;
    setSolar((prev) => ({ ...prev, arrays: [...prev.arrays, { id: 'arr_' + Date.now(), name, count, watt, string }] }));
    setNewArrayName('');
    setNewArrayCount('');
    setNewArrayWatt('');
    setNewArrayString('');
  }

  function removeArray(id) {
    setSolar((prev) => ({ ...prev, arrays: prev.arrays.filter((a) => a.id !== id) }));
  }

  function updateArray(id, field, value) {
    setSolar((prev) => ({
      ...prev,
      arrays: prev.arrays.map((a) => (a.id === id ? { ...a, [field]: field === 'name' ? value : Math.max(0, Number(value) || 0) } : a)),
    }));
  }

  function markCleanedToday() {
    setSolar((prev) => ({ ...prev, lastCleaned: new Date().toISOString().slice(0, 10) }));
  }

  function updateForecastDay(index, category) {
    setManualForecast((prev) => prev.map((d, i) => (i === index ? { ...d, category } : d)));
  }

  function logGeneration() {
    const kwh = Number(logKwhInput);
    const date = logDateInput;
    if (!kwh || kwh <= 0 || !date) return;
    setGenerationHistory((prev) => {
      const withoutDate = prev.filter((h) => h.date !== date);
      return [...withoutDate, { date, category: logCategoryInput, kwh }].sort((a, b) => (a.date < b.date ? 1 : -1));
    });
    setLogKwhInput('');
  }

  function removeHistoryEntry(date) {
    setGenerationHistory((prev) => prev.filter((h) => h.date !== date));
  }

  async function handleInverterUpload(e) {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setImporting(true);
    setImportError('');
    const capacityKw = totalSolarWatts / 1000;
    const allDays = [];
    const newHourlySum = [...hourlyWattSum];
    const newHourlyCount = [...hourlyWattCount];
    const newHourlyPvSum = [...hourlyPvSum];

    try {
      for (const file of files) {
        const buf = await readFileAsArrayBuffer(file);
        const { days, hourlyWattSamples, hourlyPvKwh } = parseLuxpowerWorkbook(buf, capacityKw);
        if (days.length === 0) {
          throw new Error(`Couldn't find recognisable Luxpower columns in ${file.name}`);
        }
        allDays.push(...days);
        hourlyWattSamples.forEach((samples, h) => {
          samples.forEach((w) => {
            newHourlySum[h] += w;
            newHourlyCount[h] += 1;
          });
        });
        hourlyPvKwh.forEach((kwh, h) => {
          newHourlyPvSum[h] += kwh;
        });
      }

      setGenerationHistory((prev) => {
        const byDate = new Map(prev.map((h) => [h.date, h]));
        allDays.forEach((d) => byDate.set(d.date, { date: d.date, category: d.category, kwh: d.pvKwh }));
        return Array.from(byDate.values()).sort((a, b) => (a.date < b.date ? 1 : -1));
      });

      setHourlyWattSum(newHourlySum);
      setHourlyWattCount(newHourlyCount);
      setHourlyPvSum(newHourlyPvSum);
      setProfileDayCount((prev) => prev + allDays.length);
      setImportSummary((prev) => {
        const byDate = new Map(prev.map((d) => [d.date, d]));
        allDays.forEach((d) => byDate.set(d.date, d));
        return Array.from(byDate.values()).sort((a, b) => (a.date < b.date ? 1 : -1));
      });
      setBatteryLogs((prev) => {
        const byDate = new Map(prev.map((d) => [d.date, d]));
        allDays.forEach((d) => byDate.set(d.date, { date: d.date, dischargeKwh: d.disChgKwh, chargeKwh: d.chgKwh }));
        return Array.from(byDate.values()).sort((a, b) => (a.date < b.date ? 1 : -1));
      });
    } catch (err) {
      setImportError(err.message || 'Could not parse that file.');
    } finally {
      setImporting(false);
      e.target.value = '';
    }
  }

  function applyImportedAvgLoad() {
    if (importAvgLoad) updateSetting('dailyAvgKwh', importAvgLoad);
  }

  function overrideImportedCategory(date, category) {
    setGenerationHistory((prev) => prev.map((h) => (h.date === date ? { ...h, category } : h)));
    setImportSummary((prev) => prev.map((d) => (d.date === date ? { ...d, category } : d)));
  }

  // --- Import from Power Dashboard / Solar (the older, separate add-on on the same HA instance -
  // see pdImport* state above for why this is a client-side file upload, not a live connection) ---

  function decodePdValue(raw) {
    // Power Dashboard's storage.json uses the exact same flat key -> JSON.stringify(value) shape
    // this app's own storage.set() calls use (same forked codebase), so most values are JSON
    // strings needing a second parse. Falls back to the raw value if it isn't one, in case
    // whatever Jon uploads has already been parsed once (e.g. hand-edited).
    if (typeof raw !== 'string') return raw;
    try { return JSON.parse(raw); } catch (e) { return raw; }
  }

  function pdArraySummary(pdArray, existingArray, keyField, showRange = true) {
    if (!Array.isArray(pdArray) || pdArray.length === 0) return null;
    const existingKeys = new Set(existingArray.map((x) => x && x[keyField]));
    const newCount = pdArray.filter((x) => x && x[keyField] != null && !existingKeys.has(x[keyField])).length;
    const keys = pdArray.map((x) => x && x[keyField]).filter(Boolean).sort();
    const range = showRange && keys.length ? `${keys[0]} to ${keys[keys.length - 1]}` : ''; // meaningless for an id field like asset-log's - only shown for date/month-keyed arrays
    return {
      count: pdArray.length,
      newCount,
      note: `${pdArray.length} found${range ? ` (${range})` : ''} - ${newCount} new, ${pdArray.length - newCount} already here`,
    };
  }

  function mergeArrayByKey(existingArray, pdArray, keyField) {
    const byKey = new Map(existingArray.map((x) => [x[keyField], x]));
    pdArray.forEach((x) => { if (x && x[keyField] != null && !byKey.has(x[keyField])) byKey.set(x[keyField], x); }); // existing entries win on a clash - never overwritten by the import
    return Array.from(byKey.values()).sort((a, b) => (a[keyField] < b[keyField] ? -1 : a[keyField] > b[keyField] ? 1 : 0));
  }

  function pdScalarDiff(pdObj, currentObj, fields) {
    if (!pdObj || typeof pdObj !== 'object') return [];
    return fields.filter((f) => pdObj[f] !== undefined && JSON.stringify(pdObj[f]) !== JSON.stringify(currentObj[f])).map((f) => `${f}: ${currentObj[f]} -> ${pdObj[f]}`);
  }

  function buildPdImportPreview(parsed) {
    const rows = [];

    const pdGenHistory = decodePdValue(parsed['generation-history']);
    const genSummary = pdArraySummary(pdGenHistory, generationHistory, 'date');
    if (genSummary) rows.push({ key: 'generation-history', label: 'Daily generation log', group: 'history', value: pdGenHistory, note: genSummary.note, defaultSelected: genSummary.newCount > 0 });

    const pdMonthlyGen = decodePdValue(parsed['monthly-pv-generation']);
    const monthlyGenSummary = pdArraySummary(pdMonthlyGen, monthlyGeneration, 'month');
    if (monthlyGenSummary) rows.push({ key: 'monthly-pv-generation', label: 'Monthly PV generation', group: 'history', value: pdMonthlyGen, note: monthlyGenSummary.note, defaultSelected: monthlyGenSummary.newCount > 0 });

    const pdMonthlyByString = decodePdValue(parsed['monthly-pv-by-string']);
    const monthlyStringSummary = pdArraySummary(pdMonthlyByString, monthlyPvByString, 'month');
    if (monthlyStringSummary) rows.push({ key: 'monthly-pv-by-string', label: 'Monthly PV by string', group: 'history', value: pdMonthlyByString, note: monthlyStringSummary.note, defaultSelected: monthlyStringSummary.newCount > 0 });

    const pdAssetLog = decodePdValue(parsed['asset-log']);
    const assetSummary = pdArraySummary(pdAssetLog, assetLog, 'id', false);
    if (assetSummary) rows.push({ key: 'asset-log', label: 'Equipment / asset log', group: 'history', value: pdAssetLog, note: assetSummary.note, defaultSelected: assetSummary.newCount > 0 });

    const pdBattery = decodePdValue(parsed['battery-cycle-log']);
    if (pdBattery && typeof pdBattery === 'object') {
      const pdLogs = Array.isArray(pdBattery.logs) ? pdBattery.logs : [];
      const logsSummary = pdArraySummary(pdLogs, batteryLogs, 'date');
      const installDateAtDefault = batteryInstallDate === '2026-08-18'; // this add-on's own hardcoded default - only offered to fill in, never to overwrite a date you've already set
      const installDiffers = pdBattery.installDate && pdBattery.installDate !== batteryInstallDate;
      if (logsSummary || (installDiffers && installDateAtDefault)) {
        const notes = [];
        if (logsSummary) notes.push(logsSummary.note);
        if (installDiffers && installDateAtDefault) notes.push(`install date: ${batteryInstallDate} -> ${pdBattery.installDate}`);
        rows.push({
          key: 'battery-cycle-log', label: 'Battery cycle log', group: 'history',
          value: { logs: logsSummary ? pdLogs : [], installDate: installDateAtDefault ? pdBattery.installDate : null },
          note: notes.join('; '), defaultSelected: (logsSummary && logsSummary.newCount > 0) || (installDiffers && installDateAtDefault),
        });
      }
    }

    const pdUsage = decodePdValue(parsed['usage-profile']);
    if (pdUsage && Array.isArray(pdUsage.hourlyWattSum) && pdUsage.profileDayCount > 0) {
      rows.push({
        key: 'usage-profile', label: 'Hourly usage profile', group: 'history', value: pdUsage,
        note: `${pdUsage.profileDayCount} day(s) of hourly samples found - adds to your current ${profileDayCount} day(s) (combined average, not replaced)`,
        defaultSelected: true,
      });
    }

    const pdSystemSettings = decodePdValue(parsed['system-settings']);
    const systemAtDefault = JSON.stringify(settings) === JSON.stringify(DEFAULT_SETTINGS);
    const systemDiffs = pdScalarDiff(pdSystemSettings, settings, Object.keys(DEFAULT_SETTINGS));
    if (systemDiffs.length) rows.push({ key: 'system-settings', label: 'System settings (battery kWh, floor %, etc.)', group: 'settings', value: pdSystemSettings, note: systemDiffs.join(', '), defaultSelected: systemAtDefault });

    const pdRoiSettings = decodePdValue(parsed['roi-settings']);
    const roiAtDefault = roiSettings.systemCost === 0 && !roiSettings.installMonth;
    const roiDiffs = pdScalarDiff(pdRoiSettings, roiSettings, Object.keys(roiSettings));
    if (roiDiffs.length) rows.push({ key: 'roi-settings', label: 'ROI calculator settings (system cost, tariff, etc.)', group: 'settings', value: pdRoiSettings, note: roiDiffs.join(', '), defaultSelected: roiAtDefault });

    const pdSolar = decodePdValue(parsed['solar-setup']);
    const solarAtDefault = JSON.stringify(solar.arrays) === JSON.stringify(DEFAULT_SOLAR.arrays);
    if (pdSolar && Array.isArray(pdSolar.arrays) && JSON.stringify(pdSolar.arrays) !== JSON.stringify(solar.arrays)) {
      rows.push({
        key: 'solar-setup', label: 'PV array/string setup', group: 'settings', value: pdSolar,
        note: `${pdSolar.arrays.length} array/string entr${pdSolar.arrays.length === 1 ? 'y' : 'ies'} found, differs from what's set up here`,
        defaultSelected: solarAtDefault,
      });
    }

    return rows;
  }

  // Shared by both the "Import from Power Dashboard / Solar" file picker and the "Restore from
  // backup" one (a .json dropped there is routed here instead of the zip-restore flow, since a
  // single JSON export - like the old app's own "export backup" - is exactly this shape).
  // Files this add-on has no matching feature for yet (per-sample voltage history, the
  // spike/notification event log, etc.) - archived verbatim rather than dropped, via the
  // "legacy-park" row below. Anything left out of this AND out of SKIP_NO_VALUE below only
  // because it's live/ephemeral state (today's running tracker, a cache) with nothing useful
  // to carry over once stale - those are deliberately not imported and not archived either.
  const PD_IMPORT_SKIP_NO_VALUE = new Set([
    '/data/storage.json', '/data/daily-capture-log.json', '/data/daily-tracker.json',
    '/data/weather-forecast-cache.json', '/data/grid-state.json', '/data/eskom-cache.json',
    '/data/appliance-daily-energy.json', '/data/automation-state.json', '/data/hourly-usage.json',
    '/data/battery-temp-tracker.json', '/data/daily-usage-tracker.json', '/data/clipping-tracker.json',
    '/data/power-flow-today.json', '/data/battery-pct-today.json', '/data/grid-import-today.json',
  ]);

  async function processPdImportFile(file) {
    if (!file) return;
    setPdImportReading(true);
    setPdImportPreview(null);
    setPdImportResult(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      // A full "Export backup" (this add-on's own, or an older Power Dashboard/Solar one of the
      // same shape) wraps everything as { files: { "/data/x.json": ... } } instead of being
      // storage.json's own flat keys directly - unwrap it so the rest of this works the same
      // either way the upload turns out to be.
      const filesMap = (parsed && typeof parsed.files === 'object' && parsed.files && !Array.isArray(parsed.files)) ? parsed.files : null;
      const storageObj = filesMap ? (filesMap['/data/storage.json'] || {}) : parsed;

      const rows = buildPdImportPreview(storageObj);

      // The daily capture log isn't part of storage.json - it's this add-on's own separate,
      // server-owned file - so it gets its own current-vs-incoming comparison.
      if (filesMap && filesMap['/data/daily-capture-log.json']) {
        const incomingLog = decodePdValue(filesMap['/data/daily-capture-log.json']);
        if (incomingLog && typeof incomingLog === 'object' && !Array.isArray(incomingLog)) {
          try {
            const currentLog = await (await fetch('api/daily-capture-log')).json();
            const currentDates = new Set(Object.keys(currentLog || {}));
            const incomingDates = Object.keys(incomingLog);
            const newDates = incomingDates.filter((d) => !currentDates.has(d));
            if (incomingDates.length) {
              const sorted = [...incomingDates].sort();
              rows.push({
                key: 'daily-capture-log', label: 'Daily capture log (PV/battery/load totals)', group: 'history',
                value: incomingLog,
                note: `${incomingDates.length} day(s) found (${sorted[0]} to ${sorted[sorted.length - 1]}) - ${newDates.length} new, ${incomingDates.length - newDates.length} already here`,
                defaultSelected: newDates.length > 0,
              });
            }
          } catch (e) { /* skip just this one row if the comparison fetch fails - the rest of the import still works */ }
        }
      }

      // Everything else in a full backup with no matching feature here yet - archived as-is,
      // see PD_IMPORT_SKIP_NO_VALUE's comment above for what's deliberately left out instead.
      if (filesMap) {
        const parkable = Object.fromEntries(Object.entries(filesMap).filter(([p]) => !PD_IMPORT_SKIP_NO_VALUE.has(p)));
        const parkNames = Object.keys(parkable);
        if (parkNames.length) {
          rows.push({
            key: 'legacy-park', label: 'Other legacy data with no matching feature here yet', group: 'history',
            value: parkable,
            note: `${parkNames.length} file(s) found (${parkNames.map((p) => p.replace('/data/', '')).join(', ')}) - no current Deye Solar feature reads these, so ticking this saves them as-is under /data/legacy-luxpower-import/ rather than dropping them. Worth a mention if any of these matter enough to build into a real feature.`,
            defaultSelected: true,
          });
        }
      }

      if (rows.length === 0) {
        setPdImportPreview({ error: `Read ${file.name} fine, but none of the keys this importer recognises (generation log, monthly totals, battery log, usage profile, asset log, daily capture log, or settings) were found or new.` });
      } else {
        setPdImportFile({ name: file.name, parsed: storageObj });
        setPdImportPreview(rows);
        setPdImportSelected(Object.fromEntries(rows.map((r) => [r.key, r.defaultSelected])));
      }
    } catch (err) {
      setPdImportPreview({ error: `Couldn't read ${file.name} as JSON: ${err.message}. This needs the storage.json file itself, or a full backup export, not a screenshot or a different file type.` });
    } finally {
      setPdImportReading(false);
    }
  }

  async function handlePdImportFile(e) {
    const file = (e.target.files || [])[0];
    e.target.value = '';
    if (file) await processPdImportFile(file);
  }

  async function commitPdImport() {
    if (!pdImportPreview || pdImportPreview.error || pdImportCommitting) return;
    setPdImportCommitting(true);
    const applied = [];
    for (const row of pdImportPreview) {
      if (!pdImportSelected[row.key]) continue;
      switch (row.key) {
        case 'daily-capture-log':
          try {
            const r = await fetch('api/daily-capture-log/import', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ entries: row.value }),
            });
            const data = await r.json();
            applied.push(`${row.label} (${data.newCount} new day${data.newCount === 1 ? '' : 's'})`);
          } catch (e) { applied.push(`${row.label} (failed: ${e.message})`); }
          continue; // this case reports its own applied-entry text above, unlike the rest below
        case 'legacy-park':
          try {
            await fetch('api/legacy-import/park', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ files: Object.fromEntries(Object.entries(row.value).map(([p, v]) => [p.replace('/data/', ''), v])) }),
            });
            applied.push(row.label);
          } catch (e) { applied.push(`${row.label} (failed: ${e.message})`); }
          continue;
        case 'generation-history':
          setGenerationHistory((prev) => mergeArrayByKey(prev, row.value, 'date'));
          break;
        case 'monthly-pv-generation':
          setMonthlyGeneration((prev) => mergeArrayByKey(prev, row.value, 'month'));
          break;
        case 'monthly-pv-by-string':
          setMonthlyPvByString((prev) => mergeArrayByKey(prev, row.value, 'month'));
          break;
        case 'asset-log':
          setAssetLog((prev) => mergeArrayByKey(prev, row.value, 'id'));
          break;
        case 'battery-cycle-log':
          if (row.value.logs && row.value.logs.length) setBatteryLogs((prev) => mergeArrayByKey(prev, row.value.logs, 'date'));
          if (row.value.installDate) setBatteryInstallDate(row.value.installDate);
          break;
        case 'usage-profile':
          setHourlyWattSum((prev) => prev.map((v, i) => v + (row.value.hourlyWattSum[i] || 0)));
          setHourlyWattCount((prev) => prev.map((v, i) => v + (row.value.hourlyWattCount[i] || 0)));
          setHourlyPvSum((prev) => prev.map((v, i) => v + (row.value.hourlyPvSum[i] || 0)));
          setProfileDayCount((prev) => prev + (row.value.profileDayCount || 0));
          break;
        case 'system-settings':
          setSettings((prev) => ({ ...prev, ...row.value }));
          break;
        case 'roi-settings':
          setRoiSettings((prev) => ({ ...prev, ...row.value }));
          break;
        case 'solar-setup':
          setSolar((prev) => ({ ...prev, arrays: row.value.arrays }));
          break;
        default:
          continue;
      }
      applied.push(row.label);
    }
    setPdImportResult(applied.length ? `Imported: ${applied.join(', ')}.` : 'Nothing was selected to import.');
    setPdImportPreview(null);
    setPdImportFile(null);
    setPdImportCommitting(false);
  }

  function addAssetEntry() {
    const description = newAsset.description.trim();
    const totalCost = Number(newAsset.totalCost);
    if (!description || !totalCost || totalCost <= 0) return;
    setAssetLog((prev) => [
      ...prev,
      {
        id: 'asset_' + Date.now(),
        date: newAsset.date || new Date().toISOString().slice(0, 10),
        category: newAsset.category,
        description,
        quantity: Math.max(1, Number(newAsset.quantity) || 1),
        totalCost,
        capacityKwhEach: newAsset.category === 'battery' && newAsset.capacityKwhEach ? Number(newAsset.capacityKwhEach) : null,
        wattEach: newAsset.category === 'panel' && newAsset.wattEach ? Number(newAsset.wattEach) : null,
      },
    ]);
    setNewAsset({ date: '', category: 'battery', description: '', quantity: '1', totalCost: '', capacityKwhEach: '', wattEach: '' });
  }

  function removeAssetEntry(id) {
    setAssetLog((prev) => prev.filter((a) => a.id !== id));
  }

  function exportAssetLogCsv() {
    const rows = [['Date', 'Category', 'Description', 'Quantity', 'Total Cost (R)', 'Cost Per Unit (R)']];
    [...assetLog].sort((a, b) => (a.date < b.date ? -1 : 1)).forEach((a) => {
      rows.push([a.date, ASSET_CATEGORY_LABELS[a.category] || a.category, a.description, a.quantity, a.totalCost, round1(a.totalCost / (a.quantity || 1))]);
    });
    rows.push(['', '', 'TOTAL SYSTEM VALUE', '', totalSystemValue, '']);
    downloadCsv(`solar-system-asset-register-${new Date().toISOString().slice(0, 10)}.csv`, rows);
  }

  async function handleAssetCsvFile(e) {
    const file = (e.target.files || [])[0];
    e.target.value = '';
    if (!file) return;
    setAssetCsvImporting(true);
    setAssetCsvResult(null);
    try {
      const text = await file.text();
      const { items, skipped, error } = parseAssetLogCsv(text);
      if (error) { setAssetCsvResult({ error }); return; }
      if (items.length === 0) { setAssetCsvResult({ error: `Read ${file.name} fine, but found no usable item rows in it.` }); return; }
      const existingIds = new Set(assetLog.map((a) => a.id));
      const addedCount = items.filter((it) => !existingIds.has(it.id)).length;
      setAssetLog((prev) => mergeArrayByKey(prev, items, 'id'));
      setAssetCsvResult({ addedCount, dupCount: items.length - addedCount, skipped, totalRows: items.length });
    } catch (err) {
      setAssetCsvResult({ error: `Couldn't read ${file.name}: ${err.message}` });
    } finally {
      setAssetCsvImporting(false);
    }
  }

  async function callHaService(domain, service, entityIds, data) {
    try {
      await fetch('api/ha/call-service', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain, service, entity_id: entityIds, data }),
      });
    } catch (e) {}
  }

  function updateApplianceHaLink(key, field, value) {
    setAppliances((prev) => ({ ...prev, [key]: { ...prev[key], [field]: value } }));
  }

  // Finds Sonoff/eWeLink switches and tries to match each to its power sensor by the same
  // underlying device id (verified against a real entity dump before trusting this pattern -
  // e.g. switch.washing_machine_sonoff_100250161f_1 -> sensor.washing_machine_sonoff_100250161f_power).
  // Not every switch has a matching sensor (plain relays/lights often don't) - that's expected,
  // not a failure, so those just get linked without a wattage reading.
  function detectSonoffDevices() {
    const sensorIds = new Set(sensorEntities.map((s) => s.entity_id));
    const alreadyLinked = new Set(Object.values(appliances).map((a) => a.switchEntity).filter(Boolean));
    const found = [];
    switchEntities.forEach((sw) => {
      if (!sw.entity_id.includes('_sonoff_') && !sw.entity_id.includes('_ewelink_')) return;
      if (alreadyLinked.has(sw.entity_id)) return;
      const m = sw.entity_id.match(/^switch\.(.+?)_\d+$/) || sw.entity_id.match(/^switch\.(.+)$/);
      const base = m ? m[1] : null;
      const powerCandidate = base ? `sensor.${base}_power` : null;
      found.push({
        switchEntity: sw.entity_id,
        label: sw.friendly_name,
        powerEntity: powerCandidate && sensorIds.has(powerCandidate) ? powerCandidate : null,
      });
    });
    setDetectedDevices(found);
    setSelectedDetected({});
  }

  function addSelectedDetectedDevices() {
    const toAdd = detectedDevices.filter((d) => selectedDetected[d.switchEntity]);
    setAppliances((prev) => {
      const next = { ...prev };
      toAdd.forEach((d) => {
        const key = 'custom_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
        next[key] = { label: d.label, kwh: 1, icon: 'zap', switchEntity: d.switchEntity, powerEntity: d.powerEntity || undefined };
      });
      return next;
    });
    setDetectedDevices((prev) => prev.filter((d) => !selectedDetected[d.switchEntity]));
    setSelectedDetected({});
  }

  // One-off backfill for a historical month that predates live auto-capture - no XLS needed.
  // Feeds the exact same monthlyGeneration/monthlyPvByString state that an XLS upload would,
  // so it's treated identically everywhere downstream (ROI, regimes, the string chart).
  function commitBackfillMonth() {
    if (!backfillMonth || (!backfillPv1 && !backfillPv2)) return;
    const pv1 = Number(backfillPv1) || 0;
    const pv2 = Number(backfillPv2) || 0;
    const total = round1(pv1 + pv2);
    setMonthlyPvByString((prev) => {
      const byMonth = new Map(prev.map((m) => [m.month, m]));
      byMonth.set(backfillMonth, { month: backfillMonth, pv1, pv2, total });
      return Array.from(byMonth.values()).sort((a, b) => (a.month < b.month ? -1 : 1));
    });
    setMonthlyGeneration((prev) => {
      const byMonth = new Map(prev.map((m) => [m.month, m]));
      byMonth.set(backfillMonth, { month: backfillMonth, kwh: total });
      return Array.from(byMonth.values()).sort((a, b) => (a.month < b.month ? -1 : 1));
    });
    if (backfillGridKwh) {
      setGenerationHistory((prev) => {
        const withoutMonth = prev.filter((h) => !h.date.startsWith(backfillMonth));
        return [...withoutMonth, { date: `${backfillMonth}-01`, category: 'Clear', kwh: total, gridKwh: Number(backfillGridKwh) || 0 }];
      });
    }
    setBackfillMonth('');
    setBackfillPv1('');
    setBackfillPv2('');
    setBackfillGridKwh('');
  }

  function addRule() {
    if (!newRule.name.trim()) return;
    if (newRule.triggerType === 'applianceEnergyCap') {
      if (!newRule.applianceKey || newRule.targetEntities.length === 0) return;
    } else if (newRule.targetEntities.length === 0) {
      return;
    }
    setAutomationRules((prev) => [
      ...prev,
      {
        id: 'rule_' + Date.now(),
        name: newRule.name.trim(),
        enabled: true,
        triggerType: newRule.triggerType,
        triggerValue: Number(newRule.triggerValue) || 0,
        action: newRule.action,
        targetEntities: newRule.targetEntities,
        warningDurationMin: Number(newRule.warningDurationMin) || 5,
        warningColorA: [255, 0, 0],
        warningColorB: [0, 255, 0],
        applianceKey: newRule.applianceKey,
        dailyCapKwh: Number(newRule.dailyCapKwh) || 0,
        excessOverrideWatts: Number(newRule.excessOverrideWatts) || 0,
        batterySafetyFloorPct: Number(newRule.batterySafetyFloorPct) || 0,
      },
    ]);
    setNewRule({
      name: '', enabled: true, triggerType: 'batteryBelow', triggerValue: '50', action: 'turnOn', targetEntities: [], warningDurationMin: '5',
      applianceKey: '', dailyCapKwh: '3', excessOverrideWatts: '200', batterySafetyFloorPct: '30',
    });
  }

  function removeRule(id) {
    setAutomationRules((prev) => prev.filter((r) => r.id !== id));
  }

  async function searchEskomAreas() {
    if (!eskomSearchText.trim()) return;
    try {
      const res = await fetch(`api/eskom/search?text=${encodeURIComponent(eskomSearchText)}`);
      const data = await res.json();
      if (res.ok && Array.isArray(data.areas)) setEskomSearchResults(data.areas);
    } catch (e) {}
  }

  function selectEskomArea(area) {
    setEskomAreaId(area.id);
    setEskomAreaName(`${area.name} - ${area.region}`);
    setEskomSearchResults([]);
    setEskomSearchText('');
  }

  function toggleRule(id) {
    setAutomationRules((prev) => prev.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r)));
  }

  const chartData = [
    { name: 'Usable now', value: round1(usableKwh) },
    { name: 'Selected loads', value: round1(selectedKwh) },
  ];

  const ticks = [
    { pct: settings.floorPct, label: 'floor' },
    { pct: 30, label: 'warn' },
    { pct: 80, label: 'geyser' },
    { pct: 90, label: 'hot tub' },
  ];

  // The Overview hero's six headline numbers, computed once and shared across all three UI
  // looks - 'instrument' shows them as a tile grid (battery included), 'flow' and 'daylight'
  // pull battery out as the big SOC ring/dial and show the other five as a lighter row/list.
  const socHex = socColor(soc, settings.floorPct, C);
  const healthColor = !batteryHealth ? C.textSecondary : batteryHealth.yearsRemaining < 2 ? C.coral : batteryHealth.healthPct > 60 ? C.teal : C.amber;
  const healthBg = !batteryHealth ? C.panelAlt : batteryHealth.yearsRemaining < 2 ? C.coralTint : batteryHealth.healthPct > 60 ? C.tealTint : C.amberTint;
  const heroStats = [
    { key: 'battery', icon: BatteryMedium, value: `${Math.round(soc)}%`, label: 'Battery', color: socHex, bg: socHex === C.coral ? C.coralTint : socHex === C.amber ? C.amberTint : C.tealTint, small: false },
    { key: 'usable', icon: Zap, value: round1(usableKwh), label: 'kWh usable', color: C.teal, bg: C.tealTint, small: false },
    { key: 'today', icon: Sun, value: todaySolarDisplay, label: 'kWh today', color: C.amber, bg: C.amberTint, small: false },
    { key: 'buffer', icon: CalendarDays, value: round1(daysBuffer), label: 'days buffer', color: C.textSecondary, bg: C.panelAlt, small: false },
    { key: 'payback', icon: Wallet, value: roiSettings.systemCost > 0 ? (paidBack ? 'Paid back' : monthsToPayback !== null ? `${round1(monthsToPayback / 12)}y left` : '-') : '-', label: 'payback', color: paidBack ? C.teal : C.textSecondary, bg: paidBack ? C.tealTint : C.panelAlt, small: roiSettings.systemCost > 0 },
    { key: 'health', icon: Activity, value: batteryHealth ? `${batteryHealth.yearsRemaining}y left` : '-', label: 'battery life', color: healthColor, bg: healthBg, small: !!batteryHealth },
  ];


  // The inverter connection card - shown once during first-run setup (context 'setup', on the
  // Overview tab, gated by !haSetupDone) AND permanently in Settings (context 'settings'), so
  // switching the active dongle brand, or reconfiguring the current one, isn't a one-time-only
  // thing. Same underlying state/handlers either way - only the intro copy, final button label,
  // and the "I use a separate HA integration instead" escape hatch (setup-only) differ. Returns
  // a fragment, not its own card wrapper - the 'setup' call site still wraps it in a plain card
  // (unaffected by the Settings accordion above it), while the 'settings' call site wraps it in
  // an AccordionSection instead, so it participates in the same one-open-at-a-time behavior as
  // every other Settings section.
  function renderInverterCard(context) {
    const isSetup = context === 'setup';
    return (
          <>
            <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 4 }}>
              {isSetup ? 'Connect to your inverter (one-time setup)' : 'Inverter connection - switch or reconfigure the active dongle any time'}
            </div>

            <div style={{ display: 'flex', gap: 6, marginBottom: 12, marginTop: 10 }}>
              {Object.entries(INVERTER_BRAND_META).map(([brandKey, meta]) => (
                <button
                  key={brandKey}
                  onClick={async () => {
                    if (brandKey === inverterBrand) return;
                    setInverterBrand(brandKey);
                    setInverterTestResult(null);
                    setInverterBatterySignConfirmed(false);
                    setInverterDiscoveryResult(null);
                    await setActiveInverterBrandApi(brandKey);
                    const cfg = await fetchInverterConfig(brandKey);
                    setInverterConn({
                      ip: (cfg && cfg.ip) || '',
                      port: (cfg && cfg.port) || meta.defaultPort,
                      loggerSerial: (cfg && cfg.loggerSerial) || '',
                      slaveId: (cfg && cfg.slaveId) || 1,
                      datalogSerial: (cfg && cfg.datalogSerial) || '',
                      inverterSerial: (cfg && cfg.inverterSerial) || '',
                      connectionMethod: (cfg && cfg.connectionMethod) || 'wifi',
                      cloud: cloudConnFromCfg(cfg),
                      link2: link2ConnFromCfg(cfg),
                    });
                    setInverterConfigured(!!(cfg && cfg.configured));
                    setInverterBatterySignConfirmed(!!(cfg && cfg.batteryPowerSign));
                    setInverterDiscoveryStatus(await fetchDiscoveryStatusApi(brandKey));
                  }}
                  style={{
                    flex: 1, fontSize: 13, padding: '8px 10px', borderRadius: 8, cursor: 'pointer', fontWeight: 700,
                    border: brandKey === inverterBrand ? `1px solid ${C.teal}` : `1px solid ${C.border}`,
                    background: brandKey === inverterBrand ? C.tealTint : C.panelAlt,
                    color: brandKey === inverterBrand ? C.teal : C.textSecondary,
                  }}
                >
                  {meta.label}
                </button>
              ))}
            </div>

            <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.5, margin: '0 0 14px' }}>
              {INVERTER_BRAND_META[inverterBrand].blurb} <strong style={{ color: C.textSecondary }}>Honestly:</strong>{' '}
              {INVERTER_BRAND_META[inverterBrand].honesty}
            </div>

            {INVERTER_BRAND_META[inverterBrand].idFields === 'solarman' && (
              <div style={{ marginBottom: 14 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, color: C.textSecondary, width: 130, flexShrink: 0 }}>Connect over</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {[['wifi', 'WiFi'], ['bluetooth', 'Bluetooth'], ['cloud', 'Deye Cloud'], ['link2', 'Link2']].map(([methodKey, methodLabel]) => (
                      <button
                        key={methodKey}
                        onClick={() => setInverterConn((p) => ({ ...p, connectionMethod: methodKey }))}
                        style={{
                          fontSize: 12, padding: '6px 12px', borderRadius: 8, cursor: 'pointer', fontWeight: 700,
                          border: inverterConn.connectionMethod === methodKey ? `1px solid ${C.teal}` : `1px solid ${C.border}`,
                          background: inverterConn.connectionMethod === methodKey ? C.tealTint : C.panelAlt,
                          color: inverterConn.connectionMethod === methodKey ? C.teal : C.textSecondary,
                        }}
                      >
                        {methodLabel}
                      </button>
                    ))}
                  </div>
                </div>
                <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.5, margin: '0 0 0 138px' }}>
                  {inverterConn.connectionMethod === 'bluetooth' ? (
                    <>
                      Connects directly to the dongle over Bluetooth instead of WiFi - no IP address needed, it's found by its own
                      logger serial number below. <strong style={{ color: C.textSecondary }}>Honestly:</strong> the dongle only accepts
                      one Bluetooth connection at a time, so this can't run alongside the Deye app or another Bluetooth integration -
                      and the register addresses this reads were community-verified on a different exact model than the WiFi path's
                      own source documentation covers (same Modbus interface either way, but flagging it rather than assuming). Needs
                      this add-on reinstalled or restarted once after updating, for its new Bluetooth permission to take effect.
                    </>
                  ) : inverterConn.connectionMethod === 'cloud' ? (
                    <>
                      For a logger with no local connection at all (no Link1/Link2, nothing to poll over WiFi or Bluetooth) - reads
                      from Deye's own cloud instead of the dongle directly, using an AppID/AppSecret from developer.deyecloud.com plus
                      your Deye Cloud account. <strong style={{ color: C.textSecondary }}>Honestly:</strong> Deye's cloud only updates
                      every ~3-5 minutes by default (that's how often the dongle itself uploads - email Deye support to ask for faster,
                      down to ~30s-1min, for your specific logger/inverter serial), so this is never going to be as instant as a local
                      connection. The exact field names Deye Cloud returns for a given device also aren't something this app could
                      verify ahead of time without a real account to test against - anything it doesn't recognise is shown as-is under
                      "Cloud data (unmapped)" below rather than guessed at, so it can be mapped correctly from what your account
                      actually returns.
                    </>
                  ) : inverterConn.connectionMethod === 'link2' ? (
                    <>
                      A second, independent local service some loggers expose alongside the WiFi connection above - plain, standard
                      Modbus TCP instead of the Solarman-specific wrapper WiFi uses, on its own port (502 by default). Needs switching on
                      first in the logger's own Network Settings page, and a recent-enough logger firmware to even offer it there at all.
                      Shares the same dongle IP and logger serial as WiFi below, since it's the same physical dongle, just a second port.{' '}
                      <strong style={{ color: C.textSecondary }}>Honestly:</strong> because it's a standard protocol with no serial
                      number of its own in the wire format, "Rediscover now" can't confirm a Link2 candidate is really this dongle, so
                      it's switched off for this method - switch to WiFi temporarily to rediscover a changed IP, then switch back.
                    </>
                  ) : (
                    "The connection this app has always used - talks to the dongle over your WiFi network by its IP address. Switch to Bluetooth, Deye Cloud, or Link2 above to try those instead (e.g. if WiFi's been unreliable, your logger has no local service at all, or you're curious which is faster - the last reading's speed is shown below either way)."
                  )}
                </div>
              </div>
            )}

            {inverterConn.connectionMethod === 'cloud' && INVERTER_BRAND_META[inverterBrand].idFields === 'solarman' && (
              <div style={{ marginBottom: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, color: C.textSecondary, width: 130, flexShrink: 0 }}>Deye Cloud email</span>
                  <input
                    className="txt-input"
                    style={{ flex: 1, minWidth: 140 }}
                    placeholder="the email your Deye Cloud account/app uses"
                    value={inverterConn.cloud.email}
                    onChange={(e) => setInverterConn((p) => ({ ...p, cloud: { ...p.cloud, email: e.target.value } }))}
                  />
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, color: C.textSecondary, width: 130, flexShrink: 0 }}>Deye Cloud password</span>
                  <input
                    className="txt-input"
                    type="password"
                    style={{ flex: 1, minWidth: 140 }}
                    placeholder={inverterConn.cloud.passwordSet ? 'already saved - leave blank to keep it' : 'the same password your Deye Cloud app uses'}
                    value={inverterConn.cloud.password}
                    onChange={(e) => setInverterConn((p) => ({ ...p, cloud: { ...p.cloud, password: e.target.value } }))}
                  />
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, color: C.textSecondary, width: 130, flexShrink: 0 }}>AppID</span>
                  <input
                    className="txt-input"
                    style={{ flex: 1, minWidth: 140 }}
                    placeholder="from developer.deyecloud.com"
                    value={inverterConn.cloud.appId}
                    onChange={(e) => setInverterConn((p) => ({ ...p, cloud: { ...p.cloud, appId: e.target.value } }))}
                  />
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, color: C.textSecondary, width: 130, flexShrink: 0 }}>AppSecret</span>
                  <input
                    className="txt-input"
                    type="password"
                    style={{ flex: 1, minWidth: 140 }}
                    placeholder={inverterConn.cloud.appSecretSet ? 'already saved - leave blank to keep it' : 'from developer.deyecloud.com'}
                    value={inverterConn.cloud.appSecret}
                    onChange={(e) => setInverterConn((p) => ({ ...p, cloud: { ...p.cloud, appSecret: e.target.value } }))}
                  />
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, color: C.textSecondary, width: 130, flexShrink: 0 }}>Data center</span>
                  <input
                    className="txt-input"
                    style={{ width: 90 }}
                    placeholder="eu1"
                    value={inverterConn.cloud.region}
                    onChange={(e) => setInverterConn((p) => ({ ...p, cloud: { ...p.cloud, region: e.target.value } }))}
                  />
                  <span style={{ fontSize: 12, color: C.textFaint }}>e.g. "eu1" for the European data center - matches what developer.deyecloud.com assigned when the app was created</span>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, color: C.textSecondary, width: 130, flexShrink: 0 }}>Device serial</span>
                  <input
                    className="txt-input"
                    style={{ flex: 1, minWidth: 140 }}
                    placeholder="defaults to the logger serial below if left blank"
                    value={inverterConn.cloud.deviceSn}
                    onChange={(e) => setInverterConn((p) => ({ ...p, cloud: { ...p.cloud, deviceSn: e.target.value } }))}
                  />
                </div>
                {inverterConn.cloud.tokenValid && (
                  <div style={{ fontSize: 12, color: C.teal }}>Logged in to Deye Cloud - the saved session is still valid.</div>
                )}
              </div>
            )}

            {(inverterConn.connectionMethod === 'wifi' || inverterConn.connectionMethod === 'link2') && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 13, color: C.textSecondary, width: 130, flexShrink: 0 }}>Dongle IP address</span>
                <input
                  className="txt-input"
                  style={{ flex: 1, minWidth: 140 }}
                  placeholder="e.g. 192.168.1.50"
                  value={inverterConn.ip}
                  onChange={(e) => setInverterConn((p) => ({ ...p, ip: e.target.value }))}
                />
              </div>
            )}

            {inverterConn.connectionMethod === 'link2' && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 13, color: C.textSecondary, width: 130, flexShrink: 0 }}>Link2 port</span>
                <input
                  type="number"
                  className="kwh-input"
                  style={{ width: 90 }}
                  placeholder="502"
                  value={inverterConn.link2.port}
                  onChange={(e) => setInverterConn((p) => ({ ...p, link2: { ...p.link2, port: e.target.value } }))}
                />
                <span style={{ fontSize: 12, color: C.textFaint }}>Default is 502 - only change this if the logger's own Network Settings page shows Link2 on a different port.</span>
              </div>
            )}

            {!isSetup && inverterConfigured && inverterConn.connectionMethod === 'wifi' && (
              <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.5, margin: '-2px 0 12px 138px' }}>
                If the dongle's IP changes (e.g. your router reassigns it), this reconnects on its own after a few failed polls - scanning the rest of its network for a device answering to the same serial number. Use "Rediscover now" to check immediately instead of waiting.
                {inverterDiscoveryStatus && inverterDiscoveryStatus.lastDiscoveryResult && (
                  <div style={{ marginTop: 4 }}>
                    {inverterDiscoveryStatus.lastDiscoveryResult.found
                      ? `Last scan (${new Date(inverterDiscoveryStatus.lastDiscoveryResult.at).toLocaleString()}): found at ${inverterDiscoveryStatus.lastDiscoveryResult.ip}${inverterDiscoveryStatus.lastDiscoveryResult.ip !== inverterDiscoveryStatus.lastDiscoveryResult.previousIp ? ` (moved from ${inverterDiscoveryStatus.lastDiscoveryResult.previousIp})` : ' (unchanged)'}.`
                      : `Last scan (${new Date(inverterDiscoveryStatus.lastDiscoveryResult.at).toLocaleString()}): ${inverterDiscoveryStatus.lastDiscoveryResult.reason}`}
                  </div>
                )}
              </div>
            )}

            {INVERTER_BRAND_META[inverterBrand].idFields === 'solarman' ? (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 13, color: C.textSecondary, width: 130, flexShrink: 0 }}>Logger serial no.</span>
                <input
                  className="txt-input"
                  style={{ flex: 1, minWidth: 140 }}
                  placeholder="e.g. 2xxxxxxxxx"
                  value={inverterConn.loggerSerial}
                  onChange={(e) => setInverterConn((p) => ({ ...p, loggerSerial: e.target.value }))}
                />
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, color: C.textSecondary, width: 130, flexShrink: 0 }}>Datalog serial no.</span>
                  <input
                    className="txt-input"
                    style={{ flex: 1, minWidth: 140 }}
                    placeholder="e.g. BAxxxxxxxx"
                    value={inverterConn.datalogSerial}
                    onChange={(e) => setInverterConn((p) => ({ ...p, datalogSerial: e.target.value }))}
                  />
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, color: C.textSecondary, width: 130, flexShrink: 0 }}>Inverter serial no.</span>
                  <input
                    className="txt-input"
                    style={{ flex: 1, minWidth: 140 }}
                    placeholder="e.g. SAxxxxxxxx"
                    value={inverterConn.inverterSerial}
                    onChange={(e) => setInverterConn((p) => ({ ...p, inverterSerial: e.target.value }))}
                  />
                </div>
              </>
            )}

            <details style={{ marginBottom: 14 }}>
              <summary style={{ fontSize: 12, color: C.textSecondary, cursor: 'pointer' }}>
                Advanced ({INVERTER_BRAND_META[inverterBrand].idFields === 'solarman' ? 'port / Modbus slave ID' : 'port'})
              </summary>
              <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span style={{ fontSize: 12, color: C.textFaint }}>Port</span>
                  <input className="txt-input" style={{ width: 90 }} value={inverterConn.port} onChange={(e) => setInverterConn((p) => ({ ...p, port: e.target.value }))} />
                </div>
                {INVERTER_BRAND_META[inverterBrand].idFields === 'solarman' && (
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span style={{ fontSize: 12, color: C.textFaint }}>Slave ID</span>
                    <input className="txt-input" style={{ width: 90 }} value={inverterConn.slaveId} onChange={(e) => setInverterConn((p) => ({ ...p, slaveId: e.target.value }))} />
                  </div>
                )}
              </div>
            </details>

            {(() => {
              const meta = INVERTER_BRAND_META[inverterBrand];
              const usingBle = meta.idFields === 'solarman' && inverterConn.connectionMethod === 'bluetooth';
              const usingCloud = meta.idFields === 'solarman' && inverterConn.connectionMethod === 'cloud';
              const usingLink2 = meta.idFields === 'solarman' && inverterConn.connectionMethod === 'link2';
              const cloudReady = !usingCloud || !!(
                inverterConn.cloud.email && inverterConn.cloud.appId &&
                (inverterConn.cloud.password || inverterConn.cloud.passwordSet) &&
                (inverterConn.cloud.appSecret || inverterConn.cloud.appSecretSet)
              );
              const hasIds = meta.idFields === 'solarman'
                ? !!(inverterConn.loggerSerial || (usingCloud && inverterConn.cloud.deviceSn))
                : !!(inverterConn.datalogSerial && inverterConn.inverterSerial);
              const canTest = !inverterTesting && (usingBle || usingCloud || !!inverterConn.ip) && hasIds && cloudReady;
              // Rediscovery is disabled for Link2 too - see the "Honestly" note above: plain Modbus
              // TCP carries no serial number of its own, so there's no way to confirm a scan result
              // is really this dongle (same reason the backend's own discover endpoint refuses it).
              const canDiscover = !isSetup && !usingBle && !usingCloud && !usingLink2 && !inverterDiscovering && !!inverterConn.ip && hasIds;
              return (
                <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
                  <button
                    onClick={async () => {
                      setInverterTesting(true);
                      setInverterTestResult(null);
                      await saveInverterConfigApi(inverterBrand, {
                        ip: inverterConn.ip,
                        port: Number(inverterConn.port) || meta.defaultPort,
                        loggerSerial: inverterConn.loggerSerial,
                        slaveId: Number(inverterConn.slaveId) || 1,
                        datalogSerial: inverterConn.datalogSerial,
                        inverterSerial: inverterConn.inverterSerial,
                        ...(meta.idFields === 'solarman' ? { connectionMethod: inverterConn.connectionMethod } : {}),
                        ...(usingCloud ? { cloud: {
                          email: inverterConn.cloud.email,
                          appId: inverterConn.cloud.appId,
                          region: inverterConn.cloud.region,
                          deviceSn: inverterConn.cloud.deviceSn,
                          // Never send an empty password/appSecret over an already-saved one - blank
                          // here means "leave it as it is", not "clear it".
                          ...(inverterConn.cloud.password ? { password: inverterConn.cloud.password } : {}),
                          ...(inverterConn.cloud.appSecret ? { appSecret: inverterConn.cloud.appSecret } : {}),
                        } } : {}),
                        ...(usingLink2 ? { link2: { port: Number(inverterConn.link2.port) || 502 } } : {}),
                      });
                      const result = await testInverterConnectionApi(inverterBrand);
                      setInverterTestResult(result);
                      setInverterTesting(false);
                      // A successful cloud login/fetch just saved a fresh token server-side - reload
                      // so "Logged in to Deye Cloud" reflects it without needing a page refresh.
                      if (usingCloud && result && !result.error) {
                        const freshCfg = await fetchInverterConfig(inverterBrand);
                        if (freshCfg) setInverterConn((p) => ({ ...p, cloud: { ...p.cloud, ...cloudConnFromCfg(freshCfg) } }));
                      }
                    }}
                    disabled={!canTest}
                    style={{
                      fontSize: 13, padding: '8px 14px', borderRadius: 8, cursor: canTest ? 'pointer' : 'default', fontWeight: 700,
                      border: `1px solid ${C.teal}`, background: C.tealTint, color: C.teal,
                      opacity: canTest ? 1 : 0.5,
                    }}
                  >
                    {inverterTesting ? (usingBle ? 'Connecting over Bluetooth...' : usingCloud ? 'Logging in to Deye Cloud...' : 'Testing...') : 'Test connection'}
                  </button>
                  {!isSetup && !usingBle && !usingCloud && !usingLink2 && (
                    <button
                      onClick={async () => {
                        setInverterDiscovering(true);
                        setInverterDiscoveryResult(null);
                        // Save whatever's typed first, so a rediscovery scans around the IP currently
                        // on screen (not a stale one from before an unsaved edit).
                        await saveInverterConfigApi(inverterBrand, {
                          ip: inverterConn.ip,
                          port: Number(inverterConn.port) || meta.defaultPort,
                          loggerSerial: inverterConn.loggerSerial,
                          slaveId: Number(inverterConn.slaveId) || 1,
                          datalogSerial: inverterConn.datalogSerial,
                          inverterSerial: inverterConn.inverterSerial,
                          ...(meta.idFields === 'solarman' ? { connectionMethod: inverterConn.connectionMethod } : {}),
                        });
                        const result = await discoverInverterApi(inverterBrand);
                        setInverterDiscoveryResult(result);
                        if (result && result.found) {
                          setInverterConn((p) => ({
                            ...p,
                            ...(result.ip ? { ip: result.ip } : {}),
                            ...(result.portChanged && result.port ? { port: result.port } : {}),
                          }));
                        }
                        setInverterDiscoveryStatus(await fetchDiscoveryStatusApi(inverterBrand));
                        setInverterDiscovering(false);
                      }}
                      disabled={!canDiscover}
                      title="Scan the local network for this dongle by its serial number, in case its IP has changed"
                      style={{
                        fontSize: 13, padding: '8px 14px', borderRadius: 8, cursor: canDiscover ? 'pointer' : 'default', fontWeight: 700,
                        border: `1px solid ${C.border}`, background: C.panelAlt, color: C.textSecondary,
                        opacity: canDiscover ? 1 : 0.5,
                      }}
                    >
                      {inverterDiscovering ? 'Scanning network...' : 'Rediscover now'}
                    </button>
                  )}
                  {usingLink2 && (
                    <button
                      onClick={async () => {
                        setLink2ScanRunning(true);
                        setLink2ScanResult(null);
                        await saveInverterConfigApi(inverterBrand, {
                          ip: inverterConn.ip,
                          loggerSerial: inverterConn.loggerSerial,
                          slaveId: Number(inverterConn.slaveId) || 1,
                          connectionMethod: 'link2',
                          link2: { port: Number(inverterConn.link2.port) || 502 },
                        });
                        setLink2ScanResult(await scanLink2RegistersApi(inverterBrand, 0, 2000));
                        setLink2ScanRunning(false);
                      }}
                      disabled={link2ScanRunning || !inverterConn.ip}
                      title="Temporary diagnostic - reads registers 0-1999 directly off the dongle, bypassing the usual register map entirely, to find where live data actually sits on this model"
                      style={{
                        fontSize: 13, padding: '8px 14px', borderRadius: 8, cursor: (link2ScanRunning || !inverterConn.ip) ? 'default' : 'pointer', fontWeight: 700,
                        border: `1px solid ${C.border}`, background: C.panelAlt, color: C.textSecondary,
                        opacity: (link2ScanRunning || !inverterConn.ip) ? 0.5 : 1,
                      }}
                    >
                      {link2ScanRunning ? 'Scanning registers 0-1999...' : 'Diagnostic: scan raw registers'}
                    </button>
                  )}
                </div>
              );
            })()}

            {link2ScanResult && (
              <div
                style={{
                  fontSize: 12, borderRadius: 10, padding: '10px 12px', marginBottom: 12, lineHeight: 1.6,
                  color: link2ScanResult.error ? C.coral : C.textSecondary,
                  background: link2ScanResult.error ? C.coralTint : C.panelAlt,
                  border: `1px solid ${C.border}`,
                }}
              >
                {link2ScanResult.error ? (
                  <div>Scan failed: {link2ScanResult.error}</div>
                ) : (
                  <>
                    <div style={{ marginBottom: 6, color: C.textPrimary, fontWeight: 600 }}>
                      Scanned registers {link2ScanResult.scannedRange.start}-{link2ScanResult.scannedRange.end - 1} ({link2ScanResult.registerCount} read, {link2ScanResult.durationMs}ms)
                      {link2ScanResult.failures.length > 0 ? ` - ${link2ScanResult.failures.length} range(s) failed/rejected, see below` : ''}
                    </div>
                    <div style={{ marginBottom: 6 }}>
                      This is a raw dump, not decoded values - it's here to compare against Deye's own register documentation for this
                      exact model (SUN-...-SG02LP1-EU-AM3) and find which addresses actually hold live, changing numbers.
                    </div>
                    <div style={{ fontWeight: 600, color: C.textPrimary, marginBottom: 4 }}>
                      Non-zero registers ({Object.keys(link2ScanResult.nonZero).length}):
                    </div>
                    <div style={{ fontFamily: 'monospace', fontSize: 12, maxHeight: 240, overflowY: 'auto', background: C.panel, borderRadius: 6, padding: 8, marginBottom: 8 }}>
                      {Object.keys(link2ScanResult.nonZero).length === 0
                        ? '(none - every scanned register came back exactly 0)'
                        : Object.entries(link2ScanResult.nonZero).map(([addr, val]) => (
                            <div key={addr}>{addr}: {val} (0x{Number(val).toString(16)})</div>
                          ))}
                    </div>
                    {link2ScanResult.failures.length > 0 && (
                      <details>
                        <summary style={{ cursor: 'pointer', color: C.textFaint }}>Ranges that failed or were rejected</summary>
                        <div style={{ fontFamily: 'monospace', fontSize: 11, color: C.textFaint, marginTop: 4 }}>
                          {link2ScanResult.failures.map((f, i) => (
                            <div key={i}>{f.start}-{f.start + f.count - 1}: {f.error}</div>
                          ))}
                        </div>
                      </details>
                    )}
                  </>
                )}
              </div>
            )}

            {inverterDiscoveryResult && (
              <div
                style={{
                  fontSize: 12, borderRadius: 10, padding: '10px 12px', marginBottom: 12, lineHeight: 1.5,
                  color: inverterDiscoveryResult.found ? C.teal : C.coral,
                  background: inverterDiscoveryResult.found ? C.tealTint : C.coralTint,
                }}
              >
                <div>
                  {inverterDiscoveryResult.error
                    ? `Couldn't run the scan: ${inverterDiscoveryResult.error}`
                    : inverterDiscoveryResult.found
                    ? [
                        `Found it at ${inverterDiscoveryResult.ip}`,
                        inverterDiscoveryResult.portChanged ? `, listening on port ${inverterDiscoveryResult.port} instead of what was configured` : '',
                        inverterDiscoveryResult.changed || inverterDiscoveryResult.portChanged
                          ? ' - the field(s) above have been updated.'
                          : ' (same IP and port as before).',
                      ].join('')
                    : `No match: ${inverterDiscoveryResult.reason}`}
                </div>

                {!inverterDiscoveryResult.found && inverterDiscoveryResult.unmatchedCandidates && inverterDiscoveryResult.unmatchedCandidates.length > 0 && (
                  <div style={{ marginTop: 10, padding: '8px 10px', borderRadius: 8, background: C.panelAlt, color: C.textSecondary }}>
                    <div style={{ fontWeight: 700, marginBottom: 6, color: C.textPrimary }}>
                      Device(s) that answered but didn't check out - worth a closer look:
                    </div>
                    <ul style={{ margin: 0, paddingLeft: 18 }}>
                      {inverterDiscoveryResult.unmatchedCandidates.map((c, i) => (
                        <li key={i} style={{ marginBottom: 4 }}>
                          <strong>{c.ip}</strong>:{c.port} - {c.hint}
                        </li>
                      ))}
                    </ul>
                    <div style={{ marginTop: 6, color: C.textFaint }}>
                      Worth checking by hand: your router's connected-devices/DHCP list for what each IP is, or opening{' '}
                      {inverterDiscoveryResult.unmatchedCandidates.length === 1 ? 'that address' : 'each address'} in a browser - some of these logger
                      sticks host a small built-in config page.
                    </div>
                  </div>
                )}
              </div>
            )}

            {inverterTestResult && inverterTestResult.error && (
              <div style={{ fontSize: 12, color: C.coral, background: C.coralTint, borderRadius: 10, padding: '10px 12px', marginBottom: 12, lineHeight: 1.5 }}>
                <div>
                  Couldn't get a reading: {inverterTestResult.error}
                  {inverterTestResult.durationMs != null && (
                    <span style={{ color: C.textFaint }}>
                      {' '}(failed after {inverterTestResult.durationMs}ms over {connectionMethodLabel(inverterConn.connectionMethod)}
                      {inverterTestResult.retried ? ', tried twice' : ''})
                    </span>
                  )}
                </div>

                {inverterTestResult.suggestions && inverterTestResult.suggestions.length > 0 && (
                  <ul style={{ margin: '8px 0 0', paddingLeft: 18, color: C.textSecondary }}>
                    {inverterTestResult.suggestions.map((s, i) => (
                      <li key={i} style={{ marginBottom: 4 }}>{s}</li>
                    ))}
                  </ul>
                )}

                {inverterTestResult.portHint && inverterTestResult.portHint.open && (
                  <div style={{ marginTop: 10, padding: '8px 10px', borderRadius: 8, background: C.tealTint, color: C.teal }}>
                    {inverterTestResult.portHint.respondsCorrectly ? (
                      <>
                        Checked: port {inverterTestResult.portHint.port} on this same address <strong>is</strong> open and answered correctly.
                        This dongle is very likely still listening on its normal default port.
                        <div style={{ marginTop: 8 }}>
                          <button
                            onClick={async () => {
                              const meta = INVERTER_BRAND_META[inverterBrand];
                              const altPort = inverterTestResult.portHint.port;
                              setInverterConn((p) => ({ ...p, port: String(altPort) }));
                              setInverterTesting(true);
                              setInverterTestResult(null);
                              await saveInverterConfigApi(inverterBrand, {
                                ip: inverterConn.ip,
                                port: altPort,
                                loggerSerial: inverterConn.loggerSerial,
                                slaveId: Number(inverterConn.slaveId) || 1,
                                datalogSerial: inverterConn.datalogSerial,
                                inverterSerial: inverterConn.inverterSerial,
                                ...(meta.idFields === 'solarman' ? { connectionMethod: inverterConn.connectionMethod } : {}),
                              });
                              const result = await testInverterConnectionApi(inverterBrand);
                              setInverterTestResult(result);
                              setInverterTesting(false);
                            }}
                            style={{ fontSize: 12, padding: '6px 12px', borderRadius: 8, fontWeight: 700, border: `1px solid ${C.teal}`, background: 'transparent', color: C.teal, cursor: 'pointer' }}
                          >
                            Switch to port {inverterTestResult.portHint.port} and test again
                          </button>
                        </div>
                      </>
                    ) : (
                      <>Checked: port {inverterTestResult.portHint.port} on this same address is open, but didn't answer this protocol correctly - probably not the fix here.</>
                    )}
                  </div>
                )}
              </div>
            )}

            {inverterTestResult && inverterTestResult.decoded && (
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 12, color: C.teal, marginBottom: 8, fontWeight: 700 }}>
                  Connected - here's what it read back:{' '}
                  {inverterTestResult.durationMs != null && (
                    <span style={{ color: C.textFaint, fontWeight: 400 }}>
                      ({inverterTestResult.durationMs}ms over {connectionMethodLabel(inverterConn.connectionMethod)}
                      {inverterTestResult.succeededOnRetry ? ' - first attempt stalled, second one went through' : ''})
                    </span>
                  )}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 8, marginBottom: 10 }}>
                  {[
                    ['Battery SOC', inverterTestResult.decoded.batterySocPct, '%'],
                    ['PV1', inverterTestResult.decoded.pv1PowerW, 'W'],
                    ['PV2', inverterTestResult.decoded.pv2PowerW, 'W'],
                    ['PV3', inverterTestResult.decoded.pv3PowerW, 'W'],
                    ['Load', inverterTestResult.decoded.loadPowerW, 'W'],
                  ].map(([label, val, unit]) => (
                    <div key={label} style={{ background: C.panelAlt, borderRadius: 10, padding: '8px 10px' }}>
                      <div style={{ fontSize: 10, color: C.textFaint }}>{label}</div>
                      <div style={{ fontSize: 14, fontWeight: 700, color: C.textPrimary, fontFamily: "'JetBrains Mono', monospace" }}>
                        {val != null ? `${val}${unit}` : '-'}
                      </div>
                    </div>
                  ))}
                </div>
                <div style={{ fontSize: 11, color: C.textFaint, lineHeight: 1.5, marginBottom: 8 }}>
                  Do the SOC% (0-100) and power figures look plausible for right now? If something looks clearly wrong (e.g. SOC
                  way out of range), double check the IP/serial before continuing - don't save a connection that looks broken.
                </div>

                {inverterConn.connectionMethod === 'cloud' && inverterTestResult.decoded.cloudRawUnmapped && inverterTestResult.decoded.cloudRawUnmapped.length > 0 && (
                  <details style={{ marginBottom: 10 }}>
                    <summary style={{ fontSize: 12, color: C.textSecondary, cursor: 'pointer', fontWeight: 700 }}>
                      Cloud data (unmapped) - {inverterTestResult.decoded.cloudRawUnmapped.length} field(s) Deye Cloud sent back that this
                      app doesn't yet recognise
                    </summary>
                    <div style={{ fontSize: 11, color: C.textFaint, lineHeight: 1.5, margin: '6px 0 8px' }}>
                      The cards above are a best-effort guess at common field names - this account's actual response may use
                      different ones. If something you'd expect to see (e.g. PV power) isn't above, it's probably in this list under
                      a different key - worth sharing so the mapping can be corrected.
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 6 }}>
                      {inverterTestResult.decoded.cloudRawUnmapped.map((d, i) => (
                        <div key={i} style={{ background: C.panelAlt, borderRadius: 8, padding: '6px 8px', fontSize: 11 }}>
                          <div style={{ color: C.textFaint }}>{String(d.key)}</div>
                          <div style={{ color: C.textPrimary, fontFamily: "'JetBrains Mono', monospace" }}>
                            {String(d.value)}{d.unit ? ` ${d.unit}` : ''}
                          </div>
                        </div>
                      ))}
                    </div>
                  </details>
                )}

                {inverterBrand !== 'luxpower' && !inverterBatterySignConfirmed && inverterTestResult.decoded.batteryPowerRawW != null && (
                  <div style={{ background: C.amberTint, borderRadius: 10, padding: '10px 12px', marginBottom: 10 }}>
                    <div style={{ fontSize: 11, color: C.textSecondary, lineHeight: 1.5, marginBottom: 8 }}>
                      One thing this protocol doc didn't confirm: which sign means "charging" vs "discharging". Right now the
                      battery power register reads <strong>{inverterTestResult.decoded.batteryPowerRawW}</strong>. Is your battery
                      charging or discharging right now?
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        onClick={async () => {
                          const sign = inverterTestResult.decoded.batteryPowerRawW >= 0 ? 'positive_is_charging' : 'negative_is_charging';
                          await calibrateBatterySignApi(inverterBrand, sign);
                          setInverterBatterySignConfirmed(true);
                        }}
                        style={{ fontSize: 12, padding: '6px 10px', borderRadius: 8, border: `1px solid ${C.teal}`, background: C.tealTint, color: C.teal, cursor: 'pointer', fontWeight: 700 }}
                      >
                        It's charging
                      </button>
                      <button
                        onClick={async () => {
                          const sign = inverterTestResult.decoded.batteryPowerRawW >= 0 ? 'negative_is_charging' : 'positive_is_charging';
                          await calibrateBatterySignApi(inverterBrand, sign);
                          setInverterBatterySignConfirmed(true);
                        }}
                        style={{ fontSize: 12, padding: '6px 10px', borderRadius: 8, border: `1px solid ${C.border}`, background: C.panelAlt, color: C.textSecondary, cursor: 'pointer', fontWeight: 700 }}
                      >
                        It's discharging
                      </button>
                      <button
                        onClick={() => setInverterBatterySignConfirmed(true)}
                        style={{ fontSize: 12, padding: '6px 10px', borderRadius: 8, border: 'none', background: 'none', color: C.textFaint, cursor: 'pointer' }}
                      >
                        Skip for now
                      </button>
                    </div>
                  </div>
                )}

                <button
                  onClick={async () => {
                    setInverterSaveFeedback(null);
                    const result = await saveInverterConfigApi(inverterBrand, { configured: true });
                    if (!result) {
                      setInverterSaveFeedback({ ok: false });
                      return;
                    }
                    setInverterConfigured(true);
                    setHaConfig(autoFillFromDeyeSolar());
                    setHaPrefix('deye_solar');
                    setUseLiveHa(true);
                    setHaSetupDone(true);
                    setInverterSaveFeedback({ ok: true });
                    setTimeout(() => setInverterSaveFeedback((f) => (f && f.ok ? null : f)), 5000);
                  }}
                  style={{ fontSize: 13, padding: '8px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontWeight: 700, background: C.teal, color: C.bg }}
                >
                  {isSetup ? 'Use this connection' : 'Save & use this connection'}
                </button>
                {inverterSaveFeedback && (
                  <div style={{ marginTop: 10, fontSize: 12, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6, color: inverterSaveFeedback.ok ? C.teal : C.coral }}>
                    {inverterSaveFeedback.ok ? <ShieldCheck size={14} /> : <AlertTriangle size={14} />}
                    {inverterSaveFeedback.ok
                      ? 'Saved - this connection is now live on the Overview tab.'
                      : "Couldn't save - check this add-on's own connection (Settings page unreachable?) and try again."}
                  </div>
                )}
              </div>
            )}

            {isSetup && (
              <div style={{ marginTop: 4 }}>
                <button
                  onClick={() => setShowManualHaMapping((v) => !v)}
                  style={{ fontSize: 11, padding: 0, border: 'none', background: 'none', color: C.textFaint, cursor: 'pointer', textDecoration: 'underline' }}
                >
                  {showManualHaMapping ? 'Hide' : 'Already have this on Home Assistant through a different integration?'}
                </button>
              </div>
            )}
          </>
    );
  }

  return (
    <div
      style={{
        background: C.bg,
        minHeight: '100vh',
        padding: 'clamp(16px, 4vw, 40px)',
        fontFamily: "'Manrope', sans-serif",
        color: C.textPrimary,
        transition: 'background 0.3s ease, color 0.3s ease',
      }}
    >
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;700;800&family=JetBrains+Mono:wght@500;700&display=swap');
        * { box-sizing: border-box; }
        @keyframes flowdash { to { stroke-dashoffset: -16; } }
        @keyframes pulseGlow { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.6; transform: scale(1.08); } }
        @keyframes fadeInUp { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes spin { to { transform: rotate(360deg); } }
        .spin-icon { animation: spin 0.9s linear infinite; transform-box: fill-box; transform-origin: center; }
        .flowline { stroke-dasharray: 4 6; animation: flowdash 0.8s linear infinite; }
        .flowline-off { stroke-dasharray: 4 6; opacity: 0.25; }
        .pulse-node { animation: pulseGlow 2.2s ease-in-out infinite; transform-box: fill-box; transform-origin: center; }
        .fade-card { animation: fadeInUp 0.45s ease both; }
        .tile { transition: transform 0.15s ease, box-shadow 0.15s ease; cursor: default; }
        .tile:active { transform: scale(0.97); }
        .theme-btn { transition: transform 0.15s ease, background 0.2s ease; }
        .theme-btn:active { transform: scale(0.92); }
        input[type=range] { -webkit-appearance: none; height: 6px; border-radius: 3px; background: ${C.borderStrong}; }
        input[type=range]::-webkit-slider-thumb { -webkit-appearance: none; width: 20px; height: 20px; border-radius: 50%; background: #fff; border: 3px solid ${C.bg}; cursor: pointer; box-shadow: 0 1px 4px rgba(0,0,0,0.3); margin-top: -1px; }
        input[type=range]::-moz-range-thumb { width: 20px; height: 20px; border-radius: 50%; background: #fff; border: 3px solid ${C.bg}; cursor: pointer; }
        .kwh-input { background: ${C.panelAlt}; border: 1px solid ${C.border}; color: ${C.textPrimary}; border-radius: 8px; padding: 5px 8px; font-family: 'JetBrains Mono', monospace; font-size: 13px; width: 64px; text-align: right; transition: border-color 0.2s ease; }
        .kwh-input:focus { outline: none; border-color: ${C.teal}; }
        /* Hides the native up/down spinner - in narrow fields like these it eats into the already-
           tight text area and crowds the digits against the border, and it looks visually out of
           place against this custom dark theme anyway. */
        .kwh-input::-webkit-outer-spin-button, .kwh-input::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
        .kwh-input[type=number] { -moz-appearance: textfield; appearance: textfield; }
        .chk { width: 20px; height: 20px; accent-color: ${C.teal}; cursor: pointer; flex-shrink: 0; }
        .soc-num { background: ${C.panelAlt}; border: 1px solid ${C.border}; color: ${C.textPrimary}; border-radius: 8px; padding: 6px 10px; font-family: 'JetBrains Mono', monospace; font-size: 15px; width: 72px; text-align: right; }
        .soc-num:focus { outline: none; border-color: ${C.teal}; }
        .txt-input { background: ${C.panelAlt}; border: 1px solid ${C.border}; color: ${C.textPrimary}; border-radius: 8px; padding: 6px 10px; font-family: 'Manrope', sans-serif; font-size: 13px; }
        .txt-input:focus { outline: none; border-color: ${C.teal}; }
        /* iOS Safari auto-zooms the page on focusing any input under 16px - this only
           widens these specific inputs on small screens, so the compact desktop sizing
           above is untouched. */
        @media (max-width: 480px) {
          .kwh-input, .soc-num, .txt-input { font-size: 16px; }
        }
        .icon-btn { background: transparent; border: none; cursor: pointer; display: flex; align-items: center; padding: 4px; transition: opacity 0.15s ease; }
        .icon-btn:active { opacity: 0.5; }
        .card { background: ${C.panel}; border: 1px solid ${C.border}; border-radius: 20px; padding: 18px; margin-bottom: 16px; box-shadow: ${isLightUi ? '0 1px 3px rgba(0,0,0,0.06)' : 'none'}; }
      `}</style>

      <div style={{ maxWidth: 'min(96vw, 900px)', margin: '0 auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {/* Same mark as the footer credit below, just bigger here - deliberately not a new
                icon design (that's the still-pending Palsoft Solar rename/icon work Jon's asked
                to hold off on); this just puts the existing brand mark somewhere people actually
                see it, instead of only in the small faded footer line. */}
            <svg width="30" height="30" viewBox="0 0 100 100" aria-hidden="true" style={{ flexShrink: 0 }}>
              <rect x="34" y="21" width="46" height="30" rx="15" fill="none" stroke={C.textSecondary} strokeWidth="11" />
              <rect x="26" y="21" width="17" height="60" rx="8.5" fill={C.textSecondary} />
              <circle cx="67" cy="36" r="9" fill="#C98A3D" />
            </svg>
            <div>
              <div style={{ fontSize: 22, fontWeight: 800, lineHeight: 1.1 }}>Palsoft Solar</div>
              <div style={{ fontSize: 13, color: C.textSecondary, letterSpacing: 0.2, marginTop: 2 }}>{INVERTER_BRAND_META[inverterBrand].label} inverter monitoring</div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              className="theme-btn"
              onClick={() => setUiMode((m) => (m === 'light' ? 'dark' : 'light'))}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 38, height: 38, borderRadius: 12, border: `1px solid ${C.border}`, background: C.panel, color: C.textSecondary, cursor: 'pointer' }}
              aria-label={uiMode === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
              title={uiMode === 'light' ? 'Switch to dark mode' : 'Switch to light mode - keeps whichever of the 3 looks is selected in Settings'}
            >
              {uiMode === 'light' ? <Moon size={17} /> : <Sun size={17} />}
            </button>
            <button
              onClick={() => setRainDay((r) => !r)}
              style={{
                display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', borderRadius: 12,
                border: `1px solid ${rainDay ? C.coral : C.border}`,
                background: rainDay ? C.coralTint : C.panel,
                color: rainDay ? C.coral : C.textSecondary,
                cursor: 'pointer', fontSize: 13, fontFamily: "'Manrope', sans-serif", fontWeight: 600,
              }}
            >
              {rainDay ? <CloudRain size={16} /> : <Sun size={16} />}
              {rainDay ? 'Rain day' : 'Clear day'}
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 6, marginBottom: 20, overflowX: 'auto', paddingBottom: 4 }}>
          {[
            { id: 'overview', label: 'Overview' },
            { id: 'battery', label: 'Battery & Flow' },
            { id: 'forecast', label: 'Generation & Forecast' },
            { id: 'loads', label: 'Loads & Automation' },
            { id: 'system', label: 'System' },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              style={{
                flexShrink: 0, fontSize: 13, fontWeight: 700, padding: '8px 16px', borderRadius: 10, cursor: 'pointer',
                border: `1px solid ${activeTab === tab.id ? C.teal : C.border}`,
                background: activeTab === tab.id ? C.tealTint : C.panel,
                color: activeTab === tab.id ? C.teal : C.textSecondary,
                fontFamily: "'Manrope', sans-serif",
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {crossTabNotice && (
          <div
            className="fade-card"
            style={{
              fontSize: 12, color: C.textSecondary, background: C.panelAlt, border: `1px solid ${C.border}`,
              borderRadius: 10, padding: '10px 12px', marginBottom: 16, lineHeight: 1.5,
              display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10,
            }}
          >
            <span>{crossTabNotice}</span>
            <button
              onClick={() => setCrossTabNotice(null)}
              style={{ flexShrink: 0, border: 'none', background: 'transparent', color: C.textFaint, cursor: 'pointer', fontSize: 13, lineHeight: 1, padding: 2 }}
              aria-label="Dismiss"
            >
              ✕
            </button>
          </div>
        )}

        {activeTab === 'overview' && (<>
        {/* Overview hero - three distinct looks, same six numbers (heroStats, above) */}
        {uiTheme === 'instrument' && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, marginBottom: 16 }}>
            {heroStats.map((s, i) => (
              <div key={s.key} className="tile fade-card" style={{ animationDelay: `${i * 0.05}s`, background: s.bg, borderRadius: 20, padding: 18 }}>
                <s.icon size={22} color={s.color} />
                <div style={{ fontSize: s.small ? 16 : 28, fontWeight: 800, marginTop: 10, color: C.textPrimary, fontFamily: "'JetBrains Mono', monospace", lineHeight: 1.3 }}>{s.value}</div>
                <div style={{ fontSize: 12, color: C.textSecondary, marginTop: 2 }}>{s.label}</div>
              </div>
            ))}
          </div>
        )}

        {uiTheme === 'flow' && (
          <div className="fade-card" style={{ marginBottom: 16 }}>
            <div style={{
              display: 'flex', alignItems: 'center', gap: 20, background: C.panel, border: `1px solid ${C.border}`,
              borderRadius: 24, padding: 22, marginBottom: 10, backdropFilter: 'blur(14px)', WebkitBackdropFilter: 'blur(14px)',
            }}>
              <svg width="100" height="100" viewBox="0 0 100 100" style={{ flexShrink: 0 }}>
                <defs>
                  <linearGradient id="socRingGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor={heroStats[0].color} />
                    <stop offset="100%" stopColor={C.teal} stopOpacity="0.55" />
                  </linearGradient>
                </defs>
                <circle cx="50" cy="50" r="42" fill="none" stroke={C.border} strokeWidth="9" />
                <circle
                  cx="50" cy="50" r="42" fill="none" stroke="url(#socRingGrad)" strokeWidth="9" strokeLinecap="round"
                  strokeDasharray={2 * Math.PI * 42}
                  strokeDashoffset={2 * Math.PI * 42 * (1 - Math.min(100, Math.max(0, soc)) / 100)}
                  transform="rotate(-90 50 50)"
                  style={{ transition: 'stroke-dashoffset 0.6s ease' }}
                />
              </svg>
              <div>
                <div style={{ fontSize: 34, fontWeight: 800, color: C.textPrimary, fontFamily: "'JetBrains Mono', monospace" }}>{Math.round(soc)}%</div>
                <div style={{ fontSize: 13, color: C.textSecondary, marginTop: 2 }}>Battery state of charge</div>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(105px, 1fr))', gap: 10 }}>
              {heroStats.slice(1).map((s) => (
                <div key={s.key} style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 16, padding: '12px 14px', backdropFilter: 'blur(14px)', WebkitBackdropFilter: 'blur(14px)' }}>
                  <s.icon size={16} color={s.color} />
                  <div style={{ fontSize: s.small ? 15 : 20, fontWeight: 800, marginTop: 8, color: C.textPrimary, fontFamily: "'JetBrains Mono', monospace" }}>{s.value}</div>
                  <div style={{ fontSize: 11, color: C.textSecondary, marginTop: 2 }}>{s.label}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {uiTheme === 'daylight' && (
          <div className="fade-card" style={{ marginBottom: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 22, marginBottom: 18 }}>
              <svg width="92" height="92" viewBox="0 0 92 92" style={{ flexShrink: 0 }}>
                <circle cx="46" cy="46" r="38" fill="none" stroke={C.border} strokeWidth="1.5" />
                <circle
                  cx="46" cy="46" r="38" fill="none" stroke={heroStats[0].color} strokeWidth="1.5"
                  strokeDasharray={2 * Math.PI * 38}
                  strokeDashoffset={2 * Math.PI * 38 * (1 - Math.min(100, Math.max(0, soc)) / 100)}
                  transform="rotate(-90 46 46)"
                  style={{ transition: 'stroke-dashoffset 0.6s ease' }}
                />
              </svg>
              <div>
                <div style={{ fontSize: 32, fontWeight: 600, color: C.textPrimary }}>{Math.round(soc)}%</div>
                <div style={{ fontSize: 13, color: C.textFaint, marginTop: 2 }}>Battery charge</div>
              </div>
            </div>
            <div>
              {heroStats.slice(1).map((s, i) => (
                <div key={s.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '11px 0', borderBottom: i < heroStats.length - 2 ? `1px solid ${C.border}` : 'none' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <s.icon size={15} color={s.color} />
                    <span style={{ fontSize: 13, color: C.textSecondary }}>{s.label}</span>
                  </div>
                  <span style={{ fontSize: 14, fontWeight: 600, color: C.textPrimary }}>{s.value}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {!haSetupDone && (
          <div className="card fade-card" style={{ animationDelay: '0.15s' }}>
            {renderInverterCard('setup')}
          </div>
        )}

        {!haSetupDone && showManualHaMapping && (
          <div className="card fade-card" style={{ animationDelay: '0.17s' }}>
            <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 4 }}>Or: map existing Home Assistant entities manually</div>
            <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.5, margin: '10px 0 14px' }}>
              If you'd rather keep using a separate Deye/Solarman HA integration (e.g. davidrapan/ha-solarman) that's already
              installed and polling your dongle, this app can read its entities instead of connecting to the dongle directly.
              Unlike Luxpower's integration, Deye/Solarman entity names aren't guaranteed to follow one fixed pattern (it
              depends on your parameter file and device name), so treat "Auto-fill" below as a starting guess to verify, not a
              confirmed shortcut - the searchable fields underneath are the reliable path.
            </div>

            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
              <span style={{ fontSize: 13, color: C.textSecondary, flexShrink: 0 }}>Device prefix (guess)</span>
              <input className="txt-input" style={{ flex: 1 }} value={haPrefix} onChange={(e) => setHaPrefix(e.target.value)} />
              <button
                onClick={() => setHaConfig(autoFillHaEntities(haPrefix))}
                style={{ fontSize: 12, padding: '7px 12px', borderRadius: 8, border: `1px solid ${C.amber}`, background: C.amberTint, color: C.amber, cursor: 'pointer', fontWeight: 700, whiteSpace: 'nowrap' }}
              >
                Try auto-fill
              </button>
            </div>

            <details open style={{ marginBottom: 14 }}>
              <summary style={{ fontSize: 12, color: C.textSecondary, cursor: 'pointer' }}>
                Individual entity fields - search your real entities below (open by default since auto-fill isn't confirmed for Deye)
              </summary>
              <div style={{ marginTop: 10 }}>
                <datalist id="sensor-entity-options">
                  {sensorEntities.map((s) => (
                    <option key={s.entity_id} value={s.entity_id}>{s.friendly_name}</option>
                  ))}
                </datalist>
                {Object.keys(HA_ENTITY_SUFFIXES).map((key) => (
                  <div key={key} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
                    <span style={{ fontSize: 11, color: C.textFaint, width: 140, flexShrink: 0 }}>{key}</span>
                    <input
                      className="txt-input"
                      style={{ flex: 1, fontSize: 11 }}
                      list="sensor-entity-options"
                      placeholder="Type to search your entities..."
                      value={haConfig[key]}
                      onChange={(e) => setHaConfig((p) => ({ ...p, [key]: e.target.value }))}
                    />
                  </div>
                ))}
              </div>
            </details>

            {haStatus.lastFetch && (
              <div style={{ fontSize: 11, color: haStatus.error ? C.coral : C.teal, marginBottom: 10 }}>
                {haStatus.error || 'Connected - receiving live data.'}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={() => setUseLiveHa((v) => !v)}
                style={{ fontSize: 13, padding: '8px 14px', borderRadius: 8, border: `1px solid ${useLiveHa ? C.teal : C.border}`, background: useLiveHa ? C.tealTint : C.panelAlt, color: useLiveHa ? C.teal : C.textSecondary, cursor: 'pointer', fontWeight: 700 }}
              >
                {useLiveHa ? 'Live: testing...' : 'Test connection'}
              </button>
              <button
                onClick={() => setHaSetupDone(true)}
                disabled={!useLiveHa || !haStatus.lastFetch || !!haStatus.error}
                style={{
                  fontSize: 13, padding: '8px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontWeight: 700,
                  background: !useLiveHa || !haStatus.lastFetch || haStatus.error ? C.panelAlt : C.teal,
                  color: !useLiveHa || !haStatus.lastFetch || haStatus.error ? C.textFaint : C.bg,
                }}
              >
                Save & hide this setup
              </button>
            </div>
          </div>
        )}

        {haSetupDone && (
          <div className="card fade-card" style={{ animationDelay: '0.17s', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: useLiveHa && !haStatus.error ? C.teal : C.textSecondary }}>
                {useLiveHa ? (haStatus.error ? 'Live data: connection issue' : 'Live data: connected') : 'Live data: off'}
              </div>
              <div style={{ fontSize: 11, color: C.textFaint, marginTop: 2 }}>
                {haStatus.error || (haStatus.lastFetch ? `Updated ${haStatus.lastFetch.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : 'Manual entry mode')}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={() => setUseLiveHa((v) => !v)} style={{ fontSize: 12, padding: '6px 12px', borderRadius: 8, border: `1px solid ${useLiveHa ? C.teal : C.border}`, background: useLiveHa ? C.tealTint : C.panelAlt, color: useLiveHa ? C.teal : C.textSecondary, cursor: 'pointer', fontWeight: 700 }}>
                {useLiveHa ? 'On' : 'Off'}
              </button>
              <button onClick={() => setHaSetupDone(false)} style={{ fontSize: 12, padding: '6px 12px', borderRadius: 8, border: `1px solid ${C.border}`, background: C.panelAlt, color: C.textSecondary, cursor: 'pointer' }}>
                Reconfigure
              </button>
            </div>
          </div>
        )}

        {useLiveHa && liveExcessWatts !== null && (
          <div className="card fade-card" style={{ animationDelay: '0.175s', background: liveExcessWatts > 0 ? C.tealTint : C.panelAlt }}>
            <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 6 }}>Live excess power right now</div>
            <div style={{ fontSize: 26, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace", color: liveExcessWatts > 0 ? C.teal : C.textPrimary }}>
              {liveExcessWatts > 0 ? `+${liveExcessWatts}` : liveExcessWatts} W
            </div>
            <div style={{ fontSize: 11, color: C.textFaint, marginTop: 4 }}>
              {livePvTotal !== null ? `${Math.round(livePvTotal)}W generating` : ''}{liveData.loadPower != null ? ` - ${Math.round(liveData.loadPower)}W load` : ''}
              {liveExcessWatts > 0 ? ' - genuinely spare right now' : ' - no surplus at the moment'}
            </div>
          </div>
        )}

        {useLiveHa && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
            <div className="card fade-card" style={{ animationDelay: '0.176s', padding: 16 }}>
              <div style={{ fontSize: 11, color: C.textFaint, marginBottom: 6 }}>Solar (live)</div>
              <div style={{ fontSize: 20, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace", color: C.amber }}>
                {livePvTotal !== null ? Math.round(livePvTotal) : '-'} W
              </div>
            </div>
            <div className="card fade-card" style={{ animationDelay: '0.177s', padding: 16 }}>
              <div style={{ fontSize: 11, color: C.textFaint, marginBottom: 6 }}>Battery (live)</div>
              <div style={{ fontSize: 20, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace", color: liveFlows && liveFlows.batteryToHome ? C.coral : C.teal }}>
                {liveFlows && liveFlows.batteryToHome ? `-${Math.round(liveData.batteryDischargePower || 0)}` : liveFlows && liveFlows.solarToBattery ? `+${Math.round(liveData.batteryChargePower || 0)}` : '0'} W
              </div>
              {liveData.batteryTemperature != null && (
                <div style={{ fontSize: 10, color: C.textFaint, marginTop: 4 }}>{Math.round(liveData.batteryTemperature)}°C</div>
              )}
            </div>
            <div className="card fade-card" style={{ animationDelay: '0.1775s', padding: 16 }}>
              <div style={{ fontSize: 11, color: C.textFaint, marginBottom: 6 }}>Grid (live)</div>
              <div style={{ fontSize: 20, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace", color: liveFlows && liveFlows.gridToHome ? C.coral : C.textPrimary }}>
                {liveFlows && liveFlows.gridToHome ? `${Math.round(liveData.gridImportPower || 0)}` : liveFlows && liveFlows.homeToGrid ? `${Math.round(liveData.gridExportPower || 0)}` : '0'} W
              </div>
              {liveData.gridConnected != null && (
                <div style={{ fontSize: 10, color: liveData.gridConnected ? C.teal : C.coral, marginTop: 4 }}>
                  {liveData.gridConnected ? 'Connected' : 'No grid feed'}
                </div>
              )}
            </div>
            <div className="card fade-card" style={{ animationDelay: '0.1778s', padding: 16 }}>
              <div style={{ fontSize: 11, color: C.textFaint, marginBottom: 6 }}>Load (live)</div>
              <div style={{ fontSize: 20, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace", color: C.textPrimary }}>
                {liveData.loadPower != null ? Math.round(liveData.loadPower) : '-'} W
              </div>
            </div>
          </div>
        )}

        </>)}

        {activeTab === 'battery' && (<>
        <div className="card fade-card" style={{ animationDelay: '0.18s' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 14 }}>
            <input type="number" className="soc-num" min="0" max="100" value={Math.round(soc)} onChange={(e) => setSoc(Math.max(0, Math.min(100, Number(e.target.value) || 0)))} />
            <span style={{ fontSize: 14, color: C.textSecondary }}>% SOC - drag or type to update</span>
          </div>
          <input type="range" min="0" max="100" step="1" value={soc} onChange={(e) => setSoc(Number(e.target.value))} style={{ width: '100%', marginBottom: 6 }} />
          <div style={{ position: 'relative', height: 22 }}>
            {ticks.map((t) => (
              <div key={t.label} style={{ position: 'absolute', left: `${t.pct}%`, top: 0, transform: 'translateX(-50%)', textAlign: 'center' }}>
                <div style={{ width: 1, height: 6, background: C.borderStrong, margin: '0 auto' }} />
                <div style={{ fontSize: 10, color: C.textFaint, whiteSpace: 'nowrap', marginTop: 2 }}>{t.label}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="card fade-card" style={{ animationDelay: '0.2s', padding: '18px 18px 16px' }}>
          {useLiveHa && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
              <div style={{ display: 'flex', gap: 4 }}>
                <button onClick={() => setPvViewMode('combined')} style={{ fontSize: 11, padding: '4px 10px', borderRadius: 6, border: `1px solid ${pvViewMode === 'combined' ? C.amber : C.border}`, background: pvViewMode === 'combined' ? C.amberTint : C.panelAlt, color: pvViewMode === 'combined' ? C.amber : C.textFaint, cursor: 'pointer', fontFamily: "'Manrope', sans-serif" }}>Combined</button>
                <button onClick={() => setPvViewMode('individual')} style={{ fontSize: 11, padding: '4px 10px', borderRadius: 6, border: `1px solid ${pvViewMode === 'individual' ? C.amber : C.border}`, background: pvViewMode === 'individual' ? C.amberTint : C.panelAlt, color: pvViewMode === 'individual' ? C.amber : C.textFaint, cursor: 'pointer', fontFamily: "'Manrope', sans-serif" }}>PV1 / PV2</button>
              </div>
            </div>
          )}

          {/* viewBox is 440 wide, not 400 - the Home node's value text (anchored "start" at x=356) can run
              to "~12.3 kWh" or longer when there's no live HA data to show watts instead, and a 400-wide
              box was clipping that off past its right edge. Nothing else here is positioned anywhere near
              x=400, so the extra 40 units is just breathing room on the right, not a reflow. */}
          <svg viewBox="0 0 440 330" style={{ width: '100%', maxWidth: 380, display: 'block', margin: '0 auto' }}>
            {/* battery <-> house flow */}
            {(() => {
              const batteryCharging = liveFlows ? liveFlows.solarToBattery : isSolarActive;
              const batteryDischarging = liveFlows ? liveFlows.batteryToHome : !isSolarActive;
              const batteryLineColor = batteryDischarging ? C.teal : batteryCharging ? C.amber : C.border;
              const batteryActive = liveFlows ? (batteryCharging || batteryDischarging) : true;
              return (
                <>
                  <line x1="92" y1="190" x2="140" y2="190" stroke={batteryLineColor} strokeWidth="2.5" className={batteryActive ? 'flowline' : 'flowline-off'} />
                  {batteryActive && (
                    <circle r="4" fill={batteryLineColor}>
                      <animateMotion dur="1.4s" repeatCount="indefinite" path={batteryDischarging ? 'M 92 190 L 140 190' : 'M 140 190 L 92 190'} />
                    </circle>
                  )}
                </>
              );
            })()}

            {/* grid <-> house flow */}
            {(() => {
              const gridImporting = liveFlows ? liveFlows.gridToHome : false;
              const gridExporting = liveFlows ? liveFlows.homeToGrid : false;
              const gridLineColor = gridImporting ? C.coral : gridExporting ? C.teal : C.border;
              const gridActive = gridImporting || gridExporting;
              return (
                <>
                  <line x1="230" y1="230" x2="230" y2="257" stroke={gridLineColor} strokeWidth="2.5" className={gridActive ? 'flowline' : 'flowline-off'} />
                  {gridActive && (
                    <circle r="4" fill={gridLineColor}>
                      <animateMotion dur="1.4s" repeatCount="indefinite" path={gridImporting ? 'M 230 257 L 230 230' : 'M 230 230 L 230 257'} />
                    </circle>
                  )}
                </>
              );
            })()}

            <line x1="220" y1="88" x2="230" y2="58" stroke={C.border} strokeWidth="1.5" />
            <line x1="320" y1="190" x2="352" y2="170" stroke={C.border} strokeWidth="1.5" />

            <polygon points="160,95 300,95 330,150 130,150" fill={C.panelAlt} stroke={C.border} strokeWidth="1.5" />
            {[165, 210, 255].map((x) => (
              <g key={x} className={isSolarActive ? 'pulse-node' : ''}>
                <rect x={x} y="90" width="40" height="16" rx="2" fill={isSolarActive ? C.amberDark : C.panelAlt} stroke={isSolarActive ? C.amber : C.border} strokeWidth="1.5" />
                <line x1={x + 20} y1="90" x2={x + 20} y2="106" stroke={isSolarActive ? C.amber : C.border} strokeWidth="1" />
              </g>
            ))}

            <rect x="140" y="150" width="180" height="80" fill={C.panelAlt} stroke={C.border} strokeWidth="1.5" />
            <rect x="160" y="170" width="20" height="20" fill={C.panel} stroke={C.border} strokeWidth="1.5" />
            <rect x="280" y="170" width="20" height="20" fill={C.panel} stroke={C.border} strokeWidth="1.5" />
            <rect x="218" y="195" width="24" height="35" fill={C.panel} stroke={C.border} strokeWidth="1.5" />

            <circle cx="60" cy="190" r="32" fill={C.panelAlt} stroke={C.teal} strokeWidth="2" className={liveFlows ? (liveFlows.solarToBattery || liveFlows.batteryToHome ? 'pulse-node' : '') : (!isSolarActive ? 'pulse-node' : '')} />
            <foreignObject x="45" y="168" width="30" height="30"><BatteryMedium size={18} color={C.teal} /></foreignObject>
            <text x="60" y="205" textAnchor="middle" fill={C.textPrimary} fontSize="13" fontFamily="JetBrains Mono, monospace" fontWeight="700">{round1(soc)}%</text>
            <text x="60" y="236" textAnchor="middle" fill={C.textFaint} fontSize="10" fontFamily="Manrope, sans-serif">Battery</text>
            <text x="60" y="250" textAnchor="middle" fill={liveFlows ? (liveFlows.batteryToHome ? C.teal : liveFlows.solarToBattery ? C.amber : C.textFaint) : (isSolarActive ? C.amber : C.teal)} fontSize="10" fontFamily="Manrope, sans-serif">
              {liveFlows
                ? (liveFlows.batteryToHome ? `discharging${liveData.batteryDischargePower ? ` ${Math.round(liveData.batteryDischargePower)}W` : ''}` : liveFlows.solarToBattery ? `charging${liveData.batteryChargePower ? ` ${Math.round(liveData.batteryChargePower)}W` : ''}` : 'idle')
                : (isSolarActive ? 'charging' : 'discharging')}
            </text>

            {pvViewMode === 'individual' && useLiveHa ? (
              <>
                <text x="165" y="48" textAnchor="middle" fill={C.textSecondary} fontSize="10" fontFamily="Manrope, sans-serif">PV1</text>
                <text x="165" y="34" textAnchor="middle" fill={pv1Clipping ? C.coral : C.amber} fontSize="12" fontFamily="JetBrains Mono, monospace" fontWeight="700">{liveData.pv1Power != null ? Math.round(liveData.pv1Power) : '-'} W</text>
                <text x="230" y="48" textAnchor="middle" fill={C.textSecondary} fontSize="10" fontFamily="Manrope, sans-serif">PV2</text>
                <text x="230" y="34" textAnchor="middle" fill={pv2Clipping ? C.coral : C.amber} fontSize="12" fontFamily="JetBrains Mono, monospace" fontWeight="700">{liveData.pv2Power != null ? Math.round(liveData.pv2Power) : '-'} W</text>
                {/* PV3 only shown when the connection actually reports it (e.g. Solarman/WiFi on a
                    real 3-string system) - Link2 doesn't report pv3Power at all (no confirmed
                    register, and on Jon's unit the 3rd string isn't connected to panels), and an
                    unconditional "PV3 / - W" box was just dead-weight clutter for every Link2 user,
                    not a real reading. The "individual" toggle button itself is already labelled
                    "PV1 / PV2" for the same reason. */}
                {liveData.pv3Power != null && (
                  <>
                    <text x="295" y="48" textAnchor="middle" fill={C.textSecondary} fontSize="10" fontFamily="Manrope, sans-serif">PV3</text>
                    <text x="295" y="34" textAnchor="middle" fill={pv3Clipping ? C.coral : C.amber} fontSize="12" fontFamily="JetBrains Mono, monospace" fontWeight="700">{Math.round(liveData.pv3Power)} W</text>
                  </>
                )}
              </>
            ) : (
              <>
                <text x="230" y="48" textAnchor="middle" fill={C.textSecondary} fontSize="11" fontFamily="Manrope, sans-serif">Solar</text>
                <text x="230" y="34" textAnchor="middle" fill={C.amber} fontSize="14" fontFamily="JetBrains Mono, monospace" fontWeight="700">
                  {useLiveHa && livePvTotal !== null ? `${Math.round(livePvTotal)} W` : `${todaySolarDisplay} kWh`}
                </text>
              </>
            )}

            <foreignObject x="352" y="140" width="26" height="26"><Home size={16} color={C.textSecondary} /></foreignObject>
            <text x="356" y="185" textAnchor="start" fill={C.textSecondary} fontSize="11" fontFamily="Manrope, sans-serif">Home</text>
            <text x="356" y="200" textAnchor="start" fill={C.textPrimary} fontSize="13" fontFamily="JetBrains Mono, monospace" fontWeight="700">
              {useLiveHa && liveData.loadPower != null ? `${Math.round(liveData.loadPower)} W` : `~${round1(settings.dailyAvgKwh)} kWh`}
            </text>

            <circle cx="230" cy="285" r="28" fill={C.panelAlt} stroke={liveFlows && (liveFlows.gridToHome || liveFlows.homeToGrid) ? (liveFlows.gridToHome ? C.coral : C.teal) : C.border} strokeWidth="2" />
            <foreignObject x="216" y="266" width="28" height="28"><Plug size={16} color={liveFlows && liveFlows.gridToHome ? C.coral : C.textFaint} /></foreignObject>
            <text x="230" y="320" textAnchor="middle" fill={C.textFaint} fontSize="10" fontFamily="Manrope, sans-serif">Grid</text>
            <text x="230" y="306" textAnchor="middle" fill={liveFlows && liveFlows.gridToHome ? C.coral : liveFlows && liveFlows.homeToGrid ? C.teal : C.textFaint} fontSize="11" fontFamily="JetBrains Mono, monospace" fontWeight="700">
              {liveFlows ? (liveFlows.gridToHome ? `${Math.round(liveData.gridImportPower)}W in` : liveFlows.homeToGrid ? `${Math.round(liveData.gridExportPower)}W out` : '0 W') : '-'}
            </text>
          </svg>

          {(pv1Clipping || pv2Clipping || pv3Clipping) && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: C.coralTint, borderRadius: 10, padding: '8px 12px', marginTop: 10 }}>
              <AlertTriangle size={16} color={C.coral} />
              <div style={{ fontSize: 12, color: C.coral }}>
                {['PV1', 'PV2', 'PV3'].filter((_, i) => [pv1Clipping, pv2Clipping, pv3Clipping][i]).join(' and ')} at the {settings.mpptLimitWatts}W per-MPPT limit - likely clipping, panels may be capable of more than the inverter can currently take.
              </div>
            </div>
          )}

          <div style={{ textAlign: 'center', fontSize: 12, color: C.textFaint, marginTop: 6 }}>
            {useLiveHa ? 'Live metered flow' : `${isSolarActive ? 'Solar feeding home and battery' : 'Battery feeding home'} - based on time of day, not live metered flow`}
          </div>
        </div>

        {guidance && (
          <div className="card fade-card" style={{ animationDelay: '0.25s' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
              <div style={{ fontSize: 12, color: C.textSecondary }}>Right now, {formatTime(now)}</div>
              <div style={{ fontSize: 13, fontWeight: 700, color: C.amber }}>{guidance.phase}</div>
            </div>
            <div style={{ fontSize: 14, lineHeight: 1.5 }}>{guidance.message}</div>
            {hasEmpiricalPvData && (
              <div style={{ fontSize: 12, color: C.teal, marginTop: 8, paddingTop: 8, borderTop: `1px solid ${C.border}` }}>
                From your own {profileDayCount}-day history, this array's actual best window runs {String(empiricalPeakWindow.start).padStart(2, '0')}:00-{String(empiricalPeakWindow.end).padStart(2, '0')}:00, averaging ~{peakPvHour.kwh} kWh in its best hour{currentHourGoodSolar ? ' - you\'re in it right now.' : '.'}
              </div>
            )}
          </div>
        )}
        </>)}

        {activeTab === 'forecast' && (<>
        <div className="card fade-card" style={{ animationDelay: '0.3s' }}>
          <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 10 }}>End-of-day prediction</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
            <span style={{ fontSize: 13, color: C.textSecondary, flex: 1 }}>kWh yielded so far today</span>
            <input type="number" className="kwh-input" step="0.1" min="0" value={yieldedToday} onChange={(e) => setYieldedToday(e.target.value)} placeholder="e.g. 10.6" />
          </div>

          {!prediction && (
            <div style={{ fontSize: 13, color: C.textFaint }}>
              Enter today's yield above to see a projection - needs a little way into the day first, since early-morning readings are too small to extrapolate reliably.
            </div>
          )}

          {prediction && (
            <>
              <div style={{ fontSize: 13, lineHeight: 1.5, marginBottom: 14 }}>
                At this pace, today implies roughly <b>{round1(prediction.impliedFullDay)} kWh</b> total, with about <b>{round1(prediction.remainingGen)} kWh</b> still to come before sunset.
                {histForToday && (
                  <span> Your own history for {todayCategory.toLowerCase()} days ({histForToday.count} logged) averages <b>{round1(histForToday.avg)} kWh</b> - {Math.abs(histForToday.avg - prediction.impliedFullDay) < 1 ? 'close to what today is tracking toward.' : histForToday.avg > prediction.impliedFullDay ? 'a bit higher than today is currently tracking.' : 'a bit lower than today is currently tracking.'}</span>
                )}
                {!histForToday && <span> No logged {todayCategory.toLowerCase()}-day history yet to compare against - log today's final total below once the day's done.</span>}
              </div>
              <div style={{ height: 110, marginBottom: 8 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={[
                      { name: 'Now', value: round1(storedKwh) },
                      { name: 'Realistic', value: round1(prediction.realisticKwh) },
                      { name: 'Ceiling', value: round1(prediction.ceilingKwh) },
                    ]}
                    layout="vertical"
                    margin={{ top: 0, right: 50, left: 10, bottom: 0 }}
                  >
                    <XAxis type="number" hide domain={[0, totalKwh]} />
                    <YAxis type="category" dataKey="name" width={64} tick={{ fill: C.textSecondary, fontSize: 12, fontFamily: 'Manrope, sans-serif' }} axisLine={false} tickLine={false} />
                    <Bar dataKey="value" radius={[0, 6, 6, 0]} barSize={22}>
                      <LabelList dataKey="value" position="right" formatter={(v) => `${v} kWh`} style={{ fill: C.textPrimary, fontSize: 12, fontFamily: 'JetBrains Mono, monospace' }} />
                      <Cell fill={C.textFaint} />
                      <Cell fill={C.amber} />
                      <Cell fill={C.teal} />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: C.textSecondary, paddingTop: 10, borderTop: `1px solid ${C.border}` }}>
                <span>Realistic: ~{round1(prediction.realisticPct)}% (assumes ~{round1(prediction.remainingLoadEstimate)} kWh more use today)</span>
                <span>Ceiling: ~{round1(prediction.ceilingPct)}%</span>
              </div>

              <div style={{ marginTop: 16, paddingTop: 16, borderTop: `1px solid ${C.border}` }}>
                <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 10 }}>Potential energy loss (battery already full before the sun is)</div>
                <div style={{ height: 90, marginBottom: 8 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={[
                        { name: 'Remaining solar', value: round1(prediction.remainingGen) },
                        { name: 'Battery headroom', value: round1(batteryHeadroom) },
                        { name: 'Potential loss', value: round1(potentialLoss) },
                      ]}
                      layout="vertical"
                      margin={{ top: 0, right: 50, left: 10, bottom: 0 }}
                    >
                      <XAxis type="number" hide domain={[0, Math.max(prediction.remainingGen, batteryHeadroom, potentialLoss, 1) * 1.15]} />
                      <YAxis type="category" dataKey="name" width={100} tick={{ fill: C.textSecondary, fontSize: 12, fontFamily: 'Manrope, sans-serif' }} axisLine={false} tickLine={false} />
                      <Bar dataKey="value" radius={[0, 6, 6, 0]} barSize={20}>
                        <LabelList dataKey="value" position="right" formatter={(v) => `${v} kWh`} style={{ fill: C.textPrimary, fontSize: 12, fontFamily: 'JetBrains Mono, monospace' }} />
                        <Cell fill={C.teal} />
                        <Cell fill={C.amber} />
                        <Cell fill={potentialLoss > 0.1 ? C.coral : C.textFaint} />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div style={{ fontSize: 12, color: C.textSecondary, lineHeight: 1.5 }}>
                  {potentialLoss > 0.1 ? (
                    <>Your battery has ~{round1(batteryHeadroom)}kWh of room left, but ~{round1(netRemainingSurplus)}kWh of surplus solar is still expected today - about <b style={{ color: C.coral }}>{round1(potentialLoss)}kWh</b> has nowhere to go once the battery's full, assuming no grid export.</>
                  ) : (
                    <>Battery headroom (~{round1(batteryHeadroom)}kWh) comfortably covers today's expected surplus (~{round1(netRemainingSurplus)}kWh) - no loss expected.</>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        <div className="card fade-card" style={{ animationDelay: '0.33s' }}>
          <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 10 }}>Generation by string</div>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '8px 14px', borderRadius: 10, border: `1px solid ${C.teal}`, background: C.tealTint, color: C.teal, fontSize: 13, fontWeight: 700, cursor: stringImporting ? 'default' : 'pointer', marginBottom: 12 }}>
            <Upload size={15} />
            {stringImporting ? 'Reading file...' : 'Choose "Multi Column Chart Data" export'}
            <input type="file" accept=".xls,.xlsx,.csv" multiple onChange={handleStringUpload} disabled={stringImporting} style={{ display: 'none' }} />
          </label>

          {stringImportError && <div style={{ fontSize: 12, color: C.coral, marginBottom: 10 }}>{stringImportError}</div>}

          {stringChartData.length === 0 && !stringImportError && (
            <div style={{ fontSize: 13, color: C.textFaint, lineHeight: 1.5 }}>
              Upload a Luxpower-style yearly export (the sheet with Month, E_pv_all(kWh), E_pv1(kWh), E_pv2(kWh), ... columns) to see how much
              each string has generated, month by month. Also feeds the payback calculator's monthly total automatically - no need to upload twice.
              Not yet confirmed whether your Deye monitoring portal's export uses the same column layout - check before relying on this.
            </div>
          )}

          {Object.keys(capturedPvLog).length > 0 && (
            <div style={{ fontSize: 11, color: C.teal, marginBottom: 10 }}>
              {Object.keys(capturedPvLog).length} day{Object.keys(capturedPvLog).length === 1 ? '' : 's'} captured automatically from live
              Home Assistant data - no upload needed for these or any day going forward. Uploads still cover months before live data was connected.
            </div>
          )}

          {stringChartData.length > 0 && (
            <>
              <div style={{ height: 220, marginBottom: 12 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={stringChartData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                    <XAxis dataKey="month" tick={{ fill: C.textFaint, fontSize: 10, fontFamily: 'Manrope, sans-serif' }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fill: C.textFaint, fontSize: 10, fontFamily: 'Manrope, sans-serif' }} axisLine={false} tickLine={false} />
                    <Tooltip content={<StringChartTooltip />} cursor={{ fill: C.panelAlt, opacity: 0.5 }} />
                    {stringKeys.map((key, i) => (
                      <Bar key={key} dataKey={key} name={key.toUpperCase()} fill={STRING_CHART_COLORS[i % STRING_CHART_COLORS.length]} radius={[4, 4, 0, 0]} />
                    ))}
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: 10 }}>
                {stringKeys.map((key, i) => (
                  <span key={key} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: C.textSecondary }}>
                    <span style={{ width: 10, height: 10, borderRadius: 3, background: STRING_CHART_COLORS[i % STRING_CHART_COLORS.length], display: 'inline-block' }} />
                    {key.toUpperCase()}
                    {stringFirstActiveMonth[key] && (
                      <span style={{ color: C.textFaint }}>
                        (from {new Date(stringFirstActiveMonth[key] + '-01').toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })})
                      </span>
                    )}
                  </span>
                ))}
              </div>
              <div style={{ fontSize: 11, color: C.textFaint, lineHeight: 1.5 }}>
                Months before a string's first non-zero reading, and months that haven't happened yet, are left blank rather than shown
                as zero - neither means "produced nothing," they mean "no data for that reason."
              </div>
            </>
          )}
        </div>

        <div className="card fade-card" style={{ animationDelay: '0.35s' }}>
          <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 10 }}>Generation history</div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' }}>
            <input
              type="date"
              className="txt-input"
              max={now.toISOString().slice(0, 10)}
              value={logDateInput}
              onChange={(e) => setLogDateInput(e.target.value)}
            />
            <select
              value={logCategoryInput}
              onChange={(e) => setLogCategoryInput(e.target.value)}
              className="txt-input"
              style={{ width: 100 }}
            >
              <option value="Clear">Clear</option>
              <option value="Overcast">Overcast</option>
              <option value="Rain">Rain</option>
            </select>
            <input type="number" className="kwh-input" step="0.1" min="0" placeholder="kWh" value={logKwhInput} onChange={(e) => setLogKwhInput(e.target.value)} />
            <button onClick={logGeneration} className="icon-btn" style={{ background: C.tealDark, borderRadius: 6, padding: '5px 10px' }}><Plus size={16} color={C.teal} /></button>
          </div>
          <div style={{ fontSize: 11, color: C.textFaint, marginBottom: 12 }}>
            Pick any past date to backfill - logging a date that's already recorded overwrites that entry, so you can go back and correct an existing day too.
          </div>
          {['Clear', 'Overcast', 'Rain'].map((cat) => {
            const h = historicalAverage(mergedGenerationHistory, cat);
            return (
              <div key={cat} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: C.textSecondary, padding: '4px 0' }}>
                <span>{cat}</span>
                <span style={{ fontFamily: "'JetBrains Mono', monospace" }}>{h ? `${round1(h.avg)} kWh avg (${h.count} logged)` : `${CATEGORY_KWH[cat]} kWh (default, none logged)`}</span>
              </div>
            );
          })}
          {mergedGenerationHistory.length > 0 && (
            <div style={{ marginTop: 12, paddingTop: 12, borderTop: `1px solid ${C.border}` }}>
              {mergedGenerationHistory.slice(0, 8).map((h) => {
                const isAutoCaptured = capturedPvLog[h.date] && capturedPvLog[h.date].pvTotal != null;
                return (
                  <div key={h.date} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 11, color: C.textFaint, padding: '3px 0' }}>
                    <span style={{ flex: 1 }}>{h.date} - {h.category}{isAutoCaptured ? ' (auto)' : ''}</span>
                    <span style={{ fontFamily: "'JetBrains Mono', monospace" }}>{h.kwh} kWh</span>
                    {!isAutoCaptured && (
                      <button className="icon-btn" onClick={() => removeHistoryEntry(h.date)}><Trash2 size={12} color={C.textFaint} /></button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <div style={{ fontSize: 11, color: C.textFaint, marginTop: 8 }}>
            Once a category has a few logged days, its average replaces the generic default everywhere it's used - the forecast panel below and the comparison above.
          </div>
        </div>

        <div className="card fade-card" style={{ animationDelay: '0.42s' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
            <Upload size={16} color={C.textSecondary} />
            <div style={{ fontSize: 13, color: C.textSecondary }}>Import daily export (.xls/.xlsx/.csv)</div>
          </div>
          <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.5, marginBottom: 12 }}>
            Upload the daily export from your inverter's monitoring portal - one sheet per day of 5-10 minute readings.
            This parser was built against Luxpower's export format; Deye's monitoring portal export hasn't been checked
            against it, so try it and see, but trust the live HA data above over this if the two ever disagree.
            For each day this pulls the total PV yield straight into the generation log below (weather category inferred
            from output vs. your installed capacity - override it if a day doesn't match reality, e.g. partial shading),
            and builds an hourly usage profile from the load readings so the "average daily usage" figure reflects how
            you actually live, not a guess.
          </div>
          <label
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
              border: `1.5px dashed ${C.borderStrong}`, borderRadius: 12, padding: '18px 14px',
              cursor: 'pointer', color: C.textSecondary, fontSize: 13, fontFamily: "'Manrope', sans-serif",
              background: C.panelAlt,
            }}
          >
            <Upload size={16} color={C.teal} />
            {importing ? 'Reading file...' : 'Choose file(s) to import'}
            <input type="file" accept=".xls,.xlsx,.csv" multiple onChange={handleInverterUpload} disabled={importing} style={{ display: 'none' }} />
          </label>

          {importError && (
            <div style={{ marginTop: 12, fontSize: 12, color: C.coral, background: C.coralDark, borderRadius: 8, padding: '8px 12px' }}>{importError}</div>
          )}

          {importSummary.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 8 }}>Imported this session ({importSummary.length} day{importSummary.length === 1 ? '' : 's'})</div>
              {importSummary.map((d) => (
                <div key={d.date} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 11, color: C.textFaint, padding: '4px 0', borderTop: `1px solid ${C.border}` }}>
                  <span style={{ flex: 1 }}>{d.date}</span>
                  <span style={{ fontFamily: "'JetBrains Mono', monospace" }}>{d.pvKwh} kWh PV</span>
                  <span style={{ fontFamily: "'JetBrains Mono', monospace" }}>{d.loadKwh} kWh load</span>
                  <select
                    value={d.category}
                    onChange={(e) => overrideImportedCategory(d.date, e.target.value)}
                    style={{ background: C.panel, border: `1px solid ${C.border}`, color: C.textPrimary, borderRadius: 6, fontSize: 11, padding: '3px 4px' }}
                  >
                    <option value="Clear">Clear</option>
                    <option value="Overcast">Overcast</option>
                    <option value="Rain">Rain</option>
                  </select>
                </div>
              ))}
              <div style={{ fontSize: 11, color: C.textFaint, marginTop: 8 }}>
                PV yield and category were written straight into the generation log above. Load figures come from an
                energy balance (PV + battery discharge + grid import - battery charge - grid export), so they may run a
                little off from a metered "load" reading, but they're consistent day to day for spotting patterns.
              </div>
              {importAvgLoad && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12, background: C.tealTint, borderRadius: 10, padding: '10px 14px' }}>
                  <span style={{ fontSize: 12, color: C.textSecondary, flex: 1 }}>These days average <b>{importAvgLoad} kWh/day</b> - update your system setting to match?</span>
                  <button onClick={applyImportedAvgLoad} style={{ fontSize: 11, padding: '6px 10px', borderRadius: 6, border: `1px solid ${C.teal}`, background: C.tealDark, color: C.teal, cursor: 'pointer', fontFamily: "'Manrope', sans-serif", whiteSpace: 'nowrap' }}>Apply</button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="card fade-card" style={{ animationDelay: '0.43s' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
            <Upload size={16} color={C.textSecondary} />
            <div style={{ fontSize: 13, color: C.textSecondary }}>Import from Power Dashboard / Solar</div>
          </div>
          <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.5, marginBottom: 12 }}>
            Bring in history from your existing Power Dashboard (or "Solar") add-on. It runs in the same Home
            Assistant instance, but as a separate add-on with its own private data folder - there's no direct
            access between the two, so this reads a copy of either its <code>storage.json</code> file, or a full
            "Export backup" from it (Settings → Add-ons → that add-on → its own Backup & restore or data folder -
            via the File editor, Samba, or Terminal/SSH add-on, whichever you have). A full backup brings in more
            (it also covers the daily capture log) and archives anything else it contains that this add-on has no
            matching feature for yet, rather than dropping it. Nothing is overwritten blindly: everything found is
            shown below first, already-ticked where it looks safe to bring in (new history, or a setting you
            haven't customised here yet) - review and untick anything you don't want before importing.
          </div>
          <label
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
              border: `1.5px dashed ${C.borderStrong}`, borderRadius: 12, padding: '18px 14px',
              cursor: pdImportReading ? 'default' : 'pointer', color: C.textSecondary, fontSize: 13, fontFamily: "'Manrope', sans-serif",
              background: C.panelAlt,
            }}
          >
            <Upload size={16} color={C.teal} />
            {pdImportReading ? 'Reading file...' : 'Choose storage.json or a backup export'}
            <input type="file" accept=".json" onChange={handlePdImportFile} disabled={pdImportReading} style={{ display: 'none' }} />
          </label>

          {pdImportPreview && pdImportPreview.error && (
            <div style={{ marginTop: 12, fontSize: 12, color: C.coral, background: C.coralDark, borderRadius: 8, padding: '8px 12px' }}>{pdImportPreview.error}</div>
          )}

          {pdImportResult && (
            <div style={{ marginTop: 12, fontSize: 12, color: C.teal, background: C.tealTint, borderRadius: 8, padding: '8px 12px' }}>{pdImportResult}</div>
          )}

          {Array.isArray(pdImportPreview) && (
            <div style={{ marginTop: 14 }}>
              {['history', 'settings'].map((groupKey) => {
                const groupRows = pdImportPreview.filter((r) => r.group === groupKey);
                if (groupRows.length === 0) return null;
                return (
                  <div key={groupKey} style={{ marginBottom: 14 }}>
                    <div style={{ fontSize: 11, color: C.textFaint, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 6 }}>
                      {groupKey === 'history' ? 'History & yield data' : 'ROI & equipment settings (review each diff)'}
                    </div>
                    {groupRows.map((row) => (
                      <label key={row.key} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 0', borderTop: `1px solid ${C.border}`, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={!!pdImportSelected[row.key]}
                          onChange={(e) => setPdImportSelected((prev) => ({ ...prev, [row.key]: e.target.checked }))}
                          style={{ marginTop: 3 }}
                        />
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: 13, color: C.textPrimary, fontWeight: 600 }}>{row.label}</div>
                          <div style={{ fontSize: 11, color: C.textFaint, marginTop: 2, lineHeight: 1.5 }}>{row.note}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                );
              })}
              <button
                onClick={commitPdImport}
                disabled={!Object.values(pdImportSelected).some(Boolean) || pdImportCommitting}
                style={{
                  fontSize: 13, padding: '8px 14px', borderRadius: 8, fontWeight: 700,
                  border: `1px solid ${C.teal}`, background: C.tealTint, color: C.teal,
                  cursor: (Object.values(pdImportSelected).some(Boolean) && !pdImportCommitting) ? 'pointer' : 'default',
                  opacity: (Object.values(pdImportSelected).some(Boolean) && !pdImportCommitting) ? 1 : 0.5,
                }}
              >
                {pdImportCommitting ? 'Importing...' : 'Import selected'}
              </button>
            </div>
          )}
        </div>

        {profileDayCount > 0 && (
          <div className="card fade-card" style={{ animationDelay: '0.44s' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <Activity size={16} color={C.textSecondary} />
              <div style={{ fontSize: 13, color: C.textSecondary }}>Usage pattern by hour ({profileDayCount} day{profileDayCount === 1 ? '' : 's'} of data)</div>
            </div>
            <div style={{ fontSize: 12, color: C.textFaint, marginBottom: 10 }}>
              Average load per hour of day, built from your imported inverter readings. Peak draw is around <b>{String(peakHour.hour).padStart(2, '0')}:00</b>.
            </div>
            <div style={{ height: 140 }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={hourlyProfile} margin={{ top: 4, right: 8, left: -8, bottom: 0 }}>
                  <XAxis dataKey="hour" tickFormatter={(h) => `${h}`} tick={{ fill: C.textFaint, fontSize: 10, fontFamily: 'Manrope, sans-serif' }} axisLine={false} tickLine={false} interval={1} />
                  <YAxis hide />
                  <Bar dataKey="kwh" radius={[3, 3, 0, 0]}>
                    {hourlyProfile.map((d, i) => (
                      <Cell key={i} fill={d.hour === peakHour.hour ? C.coral : C.teal} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div style={{ fontSize: 11, color: C.textFaint, marginTop: 8 }}>
              Useful for deciding when a flexible load (dishwasher, washing machine, hot tub) is least likely to collide with your own peak draw.
            </div>
          </div>
        )}

        {forecastCurve.length > 0 && (
          <div className="card fade-card" style={{ animationDelay: '0.38s' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4 }}>
              <div style={{ fontSize: 12, color: C.textSecondary }}>Forecasted generation today</div>
              <div style={{ fontSize: 11, color: C.textFaint }}>~{round1(forecastCurveTotal)} kWh total</div>
            </div>
            <div style={{ fontSize: 11, color: C.textFaint, marginBottom: 10 }}>
              {prediction ? "Calibrated to today's actual yield so far" : histForToday ? `Based on your own ${todayCategory.toLowerCase()}-day history` : 'Generic estimate - log more days to calibrate this'}
            </div>
            <div style={{ height: 180 }}>
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={forecastCurve} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="forecastFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={C.amber} stopOpacity={0.5} />
                      <stop offset="100%" stopColor={C.amber} stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <XAxis dataKey="label" tick={{ fill: C.textFaint, fontSize: 10, fontFamily: 'Manrope, sans-serif' }} axisLine={false} tickLine={false} interval={Math.ceil(forecastCurve.length / 6)} />
                  <YAxis tick={{ fill: C.textFaint, fontSize: 10, fontFamily: 'Manrope, sans-serif' }} axisLine={false} tickLine={false} width={30} />
                  <Tooltip
                    content={({ active, payload, label }) => {
                      if (!active || !payload || !payload.length) return null;
                      return (
                        <div style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 10, padding: '8px 12px', fontSize: 12 }}>
                          <div style={{ color: C.textPrimary, fontWeight: 700 }}>{label}</div>
                          <div style={{ color: C.amber, fontFamily: "'JetBrains Mono', monospace" }}>{payload[0].value} kW forecast</div>
                        </div>
                      );
                    }}
                  />
                  <Area type="monotone" dataKey="kw" stroke={C.amber} strokeWidth={2} fill="url(#forecastFill)" />
                  {isSolarActive && <ReferenceLine x={forecastCurve.find((p) => p.isNow)?.label} stroke={C.teal} strokeDasharray="3 3" />}
                </AreaChart>
              </ResponsiveContainer>
            </div>
            {liveNowKw !== null && (
              <div style={{ fontSize: 11, color: C.teal, marginTop: 8 }}>
                Actually generating right now: {liveNowKw} kW
              </div>
            )}
            <div style={{ fontSize: 11, color: C.textFaint, marginTop: 6 }}>
              Idealized clear-sky shape, not a cloud-by-cloud prediction - real output will dip below this during cloud cover even on an
              overall clear day.
            </div>
          </div>
        )}

        <div className="card fade-card" style={{ animationDelay: '0.4s' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4 }}>
            <div style={{ fontSize: 12, color: C.textSecondary }}>Solar forecast</div>
            <div style={{ fontSize: 10, color: weatherForecastStatus.error ? C.coral : C.textFaint }}>
              {weatherForecastStatus.error
                ? weatherForecastStatus.error
                : weatherForecastStatus.fetched
                ? `Auto-updated ${new Date(weatherForecastStatus.fetched).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
                : 'Fetching forecast...'}
            </div>
          </div>
          <div style={{ fontSize: 11, color: C.textFaint, marginBottom: 10 }}>Pulled automatically - override any day below if you know better than the forecast.</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 10 }}>
            {manualForecast.map((day, i) => {
              const WIcon = WEATHER_ICONS[CATEGORY_ICON[day.category]];
              const hist = historicalAverage(mergedGenerationHistory, day.category);
              const displayKwh = hist ? round1(hist.avg) : CATEGORY_KWH[day.category];
              return (
                <div key={day.label} style={{ background: C.panelAlt, borderRadius: 10, padding: '12px 8px', textAlign: 'center' }}>
                  <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 6 }}>{day.label}</div>
                  <WIcon size={20} color={day.category === 'Clear' ? C.amber : day.category === 'Rain' ? C.coral : C.textSecondary} style={{ margin: '0 auto 6px' }} />
                  <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 15, fontWeight: 700 }}>{displayKwh}</div>
                  <div style={{ fontSize: 10, color: C.textFaint, marginBottom: 8 }}>kWh est.</div>
                  <select
                    value={day.category}
                    onChange={(e) => updateForecastDay(i, e.target.value)}
                    style={{ width: '100%', background: C.panel, border: `1px solid ${C.border}`, color: C.textPrimary, borderRadius: 6, fontSize: 11, padding: '4px 2px' }}
                  >
                    <option value="Clear">Clear</option>
                    <option value="Overcast">Overcast</option>
                    <option value="Rain">Rain</option>
                  </select>
                </div>
              );
            })}
          </div>
          <div style={{ fontSize: 11, color: C.textFaint, marginTop: 10 }}>
            Auto-updated from a real weather forecast every 3 hours - adjust any day above if you know better than the forecast for that day specifically.
          </div>
        </div>

        </>)}

        {activeTab === 'loads' && (<>

        <div className="card fade-card" style={{ animationDelay: '0.49s' }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: C.textPrimary, marginBottom: 4 }}>Sonoff / eWeLink devices</div>
          <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 10 }}>
            Pulls in smart plugs and switches already set up in Home Assistant so they can be tracked as loads below - reads your HA entities directly, independent of the inverter dongle connection and of "Use live Home Assistant data" in Settings.
          </div>
          {switchEntities.length === 0 ? (
            <div style={{ fontSize: 12, color: C.textFaint }}>No switch entities found yet. Make sure this add-on has been restarted at least once since Home Assistant API access was enabled, then reopen this tab.</div>
          ) : (
            <>
              <button
                onClick={detectSonoffDevices}
                style={{ fontSize: 12, padding: '7px 12px', borderRadius: 8, border: `1px solid ${C.teal}`, background: C.tealTint, color: C.teal, cursor: 'pointer', fontWeight: 700, fontFamily: "'Manrope', sans-serif" }}
              >
                Scan for devices
              </button>

              {detectedDevices.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <div style={{ fontSize: 11, color: C.textFaint, marginBottom: 8 }}>
                    Found {detectedDevices.length} - pick which ones are power loads worth tracking (not door sensors, cameras, etc.)
                  </div>
                  <div style={{ maxHeight: 220, overflowY: 'auto' }}>
                    {detectedDevices.map((d) => (
                      <label key={d.switchEntity} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', fontSize: 12, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={!!selectedDetected[d.switchEntity]}
                          onChange={(e) => setSelectedDetected((p) => ({ ...p, [d.switchEntity]: e.target.checked }))}
                        />
                        <span style={{ flex: 1, color: C.textPrimary }}>{d.label}</span>
                        <span style={{ color: d.powerEntity ? C.teal : C.textFaint, fontSize: 10 }}>{d.powerEntity ? 'has wattage' : 'switch only'}</span>
                      </label>
                    ))}
                  </div>
                  <button
                    onClick={addSelectedDetectedDevices}
                    disabled={!Object.values(selectedDetected).some(Boolean)}
                    style={{ marginTop: 10, fontSize: 12, padding: '7px 12px', borderRadius: 8, border: 'none', cursor: 'pointer', fontWeight: 700, background: C.teal, color: C.bg, opacity: Object.values(selectedDetected).some(Boolean) ? 1 : 0.4 }}
                  >
                    Add selected as loads
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        <div className="card fade-card" style={{ animationDelay: '0.5s', padding: '8px 20px' }}>
          {Object.entries(appliances).map(([key, app], i) => {
            const Icon = ICONS[app.icon] || Plus;
            const isRainDisabled = key === 'geyser' && rainDay;
            const isChecked = !isRainDisabled && !!selected[key];
            const hasExtras = app.cleanToggle || app.hasCount || (app.seasonToggle && app.type !== 'clean') || app.scheduleToggle;
            return (
              <div key={key} style={{ padding: '14px 0', borderTop: i === 0 ? 'none' : `1px solid ${C.border}`, borderLeft: isChecked ? `3px solid ${C.teal}` : '3px solid transparent', paddingLeft: 10, marginLeft: -10, opacity: isRainDisabled ? 0.45 : 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <input type="checkbox" className="chk" checked={isChecked} disabled={isRainDisabled} onChange={() => toggle(key)} />
                  <Icon size={18} color={isChecked ? C.teal : C.textSecondary} style={{ flexShrink: 0 }} />
                  <div style={{ flex: 1, fontSize: 14 }}>{app.label}</div>
                  <input type="number" className="kwh-input" step="0.1" min="0" value={app.kwh} disabled={isRainDisabled} onChange={(e) => updateKwh(key, e.target.value)} />
                  <span style={{ fontSize: 12, color: C.textFaint, width: 26 }}>kWh{app.hasCount ? '/ea' : ''}</span>
                  <button className="icon-btn" onClick={() => removeLoad(key)} aria-label={`Remove ${app.label}`}>
                    <Trash2 size={15} color={C.textFaint} />
                  </button>
                </div>

                {isRainDisabled && <div style={{ fontSize: 11, color: C.coral, marginTop: 6, marginLeft: 42 }}>Using gas geyser today</div>}
                {app.scheduleToggle && app.schedule === 'overnight' && (
                  <div style={{ fontSize: 11, color: C.textFaint, marginTop: 6, marginLeft: 42 }}>~{round1(effectiveKwh(app, sunTimes.sunset))} kWh actually hits the battery, the rest runs on the shared estate supply</div>
                )}
                {app.cleanToggle && app.type === 'clean' && (
                  <div style={{ fontSize: 11, color: C.textFaint, marginTop: 6, marginLeft: 42 }}>One-off deep clean estimate, based on your Aug 29 reading</div>
                )}

                {hasExtras && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10, marginLeft: 42 }}>
                    {app.cleanToggle && (
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button onClick={() => updateType(key, 'regular')} style={{ fontSize: 11, padding: '5px 10px', borderRadius: 6, border: `1px solid ${app.type === 'regular' ? C.teal : C.border}`, background: app.type === 'regular' ? C.tealDark : C.panelAlt, color: app.type === 'regular' ? C.teal : C.textFaint, cursor: 'pointer', fontFamily: "'Manrope', sans-serif" }}>Regular</button>
                        <button onClick={() => updateType(key, 'clean')} style={{ fontSize: 11, padding: '5px 10px', borderRadius: 6, border: `1px solid ${app.type === 'clean' ? C.coral : C.border}`, background: app.type === 'clean' ? C.coralDark : C.panelAlt, color: app.type === 'clean' ? C.coral : C.textFaint, cursor: 'pointer', fontFamily: "'Manrope', sans-serif" }}>Clean day</button>
                      </div>
                    )}
                    {app.hasCount && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <input type="number" className="kwh-input" style={{ width: 40 }} min="1" max="6" step="1" value={app.count} onChange={(e) => updateCount(key, e.target.value)} />
                        <span style={{ fontSize: 12, color: C.textFaint }}>loads</span>
                      </div>
                    )}
                    {app.seasonToggle && app.type !== 'clean' && (
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button onClick={() => updateSeason(key, 'warm')} style={{ fontSize: 11, padding: '5px 10px', borderRadius: 6, border: `1px solid ${app.season === 'warm' ? C.amber : C.border}`, background: app.season === 'warm' ? C.amberDark : C.panelAlt, color: app.season === 'warm' ? C.amber : C.textFaint, cursor: 'pointer', fontFamily: "'Manrope', sans-serif" }}>Warm</button>
                        <button onClick={() => updateSeason(key, 'cold')} style={{ fontSize: 11, padding: '5px 10px', borderRadius: 6, border: `1px solid ${app.season === 'cold' ? C.teal : C.border}`, background: app.season === 'cold' ? C.tealDark : C.panelAlt, color: app.season === 'cold' ? C.teal : C.textFaint, cursor: 'pointer', fontFamily: "'Manrope', sans-serif" }}>Cold</button>
                      </div>
                    )}
                    {app.scheduleToggle && (
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button onClick={() => updateSchedule(key, 'overnight')} style={{ fontSize: 11, padding: '5px 10px', borderRadius: 6, border: `1px solid ${app.schedule === 'overnight' ? C.teal : C.border}`, background: app.schedule === 'overnight' ? C.tealDark : C.panelAlt, color: app.schedule === 'overnight' ? C.teal : C.textFaint, cursor: 'pointer', fontFamily: "'Manrope', sans-serif" }}>Night-restricted</button>
                        <button onClick={() => updateSchedule(key, 'daytime')} style={{ fontSize: 11, padding: '5px 10px', borderRadius: 6, border: `1px solid ${app.schedule === 'daytime' ? C.amber : C.border}`, background: app.schedule === 'daytime' ? C.amberDark : C.panelAlt, color: app.schedule === 'daytime' ? C.amber : C.textFaint, cursor: 'pointer', fontFamily: "'Manrope', sans-serif" }}>Run continuously</button>
                      </div>
                    )}
                  </div>
                )}

                <div style={{ marginTop: 8, marginLeft: 42 }}>
                  <button
                    onClick={() => toggleFlexible(key)}
                    style={{ fontSize: 11, padding: '5px 10px', borderRadius: 6, border: `1px solid ${app.flexible ? C.teal : C.border}`, background: app.flexible ? C.tealDark : 'transparent', color: app.flexible ? C.teal : C.textFaint, cursor: 'pointer', fontFamily: "'Manrope', sans-serif" }}
                  >
                    {app.flexible ? 'Flexible load - automation candidate' : 'Mark as flexible load'}
                  </button>
                  {app.flexible && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                      <input className="txt-input" style={{ width: 140 }} placeholder="Device ID (eWeLink etc.)" value={app.deviceId || ''} onChange={(e) => updateDeviceId(key, e.target.value)} />
                      <input className="txt-input" style={{ flex: 1, minWidth: 160 }} placeholder="Webhook URL (optional)" value={app.webhookUrl || ''} onChange={(e) => updateWebhookUrl(key, e.target.value)} />
                    </div>
                  )}
                </div>

                {switchEntities.length > 0 && (
                  <div style={{ marginTop: 10, marginLeft: 42, padding: '10px 12px', background: C.panelAlt, borderRadius: 10 }}>
                    <div style={{ fontSize: 11, color: C.textFaint, marginBottom: 6 }}>Link to a real Home Assistant device</div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
                      <select className="txt-input" style={{ flex: 1, minWidth: 160, fontSize: 11 }} value={app.switchEntity || ''} onChange={(e) => updateApplianceHaLink(key, 'switchEntity', e.target.value)}>
                        <option value="">No switch linked</option>
                        {switchEntities.map((s) => <option key={s.entity_id} value={s.entity_id}>{s.friendly_name}</option>)}
                      </select>
                      {app.switchEntity && (
                        <button
                          onClick={() => callHaService(app.switchEntity.split('.')[0], 'turn_on', [app.switchEntity])}
                          style={{ fontSize: 11, padding: '6px 10px', borderRadius: 6, border: `1px solid ${C.teal}`, background: C.tealTint, color: C.teal, cursor: 'pointer', fontFamily: "'Manrope', sans-serif" }}
                        >
                          Turn on now
                        </button>
                      )}
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: C.textSecondary }}>
                      <input type="checkbox" checked={!!app.alwaysOn} onChange={(e) => updateApplianceHaLink(key, 'alwaysOn', e.target.checked)} />
                      Always on - exclude from any auto-off automation
                    </label>
                  </div>
                )}
              </div>
            );
          })}
          <div style={{ padding: '14px 0', borderTop: `1px solid ${C.border}` }}>
            <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
              <input className="txt-input" placeholder="New load name" style={{ flex: 1 }} value={newLoadName} onChange={(e) => setNewLoadName(e.target.value)} />
              <input type="number" className="kwh-input" placeholder="kWh" step="0.1" min="0" value={newLoadKwh} onChange={(e) => setNewLoadKwh(e.target.value)} />
              <button className="icon-btn" onClick={addLoad} aria-label="Add load" style={{ background: C.tealDark, borderRadius: 6, padding: '5px 10px' }}>
                <Plus size={16} color={C.teal} />
              </button>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: C.textFaint, marginRight: 2 }}>Icon:</span>
              {ICON_PICKER_OPTIONS.map((key) => {
                const Icon = ICONS[key];
                const selected = newLoadIcon === key;
                return (
                  <button
                    key={key}
                    onClick={() => setNewLoadIcon(key)}
                    aria-label={`Use ${key} icon`}
                    style={{
                      width: 30, height: 30, borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center',
                      border: `1px solid ${selected ? C.teal : C.border}`, background: selected ? C.tealTint : C.panelAlt, cursor: 'pointer',
                    }}
                  >
                    <Icon size={15} color={selected ? C.teal : C.textSecondary} />
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="card fade-card" style={{ animationDelay: '0.55s', padding: 20 }}>
          <div style={{ height: 90, marginBottom: 12 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} layout="vertical" margin={{ top: 0, right: 40, left: 0, bottom: 0 }}>
                <XAxis type="number" hide domain={[0, Math.max(usableKwh, selectedKwh, 1) * 1.15]} />
                <YAxis type="category" dataKey="name" hide />
                <Bar dataKey="value" radius={[0, 6, 6, 0]} barSize={26}>
                  <LabelList dataKey="value" position="right" formatter={(v) => `${v} kWh`} style={{ fill: C.textPrimary, fontSize: 13, fontFamily: 'JetBrains Mono, monospace' }} />
                  {chartData.map((entry, index) => (<Cell key={index} fill={index === 0 ? C.teal : C.amber} />))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div style={{ display: 'flex', gap: 16, fontSize: 12, color: C.textSecondary, marginBottom: 16 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: 3, background: C.teal, display: 'inline-block' }} /> Usable now</span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: 3, background: C.amber, display: 'inline-block' }} /> Selected loads</span>
          </div>
          <div style={{ background: canRun ? C.tealDark : C.coralDark, border: `1px solid ${canRun ? C.teal : C.coral}`, borderRadius: 12, padding: '14px 18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <div style={{ fontSize: 15, fontWeight: 700, color: canRun ? '#A8E8DE' : '#F0B3A8' }}>
                {selectedKwh === 0 ? 'Pick a load to check' : canRun ? 'Yes, you have enough' : 'Not enough - hold off'}
              </div>
              {selectedKwh > 0 && <div style={{ fontSize: 12, color: C.textSecondary, marginTop: 2 }}>Battery would land at {round1(remainingAfterPct)}% after running this</div>}
            </div>
            <Droplets size={22} color={canRun ? C.teal : C.coral} />
          </div>
        </div>

        <div className="card fade-card" style={{ animationDelay: '0.58s', padding: 20 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <Zap size={16} color={C.textSecondary} />
            <div style={{ fontSize: 13, color: C.textSecondary }}>Automation triggers</div>
          </div>
          <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.5, marginBottom: 14 }}>
            Mark a load as "flexible" above to see it here. If you've linked a real switch entity to that appliance,
            "Turn on now" there calls Home Assistant directly - this suggestion logic itself stays a manual call either
            way, weighing more than the simple thresholds below (battery floor, solar otherwise going to waste, your
            panels' actual peak window). The webhook option below still works too, for routing this elsewhere instead.
          </div>

          {flexibleTriggers.length === 0 && (
            <div style={{ fontSize: 12, color: C.textFaint, background: C.panelAlt, borderRadius: 10, padding: '12px 14px' }}>
              No flexible loads marked yet - open a load below and tap "Mark as flexible load".
            </div>
          )}

          {flexibleTriggers.map((t) => {
            const chipColor = t.status === 'trigger' ? C.teal : t.status === 'wait' ? C.amber : C.coral;
            const chipBg = t.status === 'trigger' ? C.tealDark : t.status === 'wait' ? C.amberDark : C.coralDark;
            const chipLabel = t.status === 'trigger' ? 'TRIGGER ON' : t.status === 'wait' ? 'WAIT' : 'HOLD';
            return (
              <div key={t.key} style={{ padding: '12px 0', borderTop: `1px solid ${C.border}` }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
                  <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: 0.4, color: chipColor, background: chipBg, borderRadius: 6, padding: '3px 8px' }}>{chipLabel}</span>
                  <span style={{ fontSize: 14, fontWeight: 700, flex: 1 }}>{t.label}</span>
                  <span style={{ fontSize: 11, color: C.textFaint, fontFamily: "'JetBrains Mono', monospace" }}>{t.kwhNeeded} kWh</span>
                </div>
                <div style={{ fontSize: 12, color: C.textSecondary, lineHeight: 1.4 }}>{t.reason}</div>
                {t.webhookUrl && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                    <button
                      onClick={() => sendTestWebhook(t.key, t.webhookUrl, triggerPayload.triggers.find((x) => x.device === (t.deviceId || t.key)))}
                      style={{ fontSize: 11, padding: '5px 10px', borderRadius: 6, border: `1px solid ${C.border}`, background: C.panelAlt, color: C.textSecondary, cursor: 'pointer', fontFamily: "'Manrope', sans-serif" }}
                    >
                      Send test
                    </button>
                    {webhookStatus[t.key] && <span style={{ fontSize: 11, color: C.textFaint }}>{webhookStatus[t.key]}</span>}
                  </div>
                )}
              </div>
            );
          })}

          {flexibleTriggers.length > 0 && (
            <div style={{ marginTop: 14, paddingTop: 14, borderTop: `1px solid ${C.border}` }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span style={{ fontSize: 12, color: C.textSecondary }}>Integration payload</span>
                <button onClick={() => copyTriggerPayload(triggerPayload)} style={{ fontSize: 11, padding: '5px 10px', borderRadius: 6, border: `1px solid ${C.border}`, background: C.panelAlt, color: C.textSecondary, cursor: 'pointer', fontFamily: "'Manrope', sans-serif" }}>
                  {webhookStatus._copy === 'copied' ? 'Copied!' : 'Copy JSON'}
                </button>
              </div>
              <pre style={{ background: C.panelAlt, borderRadius: 10, padding: 12, fontSize: 10.5, lineHeight: 1.5, color: C.textSecondary, overflowX: 'auto', fontFamily: "'JetBrains Mono', monospace", margin: 0 }}>
                {JSON.stringify(triggerPayload, null, 2)}
              </pre>
            </div>
          )}
        </div>

        {useLiveHa && (
          <div className="card fade-card" style={{ animationDelay: '0.58s' }}>
            <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 4 }}>Automations</div>
            <div style={{ fontSize: 11, color: C.textFaint, lineHeight: 1.5, marginBottom: 14 }}>
              Runs server-side every 60 seconds, independent of whether this page is open. Every threshold and target below
              is something you set - nothing here is hardcoded, so this works the same whether it's your system or someone
              else's who's reused this code with entirely different devices and numbers.
            </div>

            {automationRules.length === 0 && (
              <div style={{ fontSize: 12, color: C.textFaint, background: C.panelAlt, borderRadius: 10, padding: '12px 14px', marginBottom: 14 }}>
                No automations yet - add one below.
              </div>
            )}

            {automationRules.map((rule) => (
              <div key={rule.id} style={{ padding: '12px 0', borderTop: `1px solid ${C.border}` }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <button
                    onClick={() => toggleRule(rule.id)}
                    style={{ fontSize: 11, padding: '4px 10px', borderRadius: 6, border: `1px solid ${rule.enabled ? C.teal : C.border}`, background: rule.enabled ? C.tealTint : C.panelAlt, color: rule.enabled ? C.teal : C.textFaint, cursor: 'pointer', fontFamily: "'Manrope', sans-serif" }}
                  >
                    {rule.enabled ? 'On' : 'Off'}
                  </button>
                  <span style={{ fontSize: 14, fontWeight: 700, flex: 1 }}>{rule.name}</span>
                  <button className="icon-btn" onClick={() => removeRule(rule.id)}><Trash2 size={14} color={C.textFaint} /></button>
                </div>
                <div style={{ fontSize: 12, color: C.textSecondary, marginTop: 4 }}>
                  {rule.triggerType === 'applianceEnergyCap' ? (
                    <>
                      {appliances[rule.applianceKey] ? appliances[rule.applianceKey].label : rule.applianceKey}: off after {rule.dailyCapKwh} kWh/day,
                      unless excess power &gt; {rule.excessOverrideWatts}W - battery floor {rule.batterySafetyFloorPct}% always wins
                    </>
                  ) : (
                    <>
                      When {rule.triggerType === 'batteryBelow' ? `battery < ${rule.triggerValue}%` : rule.triggerType === 'batteryAbove' ? `battery > ${rule.triggerValue}%` : rule.triggerType === 'excessPowerAbove' ? `excess power > ${rule.triggerValue}W` : `excess power < ${rule.triggerValue}W`}
                      {' -> '}
                      {rule.action === 'turnOn' ? 'turn on' : rule.action === 'turnOff' ? 'turn off' : `flash ${rule.warningDurationMin}min then off`}
                      {' '}{(rule.targetEntities || []).join(', ')}
                    </>
                  )}
                </div>
              </div>
            ))}

            <div style={{ marginTop: 14, paddingTop: 14, borderTop: `1px solid ${C.border}` }}>
              <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 8 }}>Add an automation</div>
              <input className="txt-input" style={{ width: '100%', marginBottom: 8 }} placeholder="Name (e.g. Turn off fridge when battery low)" value={newRule.name} onChange={(e) => setNewRule((p) => ({ ...p, name: e.target.value }))} />
              <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                <select className="txt-input" style={{ flex: '1 1 140px' }} value={newRule.triggerType} onChange={(e) => setNewRule((p) => ({ ...p, triggerType: e.target.value }))}>
                  <option value="batteryBelow">Battery below %</option>
                  <option value="batteryAbove">Battery above %</option>
                  <option value="excessPowerAbove">Excess power above W</option>
                  <option value="excessPowerBelow">Excess power below W</option>
                  <option value="applianceEnergyCap">Appliance daily energy cap</option>
                </select>
                {newRule.triggerType !== 'applianceEnergyCap' && (
                  <input type="number" className="kwh-input" style={{ width: 80 }} value={newRule.triggerValue} onChange={(e) => setNewRule((p) => ({ ...p, triggerValue: e.target.value }))} />
                )}
              </div>

              {newRule.triggerType === 'applianceEnergyCap' ? (
                <>
                  <div style={{ fontSize: 11, color: C.textFaint, lineHeight: 1.5, marginBottom: 8 }}>
                    Shuts this appliance off once it's used this much energy today - unless there's genuine excess solar right now, in
                    which case it's left running. A battery safety floor always wins regardless of excess, protecting the battery first.
                  </div>
                  <select
                    className="txt-input"
                    style={{ width: '100%', marginBottom: 8 }}
                    value={newRule.applianceKey}
                    onChange={(e) => {
                      const key = e.target.value;
                      const sw = appliances[key] && appliances[key].switchEntity;
                      setNewRule((p) => ({ ...p, applianceKey: key, targetEntities: sw ? [sw] : [] }));
                    }}
                  >
                    <option value="">Choose an appliance (needs a linked switch)</option>
                    {Object.entries(appliances).filter(([, a]) => a.switchEntity).map(([key, a]) => (
                      <option key={key} value={key}>{a.label}</option>
                    ))}
                  </select>
                  {newRule.applianceKey && appliances[newRule.applianceKey] && !appliances[newRule.applianceKey].powerEntity && (
                    <div style={{ fontSize: 11, color: C.coral, marginBottom: 8 }}>
                      This appliance has no linked power sensor yet - link one in the Loads list above, or this cap can't track its
                      daily energy at all.
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                    <div style={{ flex: '1 1 100px' }}>
                      <span style={{ fontSize: 11, color: C.textFaint }}>Daily cap (kWh)</span>
                      <input type="number" className="kwh-input" style={{ width: '100%' }} value={newRule.dailyCapKwh} onChange={(e) => setNewRule((p) => ({ ...p, dailyCapKwh: e.target.value }))} />
                    </div>
                    <div style={{ flex: '1 1 100px' }}>
                      <span style={{ fontSize: 11, color: C.textFaint }}>Excess override (W)</span>
                      <input type="number" className="kwh-input" style={{ width: '100%' }} value={newRule.excessOverrideWatts} onChange={(e) => setNewRule((p) => ({ ...p, excessOverrideWatts: e.target.value }))} />
                    </div>
                    <div style={{ flex: '1 1 100px' }}>
                      <span style={{ fontSize: 11, color: C.textFaint }}>Battery safety floor (%)</span>
                      <input type="number" className="kwh-input" style={{ width: '100%' }} value={newRule.batterySafetyFloorPct} onChange={(e) => setNewRule((p) => ({ ...p, batterySafetyFloorPct: e.target.value }))} />
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <select className="txt-input" style={{ width: '100%', marginBottom: 8 }} value={newRule.action} onChange={(e) => setNewRule((p) => ({ ...p, action: e.target.value, targetEntities: [] }))}>
                    <option value="turnOn">Turn on</option>
                    <option value="turnOff">Turn off</option>
                    <option value="lightWarning">Flash lights then turn off</option>
                  </select>
                  <select
                    multiple
                    className="txt-input"
                    style={{ width: '100%', marginBottom: 8, height: 80 }}
                    value={newRule.targetEntities}
                    onChange={(e) => setNewRule((p) => ({ ...p, targetEntities: Array.from(e.target.selectedOptions, (o) => o.value) }))}
                  >
                    {(newRule.action === 'lightWarning' ? lightEntities : switchEntities).map((ent) => (
                      <option key={ent.entity_id} value={ent.entity_id}>{ent.friendly_name}</option>
                    ))}
                  </select>
                </>
              )}
              {newRule.action === 'lightWarning' && newRule.triggerType !== 'applianceEnergyCap' && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <span style={{ fontSize: 13, color: C.textSecondary }}>Flash for</span>
                  <input type="number" className="kwh-input" style={{ width: 60 }} value={newRule.warningDurationMin} onChange={(e) => setNewRule((p) => ({ ...p, warningDurationMin: e.target.value }))} />
                  <span style={{ fontSize: 13, color: C.textSecondary }}>min, then off</span>
                </div>
              )}
              <button onClick={addRule} style={{ width: '100%', padding: '10px', borderRadius: 8, border: 'none', background: C.teal, color: C.bg, fontWeight: 700, cursor: 'pointer', fontFamily: "'Manrope', sans-serif" }}>
                Add automation
              </button>
            </div>
          </div>
        )}

        </>)}

        {activeTab === 'system' && (<>
        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="appearance" title="Appearance" icon={<SunDim size={16} color={C.textSecondary} />} animationDelay="0.55s">
          <div style={{ fontSize: 11, fontWeight: 700, color: C.textFaint, marginBottom: 8 }}>Color mode</div>
          <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
            {[{ key: 'dark', label: 'Dark', Icon: Moon }, { key: 'light', label: 'Light', Icon: Sun }].map(({ key, label, Icon }) => (
              <button
                key={key}
                onClick={() => setUiMode(key)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, padding: '10px 16px', borderRadius: 12, cursor: 'pointer',
                  border: uiMode === key ? `2px solid ${C.teal}` : `1px solid ${C.border}`,
                  background: uiMode === key ? C.tealTint : C.panelAlt,
                  color: uiMode === key ? C.teal : C.textPrimary, fontSize: 13, fontWeight: 700,
                }}
              >
                <Icon size={15} />
                {label}
              </button>
            ))}
          </div>
          <div style={{ fontSize: 11, fontWeight: 700, color: C.textFaint, marginBottom: 8 }}>Layout</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
            {Object.entries(UI_THEME_META).map(([key, meta]) => (
              <button
                key={key}
                onClick={() => setUiTheme(key)}
                style={{
                  textAlign: 'left', padding: '12px 14px', borderRadius: 12, cursor: 'pointer',
                  border: uiTheme === key ? `2px solid ${C.teal}` : `1px solid ${C.border}`,
                  background: uiTheme === key ? C.tealTint : C.panelAlt,
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 700, color: uiTheme === key ? C.teal : C.textPrimary, marginBottom: 4 }}>{meta.label}</div>
                <div style={{ fontSize: 11, color: C.textFaint, lineHeight: 1.4 }}>{meta.description}</div>
              </button>
            ))}
          </div>
        </AccordionSection>

        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="backup" title="Backup & restore" icon={<Upload size={16} color={C.textSecondary} />} animationDelay="0.57s">
          <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.5, marginBottom: 14 }}>
            Everything this add-on stores - generation history, settings, warranty records and their
            receipt files, all of it - as one downloadable zip, and a way to load one back in.
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
            <button
              onClick={handleBackupExport}
              disabled={backupExporting}
              style={{
                fontSize: 13, padding: '8px 14px', borderRadius: 8, fontWeight: 700,
                border: `1px solid ${C.teal}`, background: C.tealTint, color: C.teal,
                cursor: backupExporting ? 'default' : 'pointer', opacity: backupExporting ? 0.6 : 1,
              }}
            >
              {backupExporting ? 'Building backup...' : 'Export backup'}
            </button>

            <label
              style={{
                fontSize: 13, padding: '8px 14px', borderRadius: 8, fontWeight: 700,
                border: `1px solid ${C.border}`, background: C.panelAlt, color: C.textSecondary,
                cursor: backupRestoring ? 'default' : 'pointer', opacity: backupRestoring ? 0.6 : 1,
              }}
            >
              {backupRestoring ? 'Restoring...' : 'Restore from backup'}
              <input
                type="file"
                accept=".zip,.json"
                disabled={backupRestoring}
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = (e.target.files || [])[0];
                  e.target.value = '';
                  if (!file) return;
                  // A single .json is the old app's own "export backup" shape (a dump of its
                  // settings/history, not a full folder) - route it to the same tested importer
                  // that already knows how to read and safely merge that shape, rather than the
                  // zip-restore flow below, which would just reject it as an invalid zip.
                  const looksLikeJson = /\.json$/i.test(file.name) || file.type === 'application/json';
                  if (looksLikeJson) {
                    processPdImportFile(file);
                    setCrossTabNotice(
                      `${file.name} looks like a settings/history export - the kind the old app's own backup button made - rather than a full backup zip. Switched you to Generation & Forecast so you can review what it found before bringing anything in.`
                    );
                    setActiveTab('forecast');
                  } else {
                    setBackupResult(null);
                    setBackupRestoreConfirming(file);
                  }
                }}
              />
            </label>
          </div>

          {backupRestoreConfirming && (
            <div style={{ fontSize: 12, color: C.textSecondary, background: C.coralDark, borderRadius: 8, padding: '10px 12px', marginBottom: 12, lineHeight: 1.5 }}>
              This replaces everything currently stored here with what's in <strong>{backupRestoreConfirming.name}</strong> -
              it adds/overwrites every file the backup contains (nothing currently here that isn't in the backup gets deleted).
              A safety copy of what's here right now is saved automatically first, just in case. Proceed?
              <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                <button
                  onClick={() => handleBackupRestoreConfirmed(backupRestoreConfirming)}
                  style={{ fontSize: 12, padding: '6px 12px', borderRadius: 8, fontWeight: 700, border: `1px solid ${C.coral}`, background: 'transparent', color: C.coral, cursor: 'pointer' }}
                >
                  Yes, restore from this backup
                </button>
                <button
                  onClick={() => setBackupRestoreConfirming(null)}
                  style={{ fontSize: 12, padding: '6px 12px', borderRadius: 8, fontWeight: 700, border: `1px solid ${C.border}`, background: 'transparent', color: C.textSecondary, cursor: 'pointer' }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {backupResult && backupResult.error && (
            <div style={{ fontSize: 12, color: C.coral, background: C.coralDark, borderRadius: 8, padding: '10px 12px', lineHeight: 1.5 }}>
              {backupResult.error}
            </div>
          )}

          {backupResult && backupResult.restoredCount != null && (
            <div style={{ fontSize: 12, color: C.teal, background: C.tealTint, borderRadius: 8, padding: '10px 12px', lineHeight: 1.5 }}>
              Restored {backupResult.restoredCount} file(s).
              {backupResult.skipped && backupResult.skipped.length > 0 && (
                <div style={{ color: C.textFaint, marginTop: 4 }}>Skipped: {backupResult.skipped.join('; ')}</div>
              )}
              <div style={{ color: C.textSecondary, marginTop: 6, fontWeight: 600 }}>{backupResult.warning}</div>
              {backupResult.preRestoreSnapshot && (
                <div style={{ color: C.textFaint, marginTop: 4 }}>
                  A copy of what was here before this restore was saved as {backupResult.preRestoreSnapshot} (under this add-on's
                  own data folder, same place you'd find it via File editor/Samba/Terminal) in case you need to undo this.
                </div>
              )}
            </div>
          )}
        </AccordionSection>

        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="connection" title="Inverter connection" icon={<Plug size={16} color={C.textSecondary} />} animationDelay="0.6s">
          {renderInverterCard('settings')}
        </AccordionSection>

        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="inverter-specs" title="Inverter specifications" icon={<Cpu size={16} color={C.textSecondary} />} animationDelay="0.605s">
          {(() => {
            const family = INVERTER_SPEC_FAMILIES[inverterBrand];
            const brandLabel = (INVERTER_BRAND_META[inverterBrand] && INVERTER_BRAND_META[inverterBrand].label) || inverterBrand;

            if (!family) {
              // No researched spec family for this brand yet (LuxPower today) - request/contribute panel instead.
              return (
                <>
                  <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.5, marginBottom: 14 }}>
                    {brandLabel} model specs aren't built into this app yet - its lineup spans too many generations to
                    guess at rather than verify. Tell us which model you have, or add it yourself.
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
                    <input
                      className="txt-input" style={{ flex: '1 1 220px' }}
                      placeholder={`e.g. "${brandLabel} 6kW split-phase model XYZ"`}
                      value={newModelRequestText}
                      onChange={(e) => setNewModelRequestText(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') submitModelRequest(); }}
                    />
                    <button
                      onClick={submitModelRequest}
                      style={{ fontSize: 12, padding: '8px 14px', borderRadius: 8, cursor: 'pointer', fontWeight: 700, border: `1px solid ${C.teal}`, background: C.tealTint, color: C.teal, display: 'flex', alignItems: 'center', gap: 6 }}
                    >
                      <Send size={14} /> Request this model
                    </button>
                  </div>
                  <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.5, marginBottom: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Github size={16} color={C.textSecondary} />
                    <span>Prefer to add it yourself? Contribute at <a href="https://github.com/JonPallatte/Palsoft-Solar" target="_blank" rel="noreferrer" style={{ color: C.teal }}>github.com/JonPallatte/Palsoft-Solar</a>.</span>
                  </div>
                  {modelRequests.length > 0 && (
                    <div style={{ borderTop: `1px solid ${C.border}` }}>
                      {modelRequests.map((r) => (
                        <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', padding: '8px 0', borderBottom: `1px solid ${C.border}`, gap: 10 }}>
                          <span style={{ fontSize: 12, color: C.textSecondary }}>{r.text}</span>
                          <span style={{ fontSize: 11, color: C.textFaint, flexShrink: 0 }}>{new Date(r.date).toLocaleDateString()}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              );
            }

            const model = family.find((m) => m.id === settings.inverterModel) || family[0];
            const sourceUrl = inverterBrand === 'sunsynk' ? SUNSYNK_SPEC_SOURCE_URL : DEYE_SPEC_SOURCE_URL;
            const rows = [
              ['MPPT trackers', `${model.mpptCount} (${model.strings} strings)`],
              ['Max PV input power (DC, to the inverter)', model.maxPvInputW ? `${model.maxPvInputW.toLocaleString()} W` : '-'],
              ['Max PV access power (array oversizing allowance)', model.maxPvAccessW ? `${model.maxPvAccessW.toLocaleString()} W` : '-'],
              ['Per-MPPT limit (feeds "Per-string MPPT limit" below)', model.mpptCount ? `${Math.round(model.maxPvInputW / model.mpptCount).toLocaleString()} W` : '-'],
              ['MPPT voltage range', model.mpptVoltageRange || '-'],
              ['Rated PV input voltage', model.ratedPvVoltage ? `${model.ratedPvVoltage} V` : '-'],
              ['Start-up voltage', model.startupVoltage ? `${model.startupVoltage} V` : '-'],
              ['Max PV operating current', model.maxPvOpCurrent || '-'],
              ['Max PV short-circuit current', model.maxPvIscCurrent || '-'],
              ['Battery voltage range', model.batteryVoltageRange || '-'],
              ['Max charge/discharge current', model.maxChargeDischargeA ? `${model.maxChargeDischargeA} A` : '-'],
              ['Rated AC output power', model.ratedAcW ? `${model.ratedAcW.toLocaleString()} W` : '-'],
              ['Max AC apparent power', model.maxAcVA ? `${model.maxAcVA.toLocaleString()} VA` : '-'],
              ['Rated AC current (@230V)', model.ratedAcA230 ? `${model.ratedAcA230} A` : '-'],
              ['Max AC current (@230V)', model.maxAcA230 ? `${model.maxAcA230} A` : '-'],
            ];
            return (
              <>
                <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.5, marginBottom: 12 }}>
                  Full spec sheet for your {brandLabel} model, straight from the manufacturer's own datasheet - so
                  "Inverter rated power" and "Per-string MPPT limit" in System settings below have something to check
                  against. {inverterBrand === 'deye' ? 'Defaults to your SUN-12K-SG02LP1-EU-AM3-AU.' : `Covers only the ${family.length} ${brandLabel} model(s) below for now.`}
                </div>

                <select
                  value={model.id}
                  onChange={(e) => handleSelectInverterModel(e.target.value)}
                  className="txt-input"
                  style={{ width: '100%', marginBottom: 12 }}
                >
                  {family.map((m) => (
                    <option key={m.id} value={m.id}>{m.label}{m.id === 'sun-12k' ? ' - your unit' : ''}</option>
                  ))}
                </select>

                {pendingModelSpecApply && (
                  <div style={{ background: C.panelAlt, border: `1px solid ${C.teal}`, borderRadius: 10, padding: 12, marginBottom: 12 }}>
                    <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 10, lineHeight: 1.5 }}>
                      This model's rated power is <strong>{pendingModelSpecApply.inverterKw} kW</strong> with a{' '}
                      <strong>{pendingModelSpecApply.mpptLimitWatts} W</strong> per-string MPPT limit - System settings below
                      currently say {settings.inverterKw} kW / {settings.mpptLimitWatts} W. Update those two to match, or leave
                      them as they are?
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        onClick={applyModelSpecsToSettings}
                        style={{ fontSize: 12, padding: '6px 12px', borderRadius: 8, cursor: 'pointer', fontWeight: 700, border: `1px solid ${C.teal}`, background: C.tealTint, color: C.teal }}
                      >
                        Update to match
                      </button>
                      <button
                        onClick={() => setPendingModelSpecApply(null)}
                        style={{ fontSize: 12, padding: '6px 12px', borderRadius: 8, cursor: 'pointer', fontWeight: 600, border: `1px solid ${C.border}`, background: 'transparent', color: C.textSecondary }}
                      >
                        Keep current settings
                      </button>
                    </div>
                  </div>
                )}

                <div style={{ borderTop: `1px solid ${C.border}` }}>
                  {rows.map(([label, value]) => (
                    <div key={label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '7px 0', borderBottom: `1px solid ${C.border}`, gap: 10 }}>
                      <span style={{ fontSize: 12, color: C.textSecondary }}>{label}</span>
                      <span style={{ fontSize: 12, fontWeight: 700, color: C.textPrimary, fontFamily: "'JetBrains Mono', monospace", textAlign: 'right', flexShrink: 0 }}>{value}</span>
                    </div>
                  ))}
                </div>
                <div style={{ fontSize: 11, color: C.textFaint, lineHeight: 1.5, marginTop: 10 }}>
                  {model.confidence}
                </div>
                <div style={{ fontSize: 11, color: C.textFaint, lineHeight: 1.5, marginTop: 6 }}>
                  Source: <a href={sourceUrl} target="_blank" rel="noreferrer" style={{ color: C.teal }}>
                    {inverterBrand === 'deye' ? "Deye's official datasheet (deyeinverter.com)" : "Sunsynk's datasheet (via acdirect.co.za)"}
                  </a>.
                  {inverterBrand === 'deye' && (
                    <> The "-AU" grid-compliance variant only changes which AC grid standard it certifies against
                    (AS4777.2 vs. the EU sheet's standards list, which already includes South Africa's NRS097) - not
                    any figure above.</>
                  )}
                </div>

                <div style={{ fontSize: 11, color: C.textFaint, lineHeight: 1.5, marginTop: 14, paddingTop: 10, borderTop: `1px solid ${C.border}`, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Send size={13} color={C.textFaint} />
                  <span>Own a {brandLabel} model not listed here?</span>
                  <input
                    className="txt-input" style={{ flex: 1, fontSize: 11, padding: '5px 8px' }}
                    placeholder="Model name/number"
                    value={newModelRequestText}
                    onChange={(e) => setNewModelRequestText(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') submitModelRequest(); }}
                  />
                  <button
                    onClick={submitModelRequest}
                    style={{ fontSize: 11, padding: '5px 10px', borderRadius: 6, cursor: 'pointer', fontWeight: 700, border: `1px solid ${C.teal}`, background: C.tealTint, color: C.teal, flexShrink: 0 }}
                  >
                    Request
                  </button>
                </div>
                {modelRequests.length > 0 && (
                  <div style={{ marginTop: 8 }}>
                    {modelRequests.map((r) => (
                      <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', padding: '4px 0', gap: 10 }}>
                        <span style={{ fontSize: 11, color: C.textFaint }}>{r.text}</span>
                        <span style={{ fontSize: 10, color: C.textFaint, flexShrink: 0 }}>{new Date(r.date).toLocaleDateString()}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            );
          })()}
        </AccordionSection>

        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="panel-compatibility" title="Panel compatibility checker" icon={<ShieldCheck size={16} color={C.textSecondary} />} animationDelay="0.607s">
          <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.5, marginBottom: 14 }}>
            A what-if calculator for a panel you're considering buying - it never looks up panel specs
            itself (there's no database of them here), so enter what's on the panel's own datasheet.
            Watt and count are enough for the power check; add Voc and/or Isc from the datasheet for
            the voltage and current checks too. This doesn't change your arrays below - it's just a check.
          </div>

          {(() => {
            const family = INVERTER_SPEC_FAMILIES[inverterBrand];
            const model = family ? (family.find((m) => m.id === settings.inverterModel) || family[0]) : null;
            const stringNames = Object.keys(stringGroups);
            const watt = Number(panelCheckWatt);
            const count = Number(panelCheckCount);
            const voc = Number(panelCheckVoc);
            const isc = Number(panelCheckIsc);
            const existingVoc = Number(panelCheckExistingVoc);
            const targetGroup = panelCheckMode === 'add' ? stringGroups[panelCheckTargetString] : null;
            const existingWatts = panelCheckMode === 'add' && targetGroup ? targetGroup.reduce((sum, a) => sum + a.count * a.watt, 0) : 0;
            const canCompute = watt > 0 && count > 0 && (panelCheckMode === 'new' || panelCheckTargetString);
            const result = canCompute
              ? computePanelCompatibility({
                  watt, count,
                  voc: voc > 0 ? voc : 0,
                  isc: isc > 0 ? isc : 0,
                  mpptLimitWatts: settings.mpptLimitWatts,
                  model,
                  mode: panelCheckMode,
                  existingWatts,
                  existingVoc: existingVoc > 0 ? existingVoc : 0,
                })
              : null;

            return (
              <>
                <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                  {[{ key: 'new', label: 'New string, free MPPT' }, { key: 'add', label: 'Add to existing string' }].map((o) => (
                    <button
                      key={o.key}
                      onClick={() => setPanelCheckMode(o.key)}
                      style={{
                        flex: 1, fontSize: 12, padding: '8px 10px', borderRadius: 8, cursor: 'pointer', fontWeight: 700,
                        border: panelCheckMode === o.key ? `2px solid ${C.teal}` : `1px solid ${C.border}`,
                        background: panelCheckMode === o.key ? C.tealTint : C.panelAlt,
                        color: panelCheckMode === o.key ? C.teal : C.textSecondary,
                      }}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>

                {panelCheckMode === 'add' && (
                  <div style={{ marginBottom: 12 }}>
                    <select
                      className="txt-input"
                      style={{ width: '100%', marginBottom: 8 }}
                      value={panelCheckTargetString}
                      onChange={(e) => setPanelCheckTargetString(e.target.value)}
                    >
                      <option value="">Choose a string...</option>
                      {stringNames.map((s) => (
                        <option key={s} value={s}>{s} ({targetGroup && s === panelCheckTargetString ? existingWatts.toLocaleString() : stringGroups[s].reduce((sum, a) => sum + a.count * a.watt, 0).toLocaleString()}W already there)</option>
                      ))}
                    </select>
                    <input
                      className="txt-input" style={{ width: '100%' }} type="number" min="0" step="any"
                      placeholder="Existing string's Voc, if known (optional - from when it was wired)"
                      value={panelCheckExistingVoc}
                      onChange={(e) => setPanelCheckExistingVoc(e.target.value)}
                    />
                  </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8, marginBottom: 8 }}>
                  <input className="txt-input" placeholder="Brand/model" value={panelCheckBrand} onChange={(e) => setPanelCheckBrand(e.target.value)} />
                  <input className="txt-input" type="number" min="0" step="any" placeholder="Watts (each)" value={panelCheckWatt} onChange={(e) => setPanelCheckWatt(e.target.value)} />
                  <input className="txt-input" type="number" min="0" step="1" placeholder="Count" value={panelCheckCount} onChange={(e) => setPanelCheckCount(e.target.value)} />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8, marginBottom: 14 }}>
                  <input className="txt-input" type="number" min="0" step="any" placeholder="Voc (V, optional)" value={panelCheckVoc} onChange={(e) => setPanelCheckVoc(e.target.value)} />
                  <input className="txt-input" type="number" min="0" step="any" placeholder="Isc (A, optional)" value={panelCheckIsc} onChange={(e) => setPanelCheckIsc(e.target.value)} />
                </div>

                {!canCompute ? (
                  <div style={{ fontSize: 11, color: C.textFaint }}>
                    Enter watts and count{panelCheckMode === 'add' ? ', and pick a string,' : ''} to see a result.
                  </div>
                ) : (
                  <div style={{ background: C.panelAlt, border: `1px solid ${result.verdict === 'compatible' ? C.teal : C.coral}`, borderRadius: 12, padding: 14 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                      {result.verdict === 'compatible' ? <ShieldCheck size={16} color={C.teal} /> : <AlertTriangle size={16} color={C.coral} />}
                      <span style={{ fontSize: 13, fontWeight: 800, color: result.verdict === 'compatible' ? C.teal : C.coral }}>
                        {result.verdict === 'compatible' ? 'Looks compatible' : 'Not compatible as entered'}
                      </span>
                    </div>
                    {result.checks.map((c, i) => (
                      <div key={i} style={{ display: 'flex', gap: 8, padding: '5px 0', fontSize: 11.5, color: C.textSecondary, lineHeight: 1.5 }}>
                        <span style={{ flexShrink: 0, color: c.ok ? C.teal : C.coral, fontWeight: 700 }}>{c.ok ? '✓' : '✗'}</span>
                        <span><strong style={{ color: C.textPrimary }}>{c.label}:</strong> {c.detail}</span>
                      </div>
                    ))}
                    <div style={{ fontSize: 11.5, color: C.textSecondary, lineHeight: 1.5, marginTop: 8, paddingTop: 8, borderTop: `1px solid ${C.border}` }}>
                      <strong style={{ color: C.textPrimary }}>Recommendation:</strong> {result.recommendation}
                    </div>
                  </div>
                )}
              </>
            );
          })()}
        </AccordionSection>

        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="connection-guide" title="Dongle connection guide" icon={<HelpCircle size={16} color={C.textSecondary} />} animationDelay="0.61s">
          <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.5, marginBottom: 14 }}>
            Which of the four methods above to use, and how to get each one talking to Home Assistant for the first time.
            Deye/Sunsynk's WiFi dongle can usually run more than one of these at once (e.g. Link2 alongside WiFi/Link1) -
            switching the toggle above only changes which one <em>this add-on</em> uses, not what's running on the dongle itself.
          </div>

          {[
            {
              id: 'wifi', label: 'WiFi (Link1) - the usual choice',
              body: (
                <>
                  The dongle's IP address and logger serial number are both on a sticker on the dongle itself (the logger
                  serial is the long number, often starting with a digit like 2 or 1). The IP is also shown if you connect
                  to the dongle's own setup WiFi hotspot once (printed on the same sticker, usually named something like
                  "AP_xxxxxxxx") and open its config page in a browser - that page shows which home WiFi network it joined
                  and the IP it got. Once you have both, enter them above, leave "Connect over" on WiFi, and hit "Test
                  connection". This talks to the dongle on port 8899 by default - if that's been changed on the dongle's
                  own network page, update the port under "Advanced" above to match.
                </>
              ),
            },
            {
              id: 'bluetooth', label: 'Bluetooth - a local alternative to WiFi',
              body: (
                <>
                  No IP needed - this add-on finds the dongle over Bluetooth by its logger serial number instead, so only
                  that field is required. After switching to Bluetooth here for the first time, this add-on's Home
                  Assistant Bluetooth permission only takes effect after a restart (Settings → Add-ons → Deye Solar →
                  Restart) - if "Test connection" fails right after switching, that's the first thing to try. Remember
                  only one thing can hold the dongle's Bluetooth connection at a time, so close the Deye app on your phone
                  (and stop any other HA Bluetooth integration pointed at the same dongle) before testing.
                </>
              ),
            },
            {
              id: 'cloud', label: 'Deye Cloud - for a dongle with no local service at all',
              body: (
                <>
                  Register a free developer account at developer.deyecloud.com to get an AppID and AppSecret (separate
                  from your regular Deye Cloud phone-app login, which you'll also need - enter both above). This is the
                  slowest of the four methods, since it only reflects whatever the dongle last uploaded to Deye's servers
                  (every ~3-5 minutes by default), so only use it if the dongle genuinely has no WiFi, Bluetooth, or Link2
                  service you can reach directly.
                </>
              ),
            },
            {
              id: 'link2', label: 'Link2 - a second, faster local connection',
              body: (
                <>
                  Link2 needs switching on in the logger's own Network Settings page (connect to its setup WiFi hotspot
                  or its IP in a browser, the same way as the WiFi method above, and look there for a Link2 or "Modbus
                  TCP" option - the exact wording can vary by firmware version, so check what your logger's own page
                  actually shows rather than assuming). It also needs a recent-enough logger firmware to offer that option
                  at all - older firmware (roughly before the 1.6-1.7 WiFi/BLE firmware line) doesn't show it, in which
                  case the fix is a firmware update from Deye support, not a setting here. Once it's switched on, enter the
                  same IP and logger serial as WiFi above, leave the port at 502 unless the logger's page shows otherwise,
                  and test. Link2 can run alongside WiFi/Link1 and Deye Cloud on the same dongle - switching this add-on's
                  toggle to Link2 doesn't turn the others off on the dongle itself, it just changes which one this add-on
                  polls.
                </>
              ),
            },
          ].map((method) => (
            <div key={method.id} style={{ marginBottom: 10, paddingBottom: 10, borderBottom: `1px solid ${C.border}` }}>
              <button
                onClick={() => setOpenConnectionGuideMethod((p) => (p === method.id ? null : method.id))}
                style={{
                  width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                  background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left', padding: '4px 0',
                  color: C.textSecondary, font: 'inherit',
                }}
              >
                <span style={{ fontSize: 13, fontWeight: openConnectionGuideMethod === method.id ? 700 : 500, color: openConnectionGuideMethod === method.id ? C.textPrimary : C.textSecondary }}>
                  {method.label}
                </span>
                <ChevronDown
                  size={14}
                  color={C.textFaint}
                  style={{ transform: openConnectionGuideMethod === method.id ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s ease', flexShrink: 0 }}
                />
              </button>
              {openConnectionGuideMethod === method.id && (
                <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.6, marginTop: 8 }}>{method.body}</div>
              )}
            </div>
          ))}
        </AccordionSection>

        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="solar-array" title="Solar array and panel cleaning" icon={<SunDim size={16} color={C.textSecondary} />} animationDelay="0.62s">

          {Object.entries(stringGroups).map(([stringName, arraysInString]) => {
            const stringWatts = arraysInString.reduce((sum, a) => sum + a.count * a.watt, 0);
            return (
              <div key={stringName} style={{ marginBottom: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: C.textSecondary, marginBottom: 6, fontWeight: 500 }}>
                  <span>{stringName}</span>
                  <span style={{ fontFamily: "'JetBrains Mono', monospace" }}>{(stringWatts / 1000).toFixed(2)} kW</span>
                </div>
                {arraysInString.map((a) => (
                  <div key={a.id} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, paddingLeft: 10, borderLeft: `2px solid ${C.border}` }}>
                    <input className="txt-input" style={{ flex: 1 }} value={a.name} onChange={(e) => updateArray(a.id, 'name', e.target.value)} />
                    <input type="number" className="kwh-input" style={{ width: 50 }} value={a.count} onChange={(e) => updateArray(a.id, 'count', e.target.value)} />
                    <span style={{ fontSize: 11, color: C.textFaint }}>x</span>
                    <input type="number" className="kwh-input" style={{ width: 60 }} value={a.watt} onChange={(e) => updateArray(a.id, 'watt', e.target.value)} />
                    <span style={{ fontSize: 11, color: C.textFaint, width: 30 }}>W</span>
                    <button className="icon-btn" onClick={() => removeArray(a.id)} aria-label={`Remove ${a.name}`}><Trash2 size={15} color={C.textFaint} /></button>
                  </div>
                ))}
              </div>
            );
          })}

          <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
            <input className="txt-input" placeholder="String name" style={{ width: 110 }} value={newArrayString} onChange={(e) => setNewArrayString(e.target.value)} />
            <input className="txt-input" placeholder="Panel name" style={{ flex: 1 }} value={newArrayName} onChange={(e) => setNewArrayName(e.target.value)} />
            <input type="number" className="kwh-input" style={{ width: 50 }} placeholder="qty" value={newArrayCount} onChange={(e) => setNewArrayCount(e.target.value)} />
            <input type="number" className="kwh-input" style={{ width: 60 }} placeholder="watts" value={newArrayWatt} onChange={(e) => setNewArrayWatt(e.target.value)} />
            <button className="icon-btn" onClick={addArray} style={{ background: C.tealDark, borderRadius: 6, padding: '5px 10px' }} aria-label="Add array"><Plus size={16} color={C.teal} /></button>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, paddingTop: 12, borderTop: `1px solid ${C.border}`, marginBottom: 14 }}>
            <span style={{ color: C.textSecondary }}>Total installed capacity</span>
            <span style={{ fontFamily: "'JetBrains Mono', monospace", fontWeight: 700 }}>{(totalSolarWatts / 1000).toFixed(2)} kW</span>
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14 }}>
            <span style={{ fontSize: 13, color: C.textSecondary, flex: 1 }}>Last cleaned</span>
            <input type="date" className="txt-input" value={solar.lastCleaned} onChange={(e) => setSolar((prev) => ({ ...prev, lastCleaned: e.target.value }))} />
            <button onClick={markCleanedToday} style={{ fontSize: 11, padding: '6px 10px', borderRadius: 6, border: `1px solid ${C.border}`, background: C.panelAlt, color: C.textSecondary, cursor: 'pointer', fontFamily: "'Manrope', sans-serif" }}>Cleaned today</button>
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14 }}>
            <span style={{ fontSize: 13, color: C.textSecondary, flex: 1 }}>Days since meaningful rain</span>
            <input type="number" className="kwh-input" min="0" value={daysSinceRain} onChange={(e) => setDaysSinceRain(Math.max(0, Number(e.target.value) || 0))} />
          </div>

          <div style={{
            background: cleanRec.level === 'due' ? C.coralDark : cleanRec.level === 'watch' ? C.amberDark : C.tealDark,
            border: `1px solid ${cleanRec.level === 'due' ? C.coral : cleanRec.level === 'watch' ? C.amber : C.teal}`,
            borderRadius: 12, padding: '12px 16px', fontSize: 13, lineHeight: 1.5,
            color: cleanRec.level === 'due' ? '#F0B3A8' : cleanRec.level === 'watch' ? '#FAC775' : '#A8E8DE',
          }}>
            {cleanRec.message}
          </div>
          <div style={{ fontSize: 11, color: C.textFaint, marginTop: 8 }}>
            Rule of thumb based on time since cleaning and days since meaningful rain (set manually above) - not a measured soiling reading. Cross-check against your actual E_day output if you want more precision.
          </div>
        </AccordionSection>

        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="api-access" title="External app access" icon={<Settings size={16} color={C.textSecondary} />} animationDelay="0.65s">
          <div style={{ fontSize: 11, color: C.textFaint, lineHeight: 1.5, marginBottom: 10 }}>
            For a native mobile app or any client outside Home Assistant's own ingress - paste this key as the
            X-API-Key header on requests to this add-on's direct port (8300). Only shown here, reached via ingress,
            which is itself already authenticated by Home Assistant.
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 20 }}>
            <input className="txt-input" style={{ flex: 1, fontFamily: "'JetBrains Mono', monospace" }} readOnly value={apiKey || 'Loading...'} onFocus={(e) => e.target.select()} />
            <button
              onClick={() => { navigator.clipboard.writeText(apiKey || ''); }}
              style={{ fontSize: 12, padding: '8px 12px', borderRadius: 8, border: `1px solid ${C.teal}`, background: C.tealTint, color: C.teal, cursor: 'pointer', fontWeight: 700, whiteSpace: 'nowrap' }}
            >
              Copy
            </button>
          </div>
        </AccordionSection>

        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="load-shedding" title="Load shedding (EskomSePush)" icon={<AlertTriangle size={16} color={C.textSecondary} />} animationDelay="0.655s">

          {!eskomAreaId && (
            <>
              <div style={{ fontSize: 11, color: C.textFaint, lineHeight: 1.5, marginBottom: 10 }}>
                Free API token from eskomsepush.gumroad.com/l/api (personal use tier). Then search for your suburb below.
              </div>
              <input
                className="txt-input"
                style={{ width: '100%', marginBottom: 8 }}
                placeholder="EskomSePush API token"
                value={eskomToken}
                onChange={(e) => setEskomToken(e.target.value)}
              />
              <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                <input
                  className="txt-input"
                  style={{ flex: 1 }}
                  placeholder="Search your suburb..."
                  value={eskomSearchText}
                  onChange={(e) => setEskomSearchText(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && searchEskomAreas()}
                />
                <button onClick={searchEskomAreas} style={{ fontSize: 12, padding: '0 14px', borderRadius: 8, border: `1px solid ${C.teal}`, background: C.tealTint, color: C.teal, cursor: 'pointer', fontWeight: 700 }}>
                  Search
                </button>
              </div>
              {eskomSearchResults.map((area) => (
                <button
                  key={area.id}
                  onClick={() => selectEskomArea(area)}
                  style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 10px', marginBottom: 4, borderRadius: 8, border: `1px solid ${C.border}`, background: C.panelAlt, color: C.textPrimary, cursor: 'pointer', fontSize: 12 }}
                >
                  {area.name} <span style={{ color: C.textFaint }}>- {area.region}</span>
                </button>
              ))}
            </>
          )}

          {eskomAreaId && (
            <>
              <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 8 }}>{eskomAreaName}</div>
              {(() => {
                if (!eskomStatus || eskomStatus.error) {
                  return <div style={{ fontSize: 12, color: C.textFaint }}>{eskomStatus && eskomStatus.error ? eskomStatus.error : 'Waiting for first fetch...'}</div>;
                }
                const events = eskomStatus.events || [];
                const nowMs = now.getTime();
                const active = events.find((e) => new Date(e.start).getTime() <= nowMs && new Date(e.end).getTime() >= nowMs);
                const next = events.find((e) => new Date(e.start).getTime() > nowMs);
                if (active) {
                  return (
                    <div style={{ background: C.coralTint, borderRadius: 10, padding: '10px 12px' }}>
                      <div style={{ fontSize: 13, fontWeight: 700, color: C.coral }}>Active now - {active.note}</div>
                      <div style={{ fontSize: 11, color: C.textFaint, marginTop: 2 }}>Until {new Date(active.end).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</div>
                    </div>
                  );
                }
                if (next) {
                  const hoursAway = round1((new Date(next.start).getTime() - nowMs) / 3600000);
                  return (
                    <div style={{ background: C.amberTint, borderRadius: 10, padding: '10px 12px' }}>
                      <div style={{ fontSize: 13, fontWeight: 700, color: C.amber }}>Next: {next.note}</div>
                      <div style={{ fontSize: 11, color: C.textFaint, marginTop: 2 }}>
                        In {hoursAway}h - {new Date(next.start).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} to {new Date(next.end).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                      </div>
                    </div>
                  );
                }
                return <div style={{ fontSize: 12, color: C.teal }}>Nothing scheduled right now.</div>;
              })()}
              <div style={{ fontSize: 10, color: C.textFaint, marginTop: 8 }}>
                {eskomStatus && eskomStatus.fetched ? `Updated ${new Date(eskomStatus.fetched).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : ''}
                {' - checked every 2 hours to stay within the free API tier'}
              </div>

              {useLiveHa && haConfig.gridConnected && (
                <div style={{ marginTop: 14, paddingTop: 14, borderTop: `1px solid ${C.border}` }}>
                  <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 6 }}>Notify me if the grid actually drops</div>
                  <div style={{ fontSize: 11, color: C.textFaint, lineHeight: 1.5, marginBottom: 8 }}>
                    Watches your real grid-connected sensor, not import wattage (which sits near zero on this system regardless of
                    whether grid is even there). Checks nearby community reports once per drop to note whether it looks area-wide -
                    but always notifies on the drop itself either way.
                  </div>
                  <select
                    className="txt-input"
                    style={{ width: '100%' }}
                    value={notifyService}
                    onChange={(e) => setNotifyServiceState(e.target.value)}
                  >
                    <option value="">No notification target selected</option>
                    {notifyServiceOptions.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
              )}
            </>
          )}
        </AccordionSection>

        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="remote-access" title="Remote access" icon={<Globe size={16} color={C.textSecondary} />} animationDelay="0.66s">
          <div style={{ fontSize: 11, color: C.textFaint, lineHeight: 1.5, marginBottom: 14 }}>
            Lets someone reach this system from outside the home network - through a Tailscale Funnel
            URL pointed at this add-on (set up in the guide below), reached at that URL's <code>/remote</code> page.
            Nothing here changes how this Settings page itself works - that stays open to anyone on
            your home network / Home Assistant, exactly as before. Each person below signs in with a
            password and a 6-digit code from an authenticator app (Google Authenticator, Authy, etc.),
            and can optionally add Face ID/Touch ID/Windows Hello afterwards for a quicker unlock on
            one device. Sessions last 30 days. <strong style={{ color: C.textSecondary }}>Admin</strong> gives
            that person's remote sessions the same full access as being on the home network (viewing
            and changing settings included); everyone else gets the read-only dashboard only - toggle
            it per person below.
          </div>

          {remoteUsersLoading ? (
            <div style={{ fontSize: 12, color: C.textFaint, marginBottom: 14 }}>Loading...</div>
          ) : remoteUsers.length === 0 ? (
            <div style={{ fontSize: 12, color: C.textFaint, marginBottom: 14 }}>Nobody's been added yet - add someone below to turn this on for them.</div>
          ) : (
            <div style={{ marginBottom: 16 }}>
              {remoteUsers.map((u) => (
                <div key={u.id} style={{ padding: '10px 0', borderBottom: `1px solid ${C.border}` }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 13, fontWeight: 700, color: C.textPrimary, flex: 1 }}>{u.name}</span>
                    {!u.confirmed && (
                      <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 999, background: C.amberDark, color: '#FAC775' }}>PENDING</span>
                    )}
                    {u.webAuthnCount > 0 && (
                      <span title="Has Face ID / Touch ID / Windows Hello set up" style={{ display: 'inline-flex' }}>
                        <ShieldCheck size={13} color={C.teal} />
                      </span>
                    )}
                    <button
                      onClick={() => handleToggleRemoteAdmin(u.id, !u.isAdmin)}
                      title={u.isAdmin ? 'Full access, same as the home network - click to make view-only' : 'Read-only /remote dashboard - click to grant full admin access'}
                      style={{
                        fontSize: 10, padding: '3px 8px', borderRadius: 6, cursor: 'pointer', fontWeight: 700,
                        border: `1px solid ${u.isAdmin ? C.coral : C.border}`,
                        background: u.isAdmin ? C.coralTint : 'transparent',
                        color: u.isAdmin ? C.coral : C.textFaint,
                      }}
                    >
                      {u.isAdmin ? 'Admin' : 'View only'}
                    </button>
                    <button
                      onClick={() => handleDeleteRemotePerson(u.id)}
                      style={{
                        fontSize: 10, padding: '3px 8px', borderRadius: 6, cursor: 'pointer', fontWeight: 700,
                        border: `1px solid ${remoteArmedDelete === `user:${u.id}` ? C.coral : C.border}`,
                        background: remoteArmedDelete === `user:${u.id}` ? C.coralDark : 'transparent',
                        color: remoteArmedDelete === `user:${u.id}` ? '#F0B3A8' : C.textFaint,
                      }}
                    >
                      {remoteArmedDelete === `user:${u.id}` ? 'Click to confirm' : 'Remove'}
                    </button>
                  </div>
                  {u.sessions.length > 0 && (
                    <div style={{ marginTop: 6, paddingLeft: 2 }}>
                      {u.sessions.map((s) => (
                        <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: C.textFaint, padding: '2px 0' }}>
                          <Smartphone size={12} color={C.textFaint} />
                          <span style={{ flex: 1 }}>
                            Signed in {new Date(s.createdAt).toLocaleDateString()}
                            {s.userAgent ? ` - ${s.userAgent.slice(0, 40)}` : ''}
                          </span>
                          <button
                            onClick={() => handleRevokeRemoteSession(s.id)}
                            style={{
                              fontSize: 10, padding: '2px 7px', borderRadius: 6, cursor: 'pointer', fontWeight: 600,
                              border: `1px solid ${remoteArmedDelete === `session:${s.id}` ? C.coral : C.border}`,
                              background: remoteArmedDelete === `session:${s.id}` ? C.coralDark : 'transparent',
                              color: remoteArmedDelete === `session:${s.id}` ? '#F0B3A8' : C.textFaint,
                            }}
                          >
                            {remoteArmedDelete === `session:${s.id}` ? 'Confirm' : 'Sign out'}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {pendingRemoteEnrollment ? (
            <div style={{ background: C.panelAlt, border: `1px solid ${C.border}`, borderRadius: 12, padding: 14, marginBottom: 16 }}>
              <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 10 }}>
                Scan this with an authenticator app for <strong>{pendingRemoteEnrollment.name}</strong>, then enter the
                code it shows to finish adding them. This QR is only ever shown this once.
              </div>
              <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start', flexWrap: 'wrap', marginBottom: 10 }}>
                {pendingRemoteEnrollment.qrDataUrl && (
                  <img src={pendingRemoteEnrollment.qrDataUrl} alt="Scan to enrol authenticator app" style={{ width: 120, height: 120, borderRadius: 8, background: '#fff', padding: 6 }} />
                )}
                <div style={{ flex: 1, minWidth: 160 }}>
                  <div style={{ fontSize: 10, color: C.textFaint, marginBottom: 4 }}>Can't scan? Enter this key manually:</div>
                  <div style={{ fontSize: 11, fontFamily: "'JetBrains Mono', monospace", color: C.textPrimary, wordBreak: 'break-all', marginBottom: 10 }}>{pendingRemoteEnrollment.secret}</div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="txt-input" style={{ width: 100, fontFamily: "'JetBrains Mono', monospace" }}
                      placeholder="123456" inputMode="numeric" maxLength={6}
                      value={remoteConfirmCode} onChange={(e) => setRemoteConfirmCode(e.target.value.replace(/\D/g, ''))}
                    />
                    <button
                      onClick={handleConfirmRemotePerson} disabled={remoteConfirmBusy}
                      style={{ fontSize: 12, padding: '8px 14px', borderRadius: 8, border: `1px solid ${C.teal}`, background: C.tealTint, color: C.teal, cursor: remoteConfirmBusy ? 'default' : 'pointer', fontWeight: 700 }}
                    >
                      {remoteConfirmBusy ? 'Checking...' : 'Confirm'}
                    </button>
                  </div>
                  {remoteConfirmError && <div style={{ fontSize: 11, color: C.coral, marginTop: 6 }}>{remoteConfirmError}</div>}
                </div>
              </div>
              <button
                onClick={() => { setPendingRemoteEnrollment(null); setRemoteConfirmError(null); }}
                style={{ fontSize: 11, color: C.textFaint, background: 'transparent', border: 'none', cursor: 'pointer', textDecoration: 'underline', padding: 0 }}
              >
                Do this later instead
              </button>
            </div>
          ) : (
            <div style={{ marginBottom: 6 }}>
              <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 8, fontWeight: 600 }}>Add a person</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                <input className="txt-input" style={{ flex: 1, minWidth: 100 }} placeholder="Name" value={newRemotePersonName} onChange={(e) => setNewRemotePersonName(e.target.value)} />
                <input className="txt-input" style={{ flex: 1, minWidth: 140 }} type="password" placeholder="Password (8+ characters)" value={newRemotePersonPassword} onChange={(e) => setNewRemotePersonPassword(e.target.value)} />
                <button
                  onClick={handleAddRemotePerson} disabled={remotePersonBusy}
                  style={{ fontSize: 12, padding: '8px 14px', borderRadius: 8, border: `1px solid ${C.teal}`, background: C.tealTint, color: C.teal, cursor: remotePersonBusy ? 'default' : 'pointer', fontWeight: 700, whiteSpace: 'nowrap' }}
                >
                  {remotePersonBusy ? 'Adding...' : 'Add'}
                </button>
              </div>
              {remotePersonError && <div style={{ fontSize: 11, color: C.coral }}>{remotePersonError}</div>}
            </div>
          )}

          <div style={{ marginTop: 18, paddingTop: 14, borderTop: `1px solid ${C.border}` }}>
            <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 10, fontWeight: 600 }}>Setting up the Tailscale Funnel URL</div>
            {[
              {
                id: 'install', label: '1. Install Tailscale on the Home Assistant host',
                body: (
                  <>
                    Tailscale itself runs on the machine Home Assistant is on (not inside this add-on) - either as its
                    own Home Assistant add-on from the add-on store, or installed directly on the host OS if you're on
                    HA OS/Supervised. Sign in once with a Tailscale account (this is only to set Funnel up - the people
                    you add above never need a Tailscale account themselves to use the resulting URL).
                  </>
                ),
              },
              {
                id: 'funnel', label: "2. Point Funnel at this add-on's port, not Home Assistant's",
                body: (
                  <>
                    Run <code>tailscale funnel 8310</code> (that's this add-on's own external port - from its Settings
                    in the Supervisor, not Home Assistant's own port 8123). Funnel gives back a URL like{' '}
                    <code>https://your-device-name.your-tailnet.ts.net</code> - that's public: anyone with the link can
                    open it in a plain browser, no Tailscale account or app needed on their end, which is the point.
                    Funnel has no login of its own, which is exactly why the people/password/code setup above exists.
                  </>
                ),
              },
              {
                id: 'url', label: '3. Share the /remote page, not the bare URL',
                body: (
                  <>
                    Add <code>/remote</code> to the end of the Funnel URL Tailscale gave you and share that - e.g.{' '}
                    <code>https://your-device-name.your-tailnet.ts.net/remote</code>. The bare URL with nothing after
                    it reaches this add-on's normal interface, which (correctly) refuses it from outside the home
                    network - only the people added above, signing in at <code>/remote</code>, get through.
                  </>
                ),
              },
            ].map((step) => (
              <div key={step.id} style={{ marginBottom: 8, paddingBottom: 8, borderBottom: `1px solid ${C.border}` }}>
                <button
                  onClick={() => setOpenRemoteGuideStep((p) => (p === step.id ? null : step.id))}
                  style={{
                    width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                    background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left', padding: '4px 0',
                    color: C.textSecondary, font: 'inherit',
                  }}
                >
                  <span style={{ fontSize: 13, fontWeight: openRemoteGuideStep === step.id ? 700 : 500, color: openRemoteGuideStep === step.id ? C.textPrimary : C.textSecondary }}>
                    {step.label}
                  </span>
                  <ChevronDown
                    size={14} color={C.textFaint}
                    style={{ transform: openRemoteGuideStep === step.id ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s ease', flexShrink: 0 }}
                  />
                </button>
                {openRemoteGuideStep === step.id && (
                  <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.6, marginTop: 8 }}>{step.body}</div>
                )}
              </div>
            ))}
          </div>
        </AccordionSection>

        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="system-settings" title="System settings" icon={<Settings size={14} color={C.textSecondary} />} animationDelay="0.65s">
          {[
            { key: 'batteryKwh', label: 'Battery capacity', unit: 'kWh' },
            { key: 'floorPct', label: 'Discharge floor', unit: '%' },
            { key: 'inverterKw', label: 'Inverter rated power', unit: 'kW' },
            { key: 'dailyAvgKwh', label: 'Average daily usage', unit: 'kWh' },
            { key: 'mpptLimitWatts', label: 'Per-string MPPT limit', unit: 'W' },
          ].map((f) => (
            <div key={f.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderTop: f.key === 'batteryKwh' ? 'none' : `1px solid ${C.border}` }}>
              <span style={{ fontSize: 13, color: C.textSecondary }}>{f.label}</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input type="number" className="kwh-input" value={settings[f.key]} onChange={(e) => updateSetting(f.key, e.target.value)} />
                <span style={{ fontSize: 12, color: C.textFaint, width: 26 }}>{f.unit}</span>
              </div>
            </div>
          ))}
        </AccordionSection>

        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="roi" title="ROI calculator" icon={<TrendingUp size={16} color={C.textSecondary} />} animationDelay="0.67s">
          <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.5, marginBottom: 12 }}>
            Fed automatically from the "Generation by string" import below - no separate upload needed here.
            Re-importing that same export overwrites matching months, so pulling a fresh one keeps this current.
          </div>

          {mergedMonthlyGeneration.length > 0 && (
            <>
              <div style={{ height: 100, marginBottom: 14 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={mergedMonthlyGeneration} margin={{ top: 4, right: 8, left: -8, bottom: 0 }}>
                    <XAxis dataKey="month" tickFormatter={(m) => m.slice(5)} tick={{ fill: C.textFaint, fontSize: 10, fontFamily: 'Manrope, sans-serif' }} axisLine={false} tickLine={false} />
                    <YAxis hide />
                    <Bar dataKey="kwh" radius={[3, 3, 0, 0]}>
                      {mergedMonthlyGeneration.map((m, i) => (
                        <Cell key={i} fill={installMonthKey && m.month >= installMonthKey && m.month <= currentMonthKey ? C.amber : C.textFaint} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 140px' }}>
                  <span style={{ fontSize: 12, color: C.textSecondary, flex: 1 }}>System cost</span>
                  <span style={{ fontSize: 12, color: C.textFaint }}>{roiSettings.currency}</span>
                  <input type="number" className="kwh-input" style={{ width: 90 }} min="0" value={roiSettings.systemCost} onChange={(e) => updateRoiSetting('systemCost', e.target.value)} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 140px' }}>
                  <span style={{ fontSize: 12, color: C.textSecondary, flex: 1 }}>Tariff / kWh</span>
                  <span style={{ fontSize: 12, color: C.textFaint }}>{roiSettings.currency}</span>
                  <input type="number" className="kwh-input" style={{ width: 70 }} step="0.01" min="0" value={roiSettings.tariff} onChange={(e) => updateRoiSetting('tariff', e.target.value)} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 140px' }}>
                  <span style={{ fontSize: 12, color: C.textSecondary, flex: 1 }}>Feed-in rate / kWh</span>
                  <span style={{ fontSize: 12, color: C.textFaint }}>{roiSettings.currency}</span>
                  <input type="number" className="kwh-input" style={{ width: 70 }} step="0.01" min="0" value={roiSettings.feedInRate} onChange={(e) => updateRoiSetting('feedInRate', e.target.value)} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 160px' }}>
                  <span style={{ fontSize: 12, color: C.textSecondary, flex: 1 }}>Self-consumed</span>
                  <input type="number" className="kwh-input" style={{ width: 55 }} min="0" max="100" value={roiSettings.selfConsumptionPct} onChange={(e) => updateRoiSetting('selfConsumptionPct', e.target.value)} />
                  <span style={{ fontSize: 12, color: C.textFaint }}>%</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 180px' }}>
                  <span style={{ fontSize: 12, color: C.textSecondary, flex: 1 }}>Install month</span>
                  <input type="month" className="txt-input" value={roiSettings.installMonth || installMonthKey || ''} onChange={(e) => updateRoiSetting('installMonth', e.target.value)} />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10, marginBottom: 14 }}>
                <div style={{ background: C.amberTint, borderRadius: 12, padding: '10px 12px' }}>
                  <div style={{ fontSize: 10, color: C.textSecondary }}>Generated to date</div>
                  <div style={{ fontSize: 16, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace" }}>{round1(totalKwhToDate)} kWh</div>
                </div>
                <div style={{ background: C.tealTint, borderRadius: 12, padding: '10px 12px' }}>
                  <div style={{ fontSize: 10, color: C.textSecondary }}>Est. savings to date</div>
                  <div style={{ fontSize: 16, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace" }}>{roiSettings.currency}{round1(totalSavingsToDate).toLocaleString()}</div>
                </div>
                <div style={{ background: C.panelAlt, borderRadius: 12, padding: '10px 12px' }}>
                  <div style={{ fontSize: 10, color: C.textSecondary }}>Avg monthly saving</div>
                  <div style={{ fontSize: 16, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace" }}>{roiSettings.currency}{round1(avgMonthlySavings).toLocaleString()}</div>
                </div>
                <div style={{ background: paidBack ? C.tealTint : C.panelAlt, borderRadius: 12, padding: '10px 12px' }}>
                  <div style={{ fontSize: 10, color: C.textSecondary }}>Payback</div>
                  <div style={{ fontSize: 13, fontWeight: 800, color: paidBack ? C.teal : C.textPrimary, lineHeight: 1.3 }}>{projectedPaybackLabel}</div>
                </div>
              </div>

              {roiSettings.systemCost > 0 && (
                <div style={{ marginBottom: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: C.textSecondary, marginBottom: 4 }}>
                    <span>{roiPctToDate}% of system cost recovered</span>
                    <span>{monthsElapsed} month{monthsElapsed === 1 ? '' : 's'} of data</span>
                  </div>
                  <div style={{ height: 8, borderRadius: 4, background: C.panelAlt, overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: `${paybackProgressPct}%`, background: paidBack ? C.teal : C.amber, borderRadius: 4, transition: 'width 0.3s ease' }} />
                  </div>
                </div>
              )}

              {generationRegimes.length > 0 && (
                <div style={{ marginTop: 18, paddingTop: 16, borderTop: `1px solid ${C.border}` }}>
                  <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 10 }}>Real generation rate by capacity added (from your own data, not assumed)</div>
                  {generationRegimes.map((r, i) => (
                    <div key={i} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '6px 0', borderTop: i === 0 ? 'none' : `1px solid ${C.border}` }}>
                      <span style={{ color: C.textSecondary }}>
                        {new Date(r.fromMonth + '-01').toLocaleDateString('en-GB', { month: 'short', year: '2-digit' })} - {new Date(r.toMonth + '-01').toLocaleDateString('en-GB', { month: 'short', year: '2-digit' })} at {r.cumulativeKw}kW installed
                      </span>
                      <span style={{ fontFamily: "'JetBrains Mono', monospace", fontWeight: 700 }}>{r.kwhPerKwPerMonth} kWh/kW/mo</span>
                    </div>
                  ))}

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 13, color: C.textSecondary, flex: 1 }}>If I add</span>
                    <input type="number" className="kwh-input" style={{ width: 70 }} step="0.1" min="0" placeholder="kW" value={expansionKw} onChange={(e) => setExpansionKw(e.target.value)} />
                    <span style={{ fontSize: 13, color: C.textSecondary }}>more kW,</span>
                    <span style={{ fontSize: 13, color: C.textSecondary }}>with</span>
                    <input type="number" className="kwh-input" style={{ width: 55 }} step="1" value={efficiencyUpliftPct} onChange={(e) => setEfficiencyUpliftPct(e.target.value)} />
                    <span style={{ fontSize: 13, color: C.textSecondary }}>% higher-efficiency panels...</span>
                  </div>

                  {projectedExtraKwPerMonth !== null && (
                    <div style={{ background: C.tealTint, borderRadius: 12, padding: '12px 14px', marginTop: 10 }}>
                      <div style={{ fontSize: 13, fontWeight: 700, color: C.teal }}>
                        ~{projectedExtraKwPerMonth} kWh/month extra - about R{projectedExtraSavingsPerMonth.toLocaleString()}/month more in savings
                      </div>
                      <div style={{ fontSize: 11, color: C.textSecondary, marginTop: 4 }}>
                        Based on {latestRegime.kwhPerKwPerMonth} kWh/kW/month - the real rate observed at your current {latestRegime.cumulativeKw}kW
                        {Number(efficiencyUpliftPct) !== 0 ? `, adjusted by ${efficiencyUpliftPct}% to ${adjustedKwhPerKwPerMonth} kWh/kW/month` : ''} -
                        not a generic assumption. The efficiency % above is your own estimate for how much better (or worse) new panels would perform
                        versus what you're currently running - e.g. a panel rated 22% efficient versus your current ~20% would be roughly a "+10%" uplift,
                        not "+22%". Leave it at 0 to project "more of exactly what you already have."
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div style={{ fontSize: 11, color: C.textFaint, marginTop: 10, lineHeight: 1.5 }}>
                Estimate only, not financial advice. Self-consumption % is an assumption you set - the export only shows
                total generation, not the split between what you used and what was exported - so treat savings and
                payback as directional rather than exact. Months before your install date and any not-yet-happened
                months (greyed out above) are excluded from the averages.
              </div>
            </>
          )}
        </AccordionSection>

        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="grid-reliance" title="Grid reliance & reserve" icon={<Zap size={16} color={C.textSecondary} />} animationDelay="0.69s">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10, marginBottom: 16 }}>
            <div style={{ background: C.panelAlt, borderRadius: 10, padding: 14 }}>
              <div style={{ fontSize: 20, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace" }}>
                {totalCapturedDays > 0 ? `${gridUsageDays.length}/${totalCapturedDays}` : '-'}
              </div>
              <div style={{ fontSize: 11, color: C.textFaint, marginTop: 2 }}>captured days needed grid</div>
            </div>
            <div style={{ background: C.panelAlt, borderRadius: 10, padding: 14 }}>
              <div style={{ fontSize: 20, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace" }}>{totalGridKwh} kWh</div>
              <div style={{ fontSize: 11, color: C.textFaint, marginTop: 2 }}>total pulled from grid</div>
            </div>
            <div style={{ background: C.panelAlt, borderRadius: 10, padding: 14 }}>
              <div style={{ fontSize: 20, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace" }}>{last30GridKwh} kWh</div>
              <div style={{ fontSize: 11, color: C.textFaint, marginTop: 2 }}>grid import (last 30d)</div>
            </div>
            <div style={{ background: daysOfReserveAlone !== null && daysOfReserveAlone < 2 ? C.coralTint : C.tealTint, borderRadius: 10, padding: 14 }}>
              <div style={{ fontSize: 20, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace", color: daysOfReserveAlone !== null && daysOfReserveAlone < 2 ? C.coral : C.teal }}>
                {daysOfReserveAlone !== null ? `${daysOfReserveAlone}d` : '-'}
              </div>
              <div style={{ fontSize: 11, color: C.textFaint, marginTop: 2 }}>battery-only reserve</div>
            </div>
          </div>

          <div style={{ fontSize: 11, color: C.textFaint, lineHeight: 1.5, marginBottom: 14 }}>
            Reserve is pure capacity math: usable battery ({usableBatteryKwh} kWh, after your {settings.floorPct}% floor) divided by
            {realAvgDailyUsage ? ' your real recent average usage' : ' the manual daily-usage setting (no real captured days yet)'}
            ({effectiveDailyUsage} kWh/day) - in other words, how many consecutive days of essentially zero solar (heavy rain) the
            battery alone could cover before needing the grid.
            {daysOfReserveAlone !== null && daysOfReserveAlone < 2 && ' Currently under 2 days - worth knowing if grid reliability in a prolonged rain spell matters to you.'}
          </div>

          {gridUsageDays.length > 0 && (
            <div style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 11, color: C.textFaint, marginBottom: 6 }}>Days that needed grid:</div>
              <div style={{ maxHeight: 140, overflowY: 'auto' }}>
                {gridUsageDays.slice(0, 20).map((d) => (
                  <div key={d.date} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: C.textSecondary, padding: '3px 0' }}>
                    <span>{d.date}</span>
                    <span style={{ fontFamily: "'JetBrains Mono', monospace" }}>{d.gridKwh} kWh</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div style={{ paddingTop: 14, borderTop: `1px solid ${C.border}` }}>
            <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 8 }}>Backfill a historical month (no XLS needed)</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
              <input type="month" className="txt-input" style={{ flex: '1 1 130px' }} value={backfillMonth} onChange={(e) => setBackfillMonth(e.target.value)} />
              <input type="number" className="kwh-input" placeholder="PV1 kWh" style={{ width: 90 }} value={backfillPv1} onChange={(e) => setBackfillPv1(e.target.value)} />
              <input type="number" className="kwh-input" placeholder="PV2 kWh" style={{ width: 90 }} value={backfillPv2} onChange={(e) => setBackfillPv2(e.target.value)} />
              <input type="number" className="kwh-input" placeholder="Grid kWh (opt.)" style={{ width: 110 }} value={backfillGridKwh} onChange={(e) => setBackfillGridKwh(e.target.value)} />
            </div>
            <button onClick={commitBackfillMonth} style={{ width: '100%', padding: '8px', borderRadius: 8, border: 'none', background: C.teal, color: C.bg, fontWeight: 700, cursor: 'pointer', fontFamily: "'Manrope', sans-serif" }}>
              Add this month
            </button>
          </div>
        </AccordionSection>

        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="battery-health" title="Battery health & degradation" icon={<Activity size={14} color={C.textSecondary} />} animationDelay="0.71s">
          {batteryAssetEntries.length > 0 ? (
            <div style={{ fontSize: 12, color: C.textFaint, marginTop: 12, marginBottom: 14 }}>
              Using {new Date(earliestBatteryDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} as the oldest battery's install date, from your asset register below.
            </div>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12, marginBottom: 14 }}>
              <span style={{ fontSize: 13, color: C.textSecondary, flex: 1 }}>Battery install date (no asset register entries yet)</span>
              <input type="date" className="txt-input" value={batteryInstallDate} onChange={(e) => setBatteryInstallDate(e.target.value)} />
            </div>
          )}

          {!batteryHealth && (
            <div style={{ fontSize: 13, color: C.textFaint, lineHeight: 1.5 }}>
              No battery cycle data yet - import a daily export above (the same one used for the usage profile) and this
              builds automatically from its charge/discharge columns. The more days you import, the more reliable this estimate gets.
            </div>
          )}

          {batteryHealth && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10, marginBottom: 14 }}>
                <div style={{ background: batteryHealth.healthPct > 60 ? C.tealTint : batteryHealth.healthPct > 30 ? C.amberTint : C.coralTint, borderRadius: 12, padding: '10px 12px' }}>
                  <div style={{ fontSize: 10, color: C.textSecondary }}>Estimated health</div>
                  <div style={{ fontSize: 18, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace", color: batteryHealth.healthPct > 60 ? C.teal : batteryHealth.healthPct > 30 ? C.amber : C.coral }}>{batteryHealth.healthPct}%</div>
                </div>
                <div style={{ background: C.panelAlt, borderRadius: 12, padding: '10px 12px' }}>
                  <div style={{ fontSize: 10, color: C.textSecondary }}>Avg daily depth</div>
                  <div style={{ fontSize: 18, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace" }}>{batteryHealth.avgDod}%</div>
                </div>
                <div style={{ background: C.panelAlt, borderRadius: 12, padding: '10px 12px' }}>
                  <div style={{ fontSize: 10, color: C.textSecondary }}>Equivalent cycles used</div>
                  <div style={{ fontSize: 18, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace" }}>{batteryHealth.equivalentCyclesUsed}</div>
                </div>
                <div style={{ background: C.panelAlt, borderRadius: 12, padding: '10px 12px' }}>
                  <div style={{ fontSize: 10, color: C.textSecondary }}>Days of data</div>
                  <div style={{ fontSize: 18, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace" }}>{batteryHealth.daysLogged}</div>
                </div>
              </div>

              <div style={{ marginBottom: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: C.textSecondary, marginBottom: 4 }}>
                  <span>Health remaining</span>
                  <span>{batteryHealth.equivalentCyclesUsed} / {batteryHealth.lifetimeCyclesAtAvgDod} cycles (at your {batteryHealth.avgDod}% avg depth)</span>
                </div>
                <div style={{ height: 8, borderRadius: 4, background: C.panelAlt, overflow: 'hidden' }}>
                  <div style={{ height: '100%', width: `${batteryHealth.healthPct}%`, background: batteryHealth.healthPct > 60 ? C.teal : batteryHealth.healthPct > 30 ? C.amber : C.coral, borderRadius: 4, transition: 'width 0.3s ease' }} />
                </div>
              </div>

              <div style={{ background: batteryHealth.yearsRemaining < 2 ? C.coralTint : C.panelAlt, borderRadius: 12, padding: '12px 14px', marginBottom: 10 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: batteryHealth.yearsRemaining < 2 ? C.coral : C.textPrimary }}>
                  ~{batteryHealth.yearsRemaining} years remaining - around {batteryHealth.estimatedReplacementDate.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })}
                </div>
                <div style={{ fontSize: 12, color: C.textSecondary, marginTop: 4 }}>
                  Limited by {batteryHealth.bindingFactor} - {batteryHealth.bindingFactor === 'calendar age'
                    ? `manufacturer design life is ${BATTERY_DESIGN_LIFE_YEARS} years regardless of how gently you cycle it`
                    : `at your current usage rate, cycle wear will catch up before calendar age does`}.
                </div>
                {batteryHealth.yearsRemaining < 2 && (
                  <div style={{ fontSize: 12, color: C.coral, marginTop: 6, fontWeight: 600 }}>
                    Worth starting to budget for replacement batteries now.
                  </div>
                )}
              </div>

              <div style={{ fontSize: 11, color: C.textFaint, lineHeight: 1.5 }}>
                Model: cycle life is fitted from your Hubble AM-2's own datasheet (3000 cycles at 80% depth, 6000 at 50% depth), applied
                to your actual average discharge depth from imported data. Compared against the {BATTERY_DESIGN_LIFE_YEARS}-year
                manufacturer design life, whichever runs out first is shown above. This is a projection from real usage data, not a
                measured State-of-Health reading from the battery's own BMS - treat it as a planning estimate, and revisit it as you
                import more data over time.
              </div>
            </>
          )}
        </AccordionSection>

        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="asset-register" title="System asset register - cost & replacement tracking" icon={<TrendingUp size={14} color={C.textSecondary} />} animationDelay="0.73s">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10, margin: '14px 0' }}>
            <div style={{ background: C.amberTint, borderRadius: 12, padding: '10px 12px' }}>
              <div style={{ fontSize: 10, color: C.textSecondary }}>Total system value</div>
              <div style={{ fontSize: 18, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace" }}>R{totalSystemValue.toLocaleString()}</div>
            </div>
            <div style={{ background: C.panelAlt, borderRadius: 12, padding: '10px 12px' }}>
              <div style={{ fontSize: 10, color: C.textSecondary }}>Line items</div>
              <div style={{ fontSize: 18, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace" }}>{assetLog.length}</div>
            </div>
          </div>

          {cumulativeInvestment.length > 1 && (
            <div style={{ height: 100, marginBottom: 16 }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={cumulativeInvestment.map((c) => ({ name: new Date(c.date).toLocaleDateString('en-GB', { month: 'short', year: '2-digit' }), value: round1(c.total) }))} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                  <XAxis dataKey="name" tick={{ fill: C.textFaint, fontSize: 10, fontFamily: 'Manrope, sans-serif' }} axisLine={false} tickLine={false} />
                  <YAxis hide />
                  <Bar dataKey="value" radius={[6, 6, 0, 0]} fill={C.amber} barSize={22}>
                    <LabelList dataKey="value" position="top" formatter={(v) => `R${Math.round(v / 1000)}k`} style={{ fill: C.textSecondary, fontSize: 10, fontFamily: 'JetBrains Mono, monospace' }} />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}

          {[...assetLog].sort((a, b) => (a.date < b.date ? -1 : 1)).map((a) => (
            <div key={a.id} style={{ padding: '12px 0', borderTop: `1px solid ${C.border}` }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: C.textPrimary }}>{a.description}</div>
                  <div style={{ fontSize: 11, color: C.textFaint, marginTop: 2 }}>
                    {new Date(a.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} - {ASSET_CATEGORY_LABELS[a.category] || a.category}
                    {a.quantity > 1 ? ` - qty ${a.quantity} (R${round1(a.totalCost / a.quantity).toLocaleString()} each)` : ''}
                  </div>
                </div>
                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 700, fontFamily: "'JetBrains Mono', monospace" }}>R{Number(a.totalCost).toLocaleString()}</div>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                <a href={searchUrlFor(a.description)} target="_blank" rel="noopener noreferrer" style={{ fontSize: 11, padding: '5px 10px', borderRadius: 6, border: `1px solid ${C.border}`, background: C.panelAlt, color: C.textSecondary, textDecoration: 'none' }}>
                  Find replacement price
                </a>
                <button className="icon-btn" onClick={() => removeAssetEntry(a.id)} style={{ fontSize: 11, padding: '5px 10px', borderRadius: 6, border: `1px solid ${C.border}`, color: C.textFaint }}>
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}

          <div style={{ marginTop: 16, paddingTop: 16, borderTop: `1px solid ${C.border}` }}>
            <div style={{ fontSize: 12, color: C.textSecondary, marginBottom: 8 }}>Add an item</div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              <input type="date" className="txt-input" style={{ flex: '1 1 130px' }} value={newAsset.date} onChange={(e) => setNewAsset((p) => ({ ...p, date: e.target.value }))} />
              <select className="txt-input" style={{ flex: '1 1 120px' }} value={newAsset.category} onChange={(e) => setNewAsset((p) => ({ ...p, category: e.target.value }))}>
                {Object.entries(ASSET_CATEGORY_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </select>
            </div>
            <input className="txt-input" style={{ width: '100%', marginBottom: 8 }} placeholder="Description (e.g. Hubble AM-2 116Ah battery)" value={newAsset.description} onChange={(e) => setNewAsset((p) => ({ ...p, description: e.target.value }))} />
            <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
              <input type="number" className="kwh-input" style={{ width: 70 }} placeholder="qty" min="1" value={newAsset.quantity} onChange={(e) => setNewAsset((p) => ({ ...p, quantity: e.target.value }))} />
              <input type="number" className="kwh-input" style={{ width: 110 }} placeholder="Total cost R" min="0" value={newAsset.totalCost} onChange={(e) => setNewAsset((p) => ({ ...p, totalCost: e.target.value }))} />
              {newAsset.category === 'battery' && (
                <input type="number" className="kwh-input" style={{ width: 90 }} placeholder="kWh each" step="0.1" min="0" value={newAsset.capacityKwhEach} onChange={(e) => setNewAsset((p) => ({ ...p, capacityKwhEach: e.target.value }))} />
              )}
              {newAsset.category === 'panel' && (
                <input type="number" className="kwh-input" style={{ width: 90 }} placeholder="Watts each" step="1" min="0" value={newAsset.wattEach} onChange={(e) => setNewAsset((p) => ({ ...p, wattEach: e.target.value }))} />
              )}
              <button className="icon-btn" onClick={addAssetEntry} style={{ background: C.tealDark, borderRadius: 6, padding: '5px 14px' }}>
                <Plus size={16} color={C.teal} />
              </button>
            </div>
          </div>

          <button
            onClick={exportAssetLogCsv}
            style={{ width: '100%', marginTop: 4, padding: '10px 14px', borderRadius: 10, border: `1px solid ${C.teal}`, background: C.tealTint, color: C.teal, fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: "'Manrope', sans-serif", display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
          >
            <Upload size={15} /> Download insurance-ready CSV
          </button>

          <label
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, width: '100%', marginTop: 8, boxSizing: 'border-box',
              border: `1.5px dashed ${C.borderStrong}`, borderRadius: 10, padding: '10px 14px',
              cursor: assetCsvImporting ? 'default' : 'pointer', color: C.textSecondary, fontSize: 13, fontFamily: "'Manrope', sans-serif",
              background: C.panelAlt,
            }}
          >
            <Upload size={15} color={C.teal} />
            {assetCsvImporting ? 'Reading file...' : 'Import insurance-ready CSV'}
            <input type="file" accept=".csv" onChange={handleAssetCsvFile} disabled={assetCsvImporting} style={{ display: 'none' }} />
          </label>

          {assetCsvResult && assetCsvResult.error && (
            <div style={{ marginTop: 8, fontSize: 12, color: C.coral, background: C.coralDark, borderRadius: 8, padding: '8px 12px' }}>{assetCsvResult.error}</div>
          )}
          {assetCsvResult && !assetCsvResult.error && (
            <div style={{ marginTop: 8, fontSize: 12, color: C.teal, background: C.tealDark, borderRadius: 8, padding: '8px 12px', lineHeight: 1.5 }}>
              {assetCsvResult.addedCount} new item{assetCsvResult.addedCount === 1 ? '' : 's'} added
              {assetCsvResult.dupCount > 0 ? `, ${assetCsvResult.dupCount} already here (skipped)` : ''}
              {assetCsvResult.skipped > 0 ? `, ${assetCsvResult.skipped} row${assetCsvResult.skipped === 1 ? '' : 's'} couldn't be read (missing date/description/cost)` : ''}.
            </div>
          )}

          <div style={{ fontSize: 11, color: C.textFaint, marginTop: 10, lineHeight: 1.5 }}>
            "Find replacement price" opens a Google search built from the item's description - useful for a quick current-price check, not a guaranteed match.
            The CSV download lists every item with date, cost, and per-unit price for insurance documentation or a lightning/theft claim - keep it somewhere safe alongside your policy.
            The import above reads that same CSV shape back in (matched by date + description + cost, so importing the same file twice never duplicates anything) - useful for restoring a register from a saved CSV, or bringing one in from elsewhere. It can't recover the per-watt/per-kWh capacity figures the CSV itself doesn't carry unless the description states them plainly (e.g. "620W" or "5.5kWh") - add those by hand afterwards if a row needs one and the text didn't have it.
          </div>
        </AccordionSection>

        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="warranty" title="Warranty" icon={<Wallet size={16} color={C.textSecondary} />} animationDelay="0.735s">
          <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.5, marginBottom: 16, marginTop: 12 }}>
            Receipts and serial numbers for your inverter, battery, panels and dongle, kept here so a warranty claim
            doesn't depend on finding a paper receipt or an old email years later. Stored server-side under this add-on's
            own data folder - survives add-on restarts and updates the same way the rest of this app's historical data does.
          </div>

          {warrantyItems.length === 0 && (
            <div style={{ fontSize: 12, color: C.textFaint, padding: '12px 0', marginBottom: 8 }}>
              No warranty records yet - add your first one below.
            </div>
          )}

          {warrantyItems.length > 0 && (
            <div style={{ marginBottom: 20 }}>
              {warrantyItems.map((item) => (
                <div key={item.id} style={{ background: C.panelAlt, borderRadius: 14, padding: 14, marginBottom: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 10, fontWeight: 700, color: C.teal, background: C.tealTint, borderRadius: 6, padding: '2px 7px', textTransform: 'uppercase', letterSpacing: 0.3 }}>
                          {WARRANTY_CATEGORIES.find((c) => c.id === item.category)?.label || item.category}
                        </span>
                        <span style={{ fontSize: 14, fontWeight: 700, color: C.textPrimary }}>{item.label}</span>
                      </div>
                      <div style={{ fontSize: 11, color: C.textSecondary, marginTop: 6, lineHeight: 1.6 }}>
                        {item.serialNumber && <div>Serial: <span style={{ fontFamily: "'JetBrains Mono', monospace" }}>{item.serialNumber}</span></div>}
                        {item.purchaseDate && <div>Purchased: {item.purchaseDate}</div>}
                        {item.seller && <div>Seller: {item.seller}</div>}
                        {item.notes && <div style={{ color: C.textFaint, marginTop: 2 }}>{item.notes}</div>}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                      <button
                        onClick={() => startEditWarrantyItem(item)}
                        style={{ fontSize: 11, padding: '5px 9px', borderRadius: 7, border: `1px solid ${C.border}`, background: 'none', color: C.textSecondary, cursor: 'pointer', fontWeight: 700 }}
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => deleteWarrantyItem(item.id)}
                        style={{ fontSize: 11, padding: '5px 9px', borderRadius: 7, border: `1px solid ${C.coral}`, background: 'none', color: C.coral, cursor: 'pointer' }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>

                  <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 10 }}>
                    {item.file ? (
                      <>
                        <a
                          href={`api/warranty/files/${item.file.storedName}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ fontSize: 11, color: C.teal, fontWeight: 700, textDecoration: 'none', display: 'flex', alignItems: 'center', gap: 4 }}
                        >
                          <Upload size={12} />
                          {item.file.originalFileName || 'View receipt'}
                        </a>
                        <button
                          onClick={() => removeWarrantyFile(item)}
                          disabled={warrantySaving}
                          style={{ fontSize: 10, padding: 0, border: 'none', background: 'none', color: C.textFaint, cursor: 'pointer', textDecoration: 'underline' }}
                        >
                          remove file
                        </button>
                      </>
                    ) : (
                      <span style={{ fontSize: 11, color: C.textFaint }}>No receipt attached</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div style={{ borderTop: `1px solid ${C.border}`, paddingTop: 16 }}>
            <div style={{ fontSize: 12, color: C.textSecondary, fontWeight: 700, marginBottom: 10 }}>
              {warrantyEditingId ? 'Edit record' : 'Add a record'}
            </div>

            <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
              {WARRANTY_CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setWarrantyForm((p) => ({ ...p, category: c.id }))}
                  style={{
                    fontSize: 12, padding: '6px 12px', borderRadius: 8, cursor: 'pointer', fontWeight: 700,
                    border: `1px solid ${warrantyForm.category === c.id ? C.teal : C.border}`,
                    background: warrantyForm.category === c.id ? C.tealTint : 'none',
                    color: warrantyForm.category === c.id ? C.teal : C.textSecondary,
                  }}
                >
                  {c.label}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              <input
                className="txt-input" style={{ flex: 2, minWidth: 160 }} placeholder="Name (e.g. Deye SUN-12K inverter)"
                value={warrantyForm.label} onChange={(e) => setWarrantyForm((p) => ({ ...p, label: e.target.value }))}
              />
              <input
                className="txt-input" style={{ flex: 1, minWidth: 140 }} placeholder="Serial number"
                value={warrantyForm.serialNumber} onChange={(e) => setWarrantyForm((p) => ({ ...p, serialNumber: e.target.value }))}
              />
            </div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              <input
                className="txt-input" type="date" style={{ flex: 1, minWidth: 140 }}
                value={warrantyForm.purchaseDate} onChange={(e) => setWarrantyForm((p) => ({ ...p, purchaseDate: e.target.value }))}
              />
              <input
                className="txt-input" style={{ flex: 1, minWidth: 140 }} placeholder="Seller / reseller"
                value={warrantyForm.seller} onChange={(e) => setWarrantyForm((p) => ({ ...p, seller: e.target.value }))}
              />
            </div>
            <textarea
              className="txt-input" style={{ width: '100%', minHeight: 50, marginBottom: 10, fontFamily: "'Manrope', sans-serif", resize: 'vertical' }}
              placeholder="Notes (e.g. warranty registration reference, COC number...)"
              value={warrantyForm.notes} onChange={(e) => setWarrantyForm((p) => ({ ...p, notes: e.target.value }))}
            />

            <FileCaptureOcr
              C={C}
              file={warrantyPendingFile}
              onFileChange={setWarrantyPendingFile}
              accept="image/jpeg,image/png,image/heic,image/webp,application/pdf"
              onDateSuggestion={(d) => setWarrantyForm((p) => ({ ...p, purchaseDate: d }))}
            />

            {warrantyError && (
              <div style={{ fontSize: 11, color: C.coral, marginBottom: 10 }}>{warrantyError}</div>
            )}

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={submitWarrantyForm}
                disabled={warrantySaving}
                style={{ fontSize: 13, padding: '8px 16px', borderRadius: 8, border: 'none', cursor: warrantySaving ? 'default' : 'pointer', fontWeight: 700, background: C.teal, color: C.bg, opacity: warrantySaving ? 0.6 : 1 }}
              >
                {warrantySaving ? 'Saving...' : warrantyEditingId ? 'Save changes' : 'Add record'}
              </button>
              {warrantyEditingId && (
                <button
                  onClick={resetWarrantyForm}
                  style={{ fontSize: 13, padding: '8px 16px', borderRadius: 8, border: `1px solid ${C.border}`, background: 'none', color: C.textSecondary, cursor: 'pointer', fontWeight: 700 }}
                >
                  Cancel
                </button>
              )}
            </div>
          </div>
        </AccordionSection>

        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="bills" title="Bills" icon={<Receipt size={16} color={C.textSecondary} />} animationDelay="0.74s">
          <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.5, marginBottom: 16, marginTop: 12 }}>
            A running photo record of electricity, municipal and other home bills, kept together so they're easy to hand
            to SARS or an accountant at tax time. This add-on just stores what you photograph or attach here - it has no
            knowledge of tax rules or what counts as deductible, so treat the category labels as filing labels, not tax advice.
          </div>

          {billsItems.length === 0 && (
            <div style={{ fontSize: 12, color: C.textFaint, padding: '12px 0', marginBottom: 8 }}>
              No bills captured yet - add your first one below.
            </div>
          )}

          {billsItems.length > 0 && (
            <div style={{ marginBottom: 20 }}>
              {billsItems.map((item) => (
                <div key={item.id} style={{ background: C.panelAlt, borderRadius: 14, padding: 14, marginBottom: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 10, fontWeight: 700, color: C.teal, background: C.tealTint, borderRadius: 6, padding: '2px 7px', textTransform: 'uppercase', letterSpacing: 0.3 }}>
                          {BILLS_CATEGORIES.find((c) => c.id === item.category)?.label || item.category}
                        </span>
                        <span style={{ fontSize: 14, fontWeight: 700, color: C.textPrimary }}>{item.vendor}</span>
                      </div>
                      <div style={{ fontSize: 11, color: C.textSecondary, marginTop: 6, lineHeight: 1.6 }}>
                        {item.amount && <div>Amount: {roiSettings.currency}{Number(item.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>}
                        {item.billDate && <div>Date: {item.billDate}</div>}
                        {item.notes && <div style={{ color: C.textFaint, marginTop: 2 }}>{item.notes}</div>}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                      <button
                        onClick={() => startEditBillsItem(item)}
                        style={{ fontSize: 11, padding: '5px 9px', borderRadius: 7, border: `1px solid ${C.border}`, background: 'none', color: C.textSecondary, cursor: 'pointer', fontWeight: 700 }}
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => deleteBillsItem(item.id)}
                        style={{ fontSize: 11, padding: '5px 9px', borderRadius: 7, border: `1px solid ${C.coral}`, background: 'none', color: C.coral, cursor: 'pointer' }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>

                  <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 10 }}>
                    {item.file ? (
                      <>
                        <a
                          href={`api/bills/files/${item.file.storedName}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ fontSize: 11, color: C.teal, fontWeight: 700, textDecoration: 'none', display: 'flex', alignItems: 'center', gap: 4 }}
                        >
                          <Upload size={12} />
                          {item.file.originalFileName || 'View bill'}
                        </a>
                        <button
                          onClick={() => removeBillsFile(item)}
                          disabled={billsSaving}
                          style={{ fontSize: 10, padding: 0, border: 'none', background: 'none', color: C.textFaint, cursor: 'pointer', textDecoration: 'underline' }}
                        >
                          remove file
                        </button>
                      </>
                    ) : (
                      <span style={{ fontSize: 11, color: C.textFaint }}>No photo/file attached</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div style={{ borderTop: `1px solid ${C.border}`, paddingTop: 16 }}>
            <div style={{ fontSize: 12, color: C.textSecondary, fontWeight: 700, marginBottom: 10 }}>
              {billsEditingId ? 'Edit bill' : 'Add a bill'}
            </div>

            <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
              {BILLS_CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setBillsForm((p) => ({ ...p, category: c.id }))}
                  style={{
                    fontSize: 12, padding: '6px 12px', borderRadius: 8, cursor: 'pointer', fontWeight: 700,
                    border: `1px solid ${billsForm.category === c.id ? C.teal : C.border}`,
                    background: billsForm.category === c.id ? C.tealTint : 'none',
                    color: billsForm.category === c.id ? C.teal : C.textSecondary,
                  }}
                >
                  {c.label}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              <input
                className="txt-input" style={{ flex: 2, minWidth: 160 }} placeholder="Vendor / description (e.g. City Power - November 2026)"
                value={billsForm.vendor} onChange={(e) => setBillsForm((p) => ({ ...p, vendor: e.target.value }))}
              />
              <input
                className="txt-input" style={{ flex: 1, minWidth: 120 }} placeholder={`Amount (${roiSettings.currency})`}
                value={billsForm.amount} onChange={(e) => setBillsForm((p) => ({ ...p, amount: e.target.value }))}
              />
            </div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              <input
                className="txt-input" type="date" style={{ flex: 1, minWidth: 140 }}
                value={billsForm.billDate} onChange={(e) => setBillsForm((p) => ({ ...p, billDate: e.target.value }))}
              />
            </div>
            <textarea
              className="txt-input" style={{ width: '100%', minHeight: 50, marginBottom: 10, fontFamily: "'Manrope', sans-serif", resize: 'vertical' }}
              placeholder="Notes"
              value={billsForm.notes} onChange={(e) => setBillsForm((p) => ({ ...p, notes: e.target.value }))}
            />

            <FileCaptureOcr
              C={C}
              file={billsPendingFile}
              onFileChange={setBillsPendingFile}
              accept="image/jpeg,image/png,image/heic,image/webp,application/pdf"
              onDateSuggestion={(d) => setBillsForm((p) => ({ ...p, billDate: d }))}
              onAmountSuggestion={(a) => setBillsForm((p) => ({ ...p, amount: a }))}
            />

            {billsError && (
              <div style={{ fontSize: 11, color: C.coral, marginBottom: 10 }}>{billsError}</div>
            )}

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={submitBillsForm}
                disabled={billsSaving}
                style={{ fontSize: 13, padding: '8px 16px', borderRadius: 8, border: 'none', cursor: billsSaving ? 'default' : 'pointer', fontWeight: 700, background: C.teal, color: C.bg, opacity: billsSaving ? 0.6 : 1 }}
              >
                {billsSaving ? 'Saving...' : billsEditingId ? 'Save changes' : 'Add bill'}
              </button>
              {billsEditingId && (
                <button
                  onClick={resetBillsForm}
                  style={{ fontSize: 13, padding: '8px 16px', borderRadius: 8, border: `1px solid ${C.border}`, background: 'none', color: C.textSecondary, cursor: 'pointer', fontWeight: 700 }}
                >
                  Cancel
                </button>
              )}
            </div>
          </div>
        </AccordionSection>

        <AccordionSection openSettingsSection={openSettingsSection} setOpenSettingsSection={setOpenSettingsSection} C={C} id="cook-planner" title="Nexgrill Oakford 790 - Cook planner" icon={<Flame size={16} color={C.textSecondary} />} animationDelay="0.75s">
          <div style={{ display: 'flex', gap: 10, marginBottom: 14, flexWrap: 'wrap', marginTop: 12 }}>
            <select
              value={cookMeal}
              onChange={(e) => setCookMeal(e.target.value)}
              className="txt-input"
              style={{ flex: 1, minWidth: 160 }}
            >
              {Object.entries(COOK_PROFILES).map(([key, p]) => (
                <option key={key} value={key}>{p.label}</option>
              ))}
            </select>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 13, color: C.textSecondary }}>Start</span>
              <input type="time" className="txt-input" value={cookStartTime} onChange={(e) => setCookStartTime(e.target.value)} />
            </div>
          </div>

          {cookProfile && (
            <>
              <div style={{ display: 'flex', gap: 16, marginBottom: 14, flexWrap: 'wrap' }}>
                <div style={{ background: C.amberTint, borderRadius: 12, padding: '10px 14px', flex: 1, minWidth: 140 }}>
                  <div style={{ fontSize: 11, color: C.textSecondary }}>Mode</div>
                  <div style={{ fontSize: 14, fontWeight: 700, color: C.textPrimary }}>{cookProfile.mode}</div>
                </div>
                <div style={{ background: C.tealTint, borderRadius: 12, padding: '10px 14px', flex: 1, minWidth: 140 }}>
                  <div style={{ fontSize: 11, color: C.textSecondary }}>Target internal</div>
                  <div style={{ fontSize: 14, fontWeight: 700, color: C.textPrimary, fontFamily: "'JetBrains Mono', monospace" }}>{cookProfile.targetInternalC}C / {cookProfile.targetInternalF}F</div>
                </div>
              </div>

              {cookProfile.rub && (
                <div style={{ background: C.amberTint, borderRadius: 12, padding: '12px 14px', marginBottom: 14 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: C.textPrimary, marginBottom: 6 }}>Seasoning - {cookProfile.rub.name}</div>
                  <ul style={{ margin: '0 0 8px', paddingLeft: 18, fontSize: 12, color: C.textSecondary, lineHeight: 1.6 }}>
                    {cookProfile.rub.ingredients.map((ing, ri) => (
                      <li key={ri}>{ing}</li>
                    ))}
                  </ul>
                  <div style={{ fontSize: 12, color: C.textFaint, lineHeight: 1.5 }}>{cookProfile.rub.method}</div>
                </div>
              )}

              {cookSchedule.map((stage, i) => (
                <div key={i} style={{ display: 'flex', gap: 12, padding: '12px 0', borderTop: i === 0 ? 'none' : `1px solid ${C.border}` }}>
                  <div style={{ minWidth: 52, textAlign: 'right' }}>
                    <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 13, fontWeight: 700, color: C.textPrimary }}>{fmtClock(stage.startTime)}</div>
                  </div>
                  <div style={{ width: 2, background: C.border, borderRadius: 1, flexShrink: 0 }} />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 14, fontWeight: 700, color: C.textPrimary }}>{stage.label}</div>
                    <div style={{ fontSize: 12, color: C.textSecondary, marginTop: 2 }}>
                      {stage.tempC !== null ? `${stage.tempC}C / ${stage.tempF}F` : 'Off heat'} - {stage.durationMin} min
                    </div>
                    <div style={{ fontSize: 12, color: C.textFaint, marginTop: 4 }}>{stage.note}</div>
                  </div>
                </div>
              ))}

              <div style={{ paddingTop: 12, borderTop: `1px solid ${C.border}`, fontSize: 13, fontWeight: 700, color: C.teal }}>
                Done by {cookEndTime ? fmtClock(cookEndTime) : '-'}
              </div>

              <div style={{ fontSize: 11, color: C.textFaint, marginTop: 12, lineHeight: 1.5 }}>{cookProfile.safetyText}</div>
              <div style={{ fontSize: 11, color: C.textFaint, marginTop: 6 }}>
                Durations are estimates for typical sizes - always confirm doneness with a meat thermometer rather than the clock alone.
              </div>
            </>
          )}
        </AccordionSection>
        </>)}

        <div style={{ fontSize: 12, color: C.textFaint, textAlign: 'center', lineHeight: 1.6 }}>
          {activeTab === 'overview'
            ? "Live numbers from your inverter - there's nothing to edit here, switch tabs above to adjust loads, specs, or arrays."
            : 'Everything above is editable and saves automatically - add loads, adjust specs, or change arrays as your system evolves.'}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7, padding: '4px 0 2px', opacity: 0.6 }}>
          <svg width="15" height="15" viewBox="0 0 100 100" aria-hidden="true">
            <rect x="34" y="21" width="46" height="30" rx="15" fill="none" stroke={C.textFaint} strokeWidth="11" />
            <rect x="26" y="21" width="17" height="60" rx="8.5" fill={C.textFaint} />
            <circle cx="67" cy="36" r="9" fill="#C98A3D" />
          </svg>
          <span style={{ fontSize: 11, color: C.textFaint, letterSpacing: 0.2 }}>Palsoft Solar - {INVERTER_BRAND_META[inverterBrand].label} edition</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 14, padding: '2px 0 6px' }}>
          {[
            { key: 'linkedin', href: PALSOFT_LINKS.linkedin, Icon: Linkedin, label: 'LinkedIn' },
            { key: 'github', href: PALSOFT_LINKS.github, Icon: Github, label: 'GitHub' },
            { key: 'email', href: PALSOFT_LINKS.email, Icon: Mail, label: 'Email' },
          ].filter((l) => l.href).map(({ key, href, Icon, label }) => (
            <a
              key={key}
              href={href}
              target={key === 'email' ? undefined : '_blank'}
              rel={key === 'email' ? undefined : 'noreferrer'}
              aria-label={label}
              title={label}
              style={{ display: 'inline-flex', color: C.textFaint, opacity: 0.75 }}
            >
              <Icon size={15} />
            </a>
          ))}
        </div>
      </div>
    </div>
  );
}
