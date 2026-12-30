const express = require('express');
const path = require('path');
const fs = require('fs');

const crypto = require('crypto');
let AdmZip;
try { AdmZip = require('adm-zip'); } catch (e) { AdmZip = null; } // only needed for backup export/restore below - never let its absence crash the rest of the add-on
let otp, qrcode, bcrypt;
try {
  // otplib v13 dropped the old authenticator.* object entirely in favour of top-level, async
  // functions taking one options object each - generateSecret/generate/verify/generateURI,
  // confirmed directly against the installed version rather than assumed from memory of the
  // older API (verify() in particular now resolves to { valid, delta, ... }, not a boolean).
  otp = require('otplib');
  qrcode = require('qrcode');
  bcrypt = require('bcryptjs');
} catch (e) { otp = null; qrcode = null; bcrypt = null; } // only needed for Remote access below
async function totpVerify(token, secret) {
  if (!token || !secret) return false;
  try { return (await otp.verify({ token: String(token), secret })).valid === true; } catch (e) { return false; }
}

const app = express();
// Trust the loopback proxy chain Tailscale itself runs on this same host (Serve/Funnel always
// proxies through 127.0.0.1, and its CGNAT range 100.64.0.0/10 shows up for some setups too) -
// without this, req.protocol/req.hostname report the plain-HTTP local hop instead of the real
// https:// public hostname a remote browser actually used, which breaks WebAuthn's origin check
// below (it has to match exactly) even though the connection itself was https the whole way.
app.set('trust proxy', ['loopback', '100.64.0.0/10']);
// Default body limit (100kb) is fine for everything except warranty-receipt uploads and full
// backup restores, which arrive as base64 inside the JSON body (a phone photo of a receipt
// easily clears 100kb, and a backup zip with several receipts attached clears 20mb) - raised
// here globally rather than adding a second body-parser just for a couple of routes.
app.use(express.json({ limit: '150mb' }));

const DATA_FILE = '/data/storage.json';

function loadStore() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (e) {
    return {};
  }
}

function saveStore(store) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(store));
}

// --- External API access (for the iOS app, or any client that isn't the ingress-served web UI) ---
// Ingress only ever proxies from Home Assistant's own internal IP (172.30.32.2 - this is
// Home Assistant's own documented, fixed address for this, not something guessed) - a request
// arriving from anywhere else has bypassed Home Assistant's login entirely, so it needs its
// own check instead. The key is generated once and persisted, not hardcoded, so it's unique
// per install.
function getOrCreateApiKey() {
  const store = loadStore();
  if (store['ios-api-key']) return store['ios-api-key'];
  const key = crypto.randomBytes(24).toString('hex');
  store['ios-api-key'] = key;
  saveStore(store);
  return key;
}

const INGRESS_SOURCE_IP = '172.30.32.2';

// Remote access (Settings > Remote access) is meant to be opened by a bare browser from outside
// the home network (e.g. through a Tailscale Funnel URL) - it can't carry an X-API-Key header,
// so it has to be reachable without one. It gets its own gate instead (password + TOTP code,
// see "Remote access" below) - an explicit, exact list of public paths, not a prefix match, so
// adding a new /api/remote/... endpoint later defaults to STILL needing ingress/the API key
// unless it's deliberately added here too. User management (adding/revoking people, QR
// enrollment) is intentionally left off this list - that only ever works from ingress/the key.
const REMOTE_PUBLIC_PATHS = new Set([
  '/remote', '/api/remote/login', '/api/remote/logout', '/api/remote/status',
  // Face ID / Touch ID / Windows Hello (WebAuthn) also has to work from a device that's only
  // ever reached this add-on remotely - register-options/register-verify are public too, but
  // they re-check the person's password + TOTP code in the same request before accepting a new
  // biometric credential, so this isn't a weaker door than the password+code login above.
  '/api/remote/webauthn/register-options', '/api/remote/webauthn/register-verify',
  '/api/remote/webauthn/login-options', '/api/remote/webauthn/login-verify',
]);

function requireApiKeyUnlessIngress(req, res, next) {
  if (REMOTE_PUBLIC_PATHS.has(req.path)) return next();
  const sourceIp = (req.ip || req.socket.remoteAddress || '').replace('::ffff:', '');
  if (sourceIp === INGRESS_SOURCE_IP) return next(); // genuine ingress traffic - HA already authenticated this user
  const providedKey = req.headers['x-api-key'];
  const realKey = getOrCreateApiKey();
  if (providedKey && providedKey === realKey) return next();
  // A remote-access person Jon has explicitly flagged as Admin (Settings > Remote access > the
  // toggle next to their name, backed by POST /api/remote/users/:id/admin - local-only, so a
  // remote person can never grant this to themselves) gets the same full access as anyone on the
  // home network, not just the read-only /api/remote/* surface everyone else here is limited to.
  // Still gated behind their own password + TOTP (and this exact, live, non-expired session
  // cookie) - this doesn't change how they log in, only what their session can reach afterwards.
  const remoteToken = getCookie(req, 'remote_session');
  if (remoteToken) {
    const remoteStore = loadRemoteAuth();
    const session = remoteStore.sessions.find((s) => s.token === remoteToken);
    const sessionUser = session && remoteStore.users.find((u) => u.id === session.userId);
    if (sessionUser && sessionUser.isAdmin) return next();
  }
  res.status(401).json({ error: 'Missing or invalid X-API-Key header.' });
}

app.use(requireApiKeyUnlessIngress);

// Lets the web UI display the key (reached via ingress, so this itself needs no key) so you
// can copy it into the iOS app once, during its own setup.
app.get('/api/ios-api-key', (req, res) => {
  res.json({ key: getOrCreateApiKey() });
});

// Lets the frontend report a crash into this same log, since a browser-side JS error
// otherwise never reaches here at all - the add-on log would show nothing while the page
// goes blank, which is exactly the "tell me how to see what's happening" problem.
app.post('/api/client-error', (req, res) => {
  console.error('--- FRONTEND ERROR ---');
  console.error(req.body.message || 'No message');
  console.error(req.body.stack || 'No stack trace');
  console.error('----------------------');
  res.json({ ok: true });
});

// --- Storage endpoints (replaces localStorage - now shared across every device that opens this) ---
app.get('/api/storage/:key', (req, res) => {
  const store = loadStore();
  const value = store[req.params.key];
  if (value === undefined) return res.json(null);
  res.json({ key: req.params.key, value });
});

app.post('/api/storage/:key', (req, res) => {
  const store = loadStore();
  store[req.params.key] = req.body.value;
  saveStore(store);
  res.json({ key: req.params.key, value: req.body.value });
});

// --- Home Assistant entity proxy (SUPERVISOR_TOKEN never leaves the server) ---
app.get('/api/ha/states/:entity_id', async (req, res) => {
  const token = process.env.SUPERVISOR_TOKEN;
  if (!token) {
    return res.status(500).json({ error: 'SUPERVISOR_TOKEN not set - is homeassistant_api: true in config.yaml, and has this add-on been restarted since adding it?' });
  }
  try {
    const r = await fetch(`http://supervisor/core/api/states/${req.params.entity_id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!r.ok) {
      const text = await r.text();
      return res.status(r.status).json({ error: `Home Assistant returned ${r.status}: ${text}` });
    }
    const data = await r.json();
    res.json({ entity_id: data.entity_id, state: data.state, attributes: data.attributes });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Lists real entities for a given domain (switch, light, sensor, ...) so the frontend can
// build live dropdowns instead of needing another manual JSON upload whenever a device is added.
app.get('/api/ha/entity-list', async (req, res) => {
  const token = process.env.SUPERVISOR_TOKEN;
  if (!token) {
    return res.status(500).json({ error: 'SUPERVISOR_TOKEN not set - is homeassistant_api: true in config.yaml, and has this add-on been restarted since adding it?' });
  }
  try {
    const r = await fetch('http://supervisor/core/api/states', { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) {
      const text = await r.text();
      return res.status(r.status).json({ error: `Home Assistant returned ${r.status}: ${text}` });
    }
    const all = await r.json();
    const domain = req.query.domain;
    const filtered = all
      .filter((e) => !domain || e.entity_id.startsWith(domain + '.'))
      .map((e) => ({ entity_id: e.entity_id, friendly_name: e.attributes.friendly_name || e.entity_id, state: e.state }))
      .sort((a, b) => a.friendly_name.localeCompare(b.friendly_name));
    res.json(filtered);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Calls any Home Assistant service (switch.turn_on, light.turn_on with color, etc.) - this is
// the control counterpart to the read-only states proxy above. Same security boundary: the
// SUPERVISOR_TOKEN stays server-side, the frontend only ever sends domain/service/entity/data.
app.post('/api/ha/call-service', async (req, res) => {
  const token = process.env.SUPERVISOR_TOKEN;
  if (!token) {
    return res.status(500).json({ error: 'SUPERVISOR_TOKEN not set.' });
  }
  const { domain, service, entity_id, data } = req.body;
  if (!domain || !service || !entity_id) {
    return res.status(400).json({ error: 'domain, service, and entity_id are required' });
  }
  try {
    const r = await fetch(`http://supervisor/core/api/services/${domain}/${service}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ entity_id, ...(data || {}) }),
    });
    if (!r.ok) {
      const text = await r.text();
      return res.status(r.status).json({ error: `Home Assistant returned ${r.status}: ${text}` });
    }
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// --- Inverter connection: direct over WiFi, no separate HACS integration needed ---
// Supports three brands, selectable in Settings - each still a single active connection at a
// time (one physical inverter), with its own remembered config so switching brands doesn't
// lose the others' settings:
//   - Deye     - Solarman V5 + Modbus RTU (TCP, dongle default port 8899)
//   - Sunsynk  - Deye-manufactured hardware; identical protocol/registers WHEN the unit has a
//                Solarman-branded WiFi logger. Sunsynk also sells units with an "E-Linter"
//                logger that is cloud-only as far as community research could confirm - if
//                that's what you have, this direct connection won't work and you'd need the
//                Sunsynk Connect cloud account instead (not built here).
//   - LuxPower - its own proprietary TCP framing (dongle default port 8000), unrelated to
//                Solarman. Verified against reverse-engineered documentation (celsworth/
//                lxp-bridge's wiki + jefflaplante/lux's PROTOCOL.md), NOT an official vendor
//                spec like Deye's was - meaningfully less mature. One of those sources
//                explicitly flagged its own read-request byte layout as unconfirmed ("verify
//                against a live capture"), and there are real community reports that polling
//                a LuxPower dongle faster than ~20s can crash it - so LuxPower polls slower
//                (30s) than Deye/Sunsynk (15s), and should be treated as more experimental.
//
// IMPORTANT, HONESTLY: none of this has been run against real hardware of any of these three
// brands - there's no hardware here to test on. "Test connection" in the setup UI shows raw
// register values AND decoded ones specifically so a wiring/scaling/framing mistake is visible
// immediately, not hidden. Registers a source document itself flagged as ambiguous (Deye's
// battery voltage scaling and charge/discharge sign; LuxPower's reg2 PV-string-2-or-1 labeling
// mismatch) are kept diagnostic-only rather than fed into the main dashboard, and Deye/Sunsynk's
// battery charge/discharge direction is calibrated by the user confirming which sign they see
// while actually charging, rather than assumed. LuxPower doesn't need that calibration step -
// its source document gives charge and discharge as two separate, already-signed registers.
const net = require('net');

const INVERTER_BRANDS = ['deye', 'sunsynk', 'luxpower'];
const SOLARMAN_BRANDS = ['deye', 'sunsynk']; // share one client - see note above

function defaultInverterConfig(brand) {
  return brand === 'luxpower'
    ? { ip: '', port: 8000, datalogSerial: '', inverterSerial: '', configured: false }
    // connectionMethod: 'wifi' | 'bluetooth' | 'cloud' | 'link2' - Deye/Sunsynk only. LuxPower
    // has no verified Bluetooth, cloud, or Link2 mechanism, so its config shape deliberately
    // doesn't get these fields at all (the frontend doesn't offer the toggle for that brand -
    // see "Known gaps" in README).
    : {
        ip: '', port: 8899, loggerSerial: '', slaveId: 1, batteryPowerSign: null, configured: false, connectionMethod: 'wifi',
        // Only used when connectionMethod is 'cloud' - for a logger with no local service at all
        // (nothing to poll over WiFi or Bluetooth), talks to Deye's own cloud OpenAPI instead.
        // token is filled in automatically after a successful login - never typed by hand, never
        // sent back to the frontend (see redactInverterConfig).
        cloud: { email: '', password: '', appId: '', appSecret: '', region: 'eu1', deviceSn: '', token: null },
        // Only used when connectionMethod is 'link2' - plain Modbus TCP on the logger's own
        // "Link2" port (502 by default; a few loggers let this be changed in their own settings,
        // hence the override rather than hardcoding it). Shares ip/loggerSerial/slaveId above
        // with the WiFi method, since it's the same physical dongle on the same LAN IP, just a
        // second service on a different port.
        link2: { port: 502 },
      };
}

const INVERTER_CONFIG_FILE = '/data/inverter-connections.json';
const LEGACY_DEYE_CONFIG_FILE = '/data/deye-connection.json'; // v0.2.0/v0.3.0 location - migrated below, never discarded

function loadAllInverterConfig() {
  let store;
  try {
    store = JSON.parse(fs.readFileSync(INVERTER_CONFIG_FILE, 'utf8'));
  } catch (e) {
    store = { activeBrand: 'deye' };
  }
  // One-time migration from the pre-multi-brand (v0.1.0-0.3.0) Deye-only config file, so
  // upgrading never loses a dongle IP/serial/calibration you already entered.
  if (!store.deye) {
    try {
      const legacy = JSON.parse(fs.readFileSync(LEGACY_DEYE_CONFIG_FILE, 'utf8'));
      store.deye = legacy;
    } catch (e) {
      // no legacy file - fine, nothing to migrate
    }
  }
  for (const brand of INVERTER_BRANDS) {
    if (!store[brand]) store[brand] = defaultInverterConfig(brand);
  }
  if (!store.activeBrand) store.activeBrand = 'deye';
  return store;
}
function saveAllInverterConfig(store) {
  fs.mkdirSync(path.dirname(INVERTER_CONFIG_FILE), { recursive: true });
  fs.writeFileSync(INVERTER_CONFIG_FILE, JSON.stringify(store));
}
function loadInverterConfig(brand) {
  return loadAllInverterConfig()[brand] || defaultInverterConfig(brand);
}
function saveInverterConfig(brand, cfg) {
  const store = loadAllInverterConfig();
  store[brand] = cfg;
  saveAllInverterConfig(store);
}

// Cloud credentials (password, appSecret, the access/refresh token pair) are the only secrets
// this app stores anywhere - everything else (LAN IP, dongle/inverter serials) was already fine
// to hand back to the UI as-is, per the comment on the config GET endpoint below. Secret fields
// are replaced with a plain boolean "is one saved" flag, so the Settings UI can show "already
// saved" without the actual secret ever being sent back over the wire. (deyeCloudTokenIsValid is
// defined further down, in the Deye Cloud section - safe to call here: function declarations are
// hoisted for the whole module regardless of source order.)
function redactInverterConfig(cfg) {
  if (!cfg || !cfg.cloud) return cfg;
  const { password, appSecret, token, ...restCloud } = cfg.cloud;
  return {
    ...cfg,
    cloud: {
      ...restCloud,
      passwordSet: !!password,
      appSecretSet: !!appSecret,
      tokenValid: deyeCloudTokenIsValid(token),
    },
  };
}

// Standard Modbus RTU CRC16 (polynomial 0xA001, init 0xFFFF) - settled, well-known math, used
// by both the Solarman path (Deye/Sunsynk) and LuxPower's framing, not something that needed
// separate per-brand verification.
function modbusCrc16(buffer) {
  let crc = 0xFFFF;
  for (let pos = 0; pos < buffer.length; pos++) {
    crc ^= buffer[pos];
    for (let i = 0; i < 8; i++) {
      if (crc & 0x0001) {
        crc = (crc >> 1) ^ 0xA001;
      } else {
        crc = crc >> 1;
      }
    }
  }
  return crc;
}

function toSigned16(v) { return v > 0x7FFF ? v - 0x10000 : v; }
function u32(regs, lowAddr, highAddr) {
  const lo = regs[lowAddr], hi = regs[highAddr];
  if (lo == null || hi == null) return null;
  return (hi << 16) | lo;
}

// ===================== Deye / Sunsynk: Solarman V5 + Modbus RTU =====================

function buildModbusReadRequest(slaveId, startAddr, count) {
  const frame = Buffer.alloc(6);
  frame.writeUInt8(slaveId, 0);
  frame.writeUInt8(0x03, 1); // read holding registers
  frame.writeUInt16BE(startAddr, 2);
  frame.writeUInt16BE(count, 4);
  const crc = modbusCrc16(frame);
  const crcBuf = Buffer.from([crc & 0xFF, (crc >> 8) & 0xFF]); // CRC sent low byte first - standard Modbus RTU
  return Buffer.concat([frame, crcBuf]);
}

let v5Seq = Math.floor(Math.random() * 0xFF);

function buildSolarmanV5Frame(loggerSerial, modbusFrame) {
  v5Seq = (v5Seq + 1) & 0xFF;
  const payload = Buffer.alloc(15 + modbusFrame.length);
  payload.writeUInt8(0x02, 0); // frame type: inverter
  payload.writeUInt16LE(0x0000, 1); // sensor type
  payload.writeUInt32LE(0, 3); // total working time (0 - we're not a real logger)
  payload.writeUInt32LE(0, 7); // power-on time
  payload.writeUInt32LE(0, 11); // offset time
  modbusFrame.copy(payload, 15);

  const header = Buffer.alloc(11);
  header.writeUInt8(0xA5, 0);
  header.writeUInt16LE(payload.length, 1); // payload length (header/trailer excluded)
  header.writeUInt16LE(0x4510, 3); // control code: Modbus RTU request
  header.writeUInt8(v5Seq, 5); // sequence byte 1 - echoed back by the logger
  header.writeUInt8(0x00, 6); // sequence byte 2
  header.writeUInt32LE(loggerSerial >>> 0, 7);

  const body = Buffer.concat([header, payload]);
  let checksum = 0;
  for (let i = 1; i < body.length; i++) checksum = (checksum + body[i]) & 0xFF; // sum from byte 1 (after start), mod 256
  return Buffer.concat([body, Buffer.from([checksum, 0x15])]);
}

// Returns { registers: [...], raw: Buffer, error: null } or { error: 'message' }. Tolerant of
// the known Deye "double CRC" quirk (two extra 0x00 bytes after the Modbus frame) - may or may
// not apply to Sunsynk units too; harmless either way since it only trims if the length matches.
function parseSolarmanV5Response(buf, expectedRegCount) {
  if (buf.length < 13 || buf[0] !== 0xA5) return { error: `Unexpected response start (got ${buf.length} bytes, first byte 0x${buf[0]?.toString(16)})` };
  if (buf[buf.length - 1] !== 0x15) return { error: 'Response missing expected end byte (0x15) - truncated or malformed' };
  const payloadLen = buf.readUInt16LE(1);
  const controlCode = buf.readUInt16LE(3);
  if (controlCode !== 0x1510) return { error: `Unexpected control code 0x${controlCode.toString(16)} (expected 0x1510) - got a response, but not to a Modbus read` };
  // Response payload: frameType(1) + status(1) + workingTime(4) + powerOnTime(4) + offsetTime(4) = 14 bytes, then the Modbus RTU response.
  const modbusStart = 11 + 14;
  const modbusEnd = buf.length - 2; // minus checksum + end byte
  let modbus = buf.slice(modbusStart, modbusEnd);
  const expectedModbusLen = 3 + expectedRegCount * 2 + 2; // slaveId+func+byteCount + data + CRC
  if (modbus.length === expectedModbusLen + 2) {
    // Deye double-CRC quirk - two stray extra bytes. Trim them.
    modbus = modbus.slice(0, expectedModbusLen);
  }
  if (modbus.length < 5) return { error: `Modbus response too short (${modbus.length} bytes) - payload length field said ${payloadLen}` };
  const parsed = parseModbusReadResponse(modbus, expectedRegCount);
  return parsed.error ? parsed : { ...parsed, raw: buf };
}

// The actual Modbus RTU read-holding-registers response format (slaveId + func + byteCount +
// data + CRC) - identical whether it arrives wrapped in the Solarman V5/TCP envelope above or in
// the Bluetooth AT-command envelope below, since both are just tunnelling the same Modbus
// interface to the same inverter firmware. Factored out so a fix here (or in the double-CRC
// trimming just above) benefits both transports instead of silently drifting apart.
function parseModbusReadResponse(modbus, expectedRegCount, expectedFunctionCode = 0x03) {
  const slaveId = modbus[0];
  const func = modbus[1];
  if (func === 0x83 || func === 0x84) return { error: `Inverter returned a Modbus exception (function 0x${func.toString(16)}, code ${modbus[2]}) - check the register range and slave ID` };
  if (func !== expectedFunctionCode) return { error: `Unexpected Modbus function code 0x${func.toString(16)} (expected 0x${expectedFunctionCode.toString(16)})` };
  const byteCount = modbus[2];
  const data = modbus.slice(3, 3 + byteCount);
  if (data.length < byteCount) return { error: `Modbus response truncated - expected ${byteCount} data bytes, got ${data.length}` };
  const registers = [];
  for (let i = 0; i + 1 < data.length; i += 2) registers.push(data.readUInt16BE(i));
  return { registers, slaveId };
}

function readSolarmanRegisters(cfg, startAddr, count, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch (e) {}
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => finish({ error: `Timed out after ${timeoutMs}ms connecting/waiting for ${cfg.ip}:${cfg.port}` }));
    socket.on('error', (e) => finish({ error: `Connection error: ${e.message}` }));
    // The remote closing the connection (e.g. a device that received a request for a serial
    // number that isn't its own, and simply drops the connection rather than replying) does NOT
    // reliably re-fire the idle 'timeout' above once Node has already seen the other side's FIN -
    // without this, a close with no complete response hangs the promise forever instead of
    // resolving with an error. Harmless if a full response already arrived: finish() is a no-op
    // once settled.
    socket.on('close', () => finish({ error: `Connection closed by ${cfg.ip}:${cfg.port} before a complete response arrived` }));
    socket.connect(cfg.port || 8899, cfg.ip, () => {
      const loggerSerial = parseInt(cfg.loggerSerial, 10);
      if (!Number.isFinite(loggerSerial)) return finish({ error: 'Logger serial number is missing or not a number' });
      const modbusReq = buildModbusReadRequest(cfg.slaveId || 1, startAddr, count);
      const v5Frame = buildSolarmanV5Frame(loggerSerial, modbusReq);
      socket.write(v5Frame);
    });
    const chunks = [];
    socket.on('data', (chunk) => {
      chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      // A complete frame ends in 0x15 - wait for at least the minimum plausible length too,
      // since 0x15 could theoretically appear as a data byte before the frame is complete.
      if (buf.length >= 13 && buf[buf.length - 1] === 0x15) {
        finish(parseSolarmanV5Response(buf, count));
      }
    });
  });
}

// Register ranges to poll, grouped to minimise round trips (one read per contiguous range).
// Addresses and scaling are from the Deye-specific protocol document described in the top
// comment - reused as-is for Sunsynk (same manufacturer, same registers when the unit has a
// Solarman-branded logger). "confidence: medium" registers are shown in the setup diagnostics
// but kept out of the main dashboard cards until you've confirmed they look right.
const SOLARMAN_REGISTER_RANGES = [
  { start: 514, count: 6 },   // 514-519: daily/total battery charge+discharge energy
  { start: 520, count: 10 },  // 520-529: daily/total grid buy+sell, daily load, total load (lo/hi), daily PV
  { start: 534, count: 2 },   // 534-535: total PV energy (32-bit)
  { start: 553, count: 6 },   // 553-558: warning/fault words
  { start: 586, count: 10 },  // 586-595: battery temp/voltage/current/power/SOC (pack 1)
  { start: 625, count: 1 },   // 625: grid total active power (low word)
  { start: 653, count: 1 },   // 653: load total power (low word)
  { start: 659, count: 1 },   // 659: load total power (high word)
  { start: 672, count: 12 },  // 672-683: PV1-4 power, then voltage/current per MPPT
  { start: 690, count: 1 },   // 690: grid total active power (high word)
];

async function pollSolarmanRaw(cfg) {
  const results = {};
  for (const range of SOLARMAN_REGISTER_RANGES) {
    const r = await readSolarmanRegisters(cfg, range.start, range.count);
    if (r.error) return { error: r.error, failedRange: range };
    for (let i = 0; i < r.registers.length; i++) results[range.start + i] = r.registers[i];
  }
  return { registers: results };
}

// Translates the raw register dump above into named, scaled values in the SAME canonical shape
// decodeLuxpowerRegisters() below produces, so the rest of this app (HA publishing, dashboard)
// doesn't need to know which brand is active. Every HIGH-confidence field here is used by the
// main dashboard; MEDIUM/LOW ones are reported but flagged or kept diagnostic-only.
function decodeSolarmanRegisters(regs) {
  const out = { confidence: {} };
  const set = (key, value, conf) => { out[key] = value; out.confidence[key] = conf; };

  if (regs[588] != null) set('batterySocPct', regs[588], 'high');
  if (regs[586] != null) set('batteryTempC', (regs[586] - 1000) / 10, 'high');
  if (regs[590] != null) set('batteryPowerRawW', toSigned16(regs[590]), 'medium'); // sign convention not confirmed - see batteryPowerSign calibration
  if (regs[587] != null) set('batteryVoltageRawRegister', regs[587], 'low'); // scaling ambiguous in source doc (0.01V vs 0.1V) - diagnostic only

  if (regs[672] != null) set('pv1PowerW', regs[672], 'high');
  if (regs[673] != null) set('pv2PowerW', regs[673], 'high');
  if (regs[674] != null) set('pv3PowerW', regs[674], 'high');
  if (regs[675] != null) set('pv4PowerW', regs[675], 'high');
  if (regs[676] != null) set('pv1VoltageV', regs[676] / 10, 'high');
  if (regs[677] != null) set('pv1CurrentA', regs[677] / 10, 'high');
  if (regs[678] != null) set('pv2VoltageV', regs[678] / 10, 'high');
  if (regs[679] != null) set('pv2CurrentA', regs[679] / 10, 'high');
  if (regs[680] != null) set('pv3VoltageV', regs[680] / 10, 'high');
  if (regs[681] != null) set('pv3CurrentA', regs[681] / 10, 'high');
  if (regs[682] != null) set('pv4VoltageV', regs[682] / 10, 'high');
  if (regs[683] != null) set('pv4CurrentA', regs[683] / 10, 'high');

  if (regs[529] != null) set('pvEnergyTodayKwh', regs[529] / 10, 'high');
  const pvTotal = u32(regs, 534, 535);
  if (pvTotal != null) set('pvEnergyTotalKwh', pvTotal / 10, 'high');

  if (regs[526] != null) set('loadEnergyTodayKwh', regs[526] / 10, 'high');
  const loadTotal = u32(regs, 527, 528);
  if (loadTotal != null) set('loadEnergyTotalKwh', loadTotal / 10, 'high');
  const loadPower = u32(regs, 653, 659);
  if (loadPower != null) set('loadPowerW', toSigned16(loadPower & 0xFFFF) + (loadPower >> 16) * 65536, 'medium');

  if (regs[520] != null) set('gridImportTodayKwh', regs[520] / 10, 'high');
  if (regs[521] != null) set('gridExportTodayKwh', regs[521] / 10, 'high');
  const gridImportTotal = u32(regs, 522, 523);
  if (gridImportTotal != null) set('gridImportTotalKwh', gridImportTotal / 10, 'high');
  const gridExportTotal = u32(regs, 524, 525);
  if (gridExportTotal != null) set('gridExportTotalKwh', gridExportTotal / 10, 'high');
  const gridPower = u32(regs, 625, 690);
  if (gridPower != null) set('gridPowerRawW', gridPower, 'medium');

  if (regs[514] != null) set('batteryChargeTodayKwh', regs[514] / 10, 'high');
  if (regs[515] != null) set('batteryDischargeTodayKwh', regs[515] / 10, 'high');
  const chargeTotal = u32(regs, 516, 517);
  if (chargeTotal != null) set('batteryChargeTotalKwh', chargeTotal / 10, 'high');
  const dischargeTotal = u32(regs, 518, 519);
  if (dischargeTotal != null) set('batteryDischargeTotalKwh', dischargeTotal / 10, 'high');

  const warn1 = regs[553], warn2 = regs[554];
  const fault1 = regs[555], fault2 = regs[556], fault3 = regs[557], fault4 = regs[558];
  out.warningRaw = [warn1, warn2].filter((v) => v != null);
  out.faultRaw = [fault1, fault2, fault3, fault4].filter((v) => v != null);
  out.hasActiveWarningOrFault = out.warningRaw.some((v) => v) || out.faultRaw.some((v) => v);
  out.confidence.faultWords = 'medium'; // register addresses are solid; bit-to-meaning mapping isn't available, so raw only

  return out;
}

// Applies the user-confirmed charge/discharge sign (Deye/Sunsynk only - see
// /api/inverter/calibrate-battery-sign/:brand) to the raw signed battery-power register,
// splitting it into separate non-negative charge/discharge figures matching the canonical shape.
function applyBatterySign(decoded, sign) {
  if (decoded.batteryPowerRawW == null || !sign) return decoded;
  const signedCorrectly = sign === 'positive_is_charging' ? decoded.batteryPowerRawW : -decoded.batteryPowerRawW;
  decoded.batteryChargePowerW = signedCorrectly > 0 ? signedCorrectly : 0;
  decoded.batteryDischargePowerW = signedCorrectly < 0 ? -signedCorrectly : 0;
  decoded.confidence.batteryChargePowerW = 'high (calibrated)';
  decoded.confidence.batteryDischargePowerW = 'high (calibrated)';
  return decoded;
}

// ===================== Deye / Sunsynk: Link2 (plain Modbus TCP, port 502) =====================
// Some Deye/Sunsynk WiFi/BLE loggers expose a SECOND, independent local service alongside the
// Solarman-V5-wrapped one above (port 8899, "Link1") - plain, standard Modbus TCP on port 502,
// labelled "Link2" on the logger's own Network Settings page. It needs a newer logger firmware
// revision to even appear there at all (this add-on's owner only got the option after Deye
// support pushed a firmware update - older firmware, like the 1.4.0 this add-on started with,
// has no Link2 toggle in the logger's settings).
//
// Link2 is plain Modbus TCP: a standard 7-byte MBAP header (2-byte Transaction ID, 2-byte
// Protocol ID - always 0x0000, 2-byte Length - the byte count of everything after the Length
// field itself, 1-byte Unit ID) followed by the Modbus PDU (function code + data) - no Solarman
// V5 envelope, and no trailing CRC the way Modbus RTU has, since TCP's own transport already
// guarantees delivery/integrity. This framing is the public, standard Modbus Application
// Protocol spec (cross-checked against multiple independent Modbus TCP client library docs, not
// a single source), unlike the Solarman V5 envelope above which is Deye/Solarman-proprietary.
//
// Community reports (e.g. of wiring Home Assistant's Solarman HACS integration to port 502 using
// the same "deye_hybrid" register profile normally used with Solarman V5 on port 8899, and
// getting identical readings) confirm the SAME register map as SOLARMAN_REGISTER_RANGES /
// decodeSolarmanRegisters above applies unchanged here - Link2 is a different wire transport to
// the exact same inverter firmware, not a different register set. So only the framing/socket
// layer below is new; every bit of decoding is reused as-is.

function buildModbusTcpReadRequest(startAddr, count, functionCode = 0x03) {
  // Same read-registers request as buildModbusReadRequest() above, minus the slave-ID byte (that
  // travels in the MBAP header's own Unit ID field instead, below) and minus the trailing CRC
  // (Modbus TCP doesn't use one). functionCode defaults to 0x03 (read holding registers, this
  // add-on's normal path) but can be 0x04 (read input registers) - see the diagnostic scan route,
  // added after discovering 0x03 alone never surfaces live PV voltage/power on this model (same
  // holding-vs-input split this codebase already has to account for on LuxPower, above).
  const pdu = Buffer.alloc(5);
  pdu.writeUInt8(functionCode, 0);
  pdu.writeUInt16BE(startAddr, 1);
  pdu.writeUInt16BE(count, 3);
  return pdu;
}

let link2TransactionId = Math.floor(Math.random() * 0xFFFF);

function buildModbusTcpFrame(slaveId, pdu) {
  link2TransactionId = (link2TransactionId + 1) & 0xFFFF;
  const header = Buffer.alloc(7);
  header.writeUInt16BE(link2TransactionId, 0); // transaction ID - echoed back by a well-behaved server; not cross-checked here since (same as the Solarman path above) only one request is ever outstanding per connection
  header.writeUInt16BE(0x0000, 2); // protocol ID - always 0 for Modbus
  header.writeUInt16BE(pdu.length + 1, 4); // length = Unit ID (1 byte) + the PDU that follows
  header.writeUInt8(slaveId, 6); // unit ID (slave address)
  return Buffer.concat([header, pdu]);
}

// Strips the 7-byte MBAP header and hands the remaining PDU to the SAME parseModbusReadResponse()
// the Solarman/Bluetooth paths use, reassembled as [unitId, func, byteCount, ...data] - that
// function only ever reads those first few bytes and ignores anything after, so nothing needs to
// be added back for the CRC Modbus TCP doesn't send.
function parseModbusTcpResponse(buf, expectedRegCount, expectedFunctionCode = 0x03) {
  if (buf.length < 8) return { error: `Response too short (${buf.length} bytes) for a Modbus TCP frame` };
  const protocolId = buf.readUInt16BE(2);
  if (protocolId !== 0x0000) return { error: `Unexpected Modbus TCP protocol ID 0x${protocolId.toString(16)} (expected 0) - this doesn't look like a Modbus TCP reply` };
  const length = buf.readUInt16BE(4);
  if (buf.length < 6 + length) return { error: `Modbus TCP frame truncated - header said ${length} byte(s) to follow the length field, only got ${buf.length - 6}` };
  const unitId = buf[6];
  const pdu = buf.slice(7, 6 + length);
  if (pdu.length < 2) return { error: `Modbus TCP response too short (${pdu.length} byte(s) of PDU)` };
  return parseModbusReadResponse(Buffer.concat([Buffer.from([unitId]), pdu]), expectedRegCount, expectedFunctionCode);
}

function readLink2Registers(cfg, startAddr, count, timeoutMs = 5000, functionCode = 0x03) {
  return new Promise((resolve) => {
    const port = (cfg.link2 && cfg.link2.port) || 502;
    const socket = new net.Socket();
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch (e) {}
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => finish({ error: `Timed out after ${timeoutMs}ms connecting/waiting for ${cfg.ip}:${port}` }));
    socket.on('error', (e) => finish({ error: `Connection error: ${e.message}` }));
    // Same rationale as readSolarmanRegisters() above - a remote close with no complete response
    // doesn't reliably re-fire the idle 'timeout' once Node has seen the other side's FIN, so this
    // needs its own explicit handling or the promise would hang forever instead of resolving with
    // an error.
    socket.on('close', () => finish({ error: `Connection closed by ${cfg.ip}:${port} before a complete response arrived` }));
    socket.connect(port, cfg.ip, () => {
      const pdu = buildModbusTcpReadRequest(startAddr, count, functionCode);
      socket.write(buildModbusTcpFrame(cfg.slaveId || 1, pdu));
    });
    const chunks = [];
    socket.on('data', (chunk) => {
      chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      if (buf.length >= 6) {
        const length = buf.readUInt16BE(4);
        if (buf.length >= 6 + length) finish(parseModbusTcpResponse(buf, count, functionCode));
      }
    });
  });
}

// The addresses decodeLink2Registers() actually reads, grouped into contiguous ranges to minimise
// round trips - NOT SOLARMAN_REGISTER_RANGES (514-690), which is the wrong address space for Link2
// on this model (see the comment above decodeLink2Registers for how these addresses were found and
// confirmed).
const LINK2_REGISTER_RANGES = [
  { start: 70, count: 43 },  // 70-112: battery charge/discharge + grid import/export energy, load today/total energy, PV total/today energy, PV1/PV2 voltage+current
  { start: 150, count: 27 }, // 150-176: grid voltage, grid tie power (169), total/inverter power (173/175), total load power (176)
                              // - widened from 150-169 because 176 (loadPowerW) was being decoded but never actually
                              // polled, which is why Home/load always read 0 in the UI; see decodeLink2Registers.
  { start: 182, count: 10 }, // 182-191: battery temp/voltage/SOC/current (power is computed V x I - see decodeLink2Registers, register 238 isn't read any more, it tested wrong)
];

async function pollLink2Raw(cfg) {
  const results = {};
  for (const range of LINK2_REGISTER_RANGES) {
    const r = await readLink2Registers(cfg, range.start, range.count);
    if (r.error) return { error: r.error, failedRange: range };
    for (let i = 0; i < r.registers.length; i++) results[range.start + i] = r.registers[i];
  }
  return { registers: results };
}

// ===================== Deye / Sunsynk: Bluetooth LE (alternative to the WiFi connection above) =====================
// The same logger stick also exposes the SAME Modbus registers over Bluetooth Low Energy,
// tunnelled through an AT-command instead of the Solarman-V5/TCP wrapper above - this is what the
// Deye phone app uses in "local" mode, and what the community HACS integration "Deye Bluetooth
// (Local)" and an independent ESPHome-based reverse-engineering effort both documented the same
// way:
//   - Service UUID:               00000922-0000-1000-8000-00805f9b34fb
//   - Write characteristic:       0000fec7-0000-1000-8000-00805f9b34fb
//   - Read/notify characteristic: 0000fed8-0000-1000-8000-00805f9b34fb
//   - Command:  ASCII "AT+INVDATA=8," + the SAME 8-byte Modbus RTU read-request frame
//     buildModbusReadRequest() already builds for the WiFi path, hex-encoded, + CRLF.
//   - Response: ASCII "+ok=" + hex of a standard Modbus read-holding-registers response, parsed
//     by the same parseModbusReadResponse() the WiFi path uses for its inner frame.
// Worth flagging honestly rather than glossing over: the exact register MAP (addresses 514, 672,
// etc, in SOLARMAN_REGISTER_RANGES below) was community-verified over WiFi/Modbus against a
// Deye SG05LP1-EU model, not your SG02LP1-EU-AM3 - but since Bluetooth and WiFi both tunnel the
// identical Modbus interface to the same inverter firmware, the same addresses are expected to
// read correctly either way. The logger stick accepts only ONE Bluetooth connection at a time -
// the Deye phone app, any other Home Assistant Bluetooth integration, and this add-on can't all
// hold it at once, which is why this keeps one connection open and reuses it across polls rather
// than reconnecting every ~15s (reconnecting that often would make the single-session contention
// worse, not better).
const DEYE_BLE_SERVICE_UUID = '00000922-0000-1000-8000-00805f9b34fb';
const DEYE_BLE_WRITE_CHAR_UUID = '0000fec7-0000-1000-8000-00805f9b34fb';
const DEYE_BLE_READ_CHAR_UUID = '0000fed8-0000-1000-8000-00805f9b34fb';
const DEYE_BLE_DISCOVERY_TIMEOUT_MS = 20000;

let nodeBle;
try { nodeBle = require('node-ble'); } catch (e) { nodeBle = null; } // pure-JS (dbus-next) - should always load, but never crash the whole add-on over the optional Bluetooth path if it somehow doesn't
let bleHandlePromise = null; // the one underlying D-Bus session - created lazily, on first actual use
const bleConnections = {}; // per-brand cached { device, write, read, serial } so we stay connected across polls

// Found by testing this against a sandbox with no D-Bus/BlueZ running at all (the same situation
// as this add-on WITHOUT host_dbus actually in effect yet): the dbus-next connection underneath
// node-ble emits a plain EventEmitter 'error' event - not a rejected promise - the moment it can't
// reach the D-Bus socket. With no listener attached for that, Node's default behaviour is to crash
// the ENTIRE add-on process (not just the Bluetooth feature), taking the WiFi connection and
// everything else in this app down with it. This reaches into node-ble's returned bluetooth.dbus
// (not part of its public API, but the simplest stable way to get at the raw connection) purely to
// attach a permanent error listener before that can happen, turning it into a normal, catchable
// error instead - the fix stays even after a successful connect, since the same bus can also
// error out later (BlueZ restarting, the host socket going away), not just on the first attempt.
function createGuardedBluetoothHandle(timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let handle;
    try {
      handle = nodeBle.createBluetooth();
    } catch (e) {
      return reject(new Error(`Could not start Bluetooth: ${e.message}`));
    }
    const bus = handle.bluetooth.dbus;
    let settledInitial = false;
    const timer = setTimeout(() => {
      if (settledInitial) return;
      settledInitial = true;
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for the Home Assistant host's D-Bus connection`));
    }, timeoutMs);
    bus.on('error', (e) => {
      console.error('Bluetooth D-Bus error:', e.message);
      bleHandlePromise = null; // this bus is now suspect - the next attempt starts a fresh one instead of reusing it
      for (const brand of Object.keys(bleConnections)) delete bleConnections[brand];
      if (settledInitial) return;
      settledInitial = true;
      clearTimeout(timer);
      reject(new Error(`Could not reach the Home Assistant host's D-Bus/Bluetooth service (${e.message}) - this needs "host_dbus: true" in this add-on's config (already set) and the add-on reinstalled or restarted once for that permission to take effect`));
    });
    bus.on('connect', () => {
      if (settledInitial) return;
      settledInitial = true;
      clearTimeout(timer);
      resolve(handle);
    });
  });
}

function getBleHandle() {
  if (!nodeBle) return Promise.reject(new Error('The node-ble library is not installed in this image'));
  if (!bleHandlePromise) {
    bleHandlePromise = createGuardedBluetoothHandle().catch((e) => { bleHandlePromise = null; throw e; });
  }
  return bleHandlePromise;
}

async function disconnectBle(brand) {
  const conn = bleConnections[brand];
  if (!conn) return;
  delete bleConnections[brand];
  try { await conn.device.disconnect(); } catch (e) { /* already gone, or the adapter is - either way there's nothing left to clean up */ }
}

async function bleFindDeviceBySerial(adapter, loggerSerial, timeoutMs) {
  if (!(await adapter.isDiscovering())) await adapter.startDiscovery();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const addresses = await adapter.devices();
    for (const addr of addresses) {
      let device;
      try { device = await adapter.getDevice(addr); } catch (e) { continue; } // seen and then lost between devices() and getDevice() - keep looking
      const name = await device.getName().catch(() => null); // devices with no advertised name throw reading this property - just means "not a match"
      if (name && name.includes(loggerSerial)) return device;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

async function connectBle(cfg) {
  const { bluetooth } = await getBleHandle();
  const adapter = await bluetooth.defaultAdapter();
  const loggerSerial = String(cfg.loggerSerial || '').trim();
  if (!loggerSerial) throw new Error('Logger serial number is required to find the dongle over Bluetooth - it is the dongle\'s own advertised Bluetooth name');
  const device = await bleFindDeviceBySerial(adapter, loggerSerial, DEYE_BLE_DISCOVERY_TIMEOUT_MS);
  if (!device) {
    throw new Error(`No Bluetooth device advertising a name containing serial "${loggerSerial}" found within ${Math.round(DEYE_BLE_DISCOVERY_TIMEOUT_MS / 1000)}s - make sure the dongle is powered and in range, and isn't already connected to the Deye app or another integration (it only accepts one Bluetooth connection at a time)`);
  }
  if (!(await device.isConnected())) await device.connect();
  const gattServer = await device.gatt();
  const service = await gattServer.getPrimaryService(DEYE_BLE_SERVICE_UUID);
  const write = await service.getCharacteristic(DEYE_BLE_WRITE_CHAR_UUID);
  const read = await service.getCharacteristic(DEYE_BLE_READ_CHAR_UUID);
  await read.startNotifications();
  return { device, write, read };
}

async function getBleConnection(brand, cfg) {
  const cached = bleConnections[brand];
  if (cached && cached.serial === cfg.loggerSerial) {
    try {
      if (await cached.device.isConnected()) return cached;
    } catch (e) { /* the device object itself is stale (e.g. unpaired/removed by BlueZ) - fall through and reconnect */ }
  }
  if (cached) await disconnectBle(brand);
  const fresh = await connectBle(cfg);
  bleConnections[brand] = { ...fresh, serial: cfg.loggerSerial };
  return bleConnections[brand];
}

function readBleRegisters(brand, cfg, startAddr, count, timeoutMs = 8000) {
  return new Promise((resolve) => {
    (async () => {
      let conn;
      try {
        conn = await getBleConnection(brand, cfg);
      } catch (e) {
        return resolve({ error: `Bluetooth connection error: ${e.message}` });
      }
      let settled = false;
      let timer;
      const onValue = (buf) => {
        const text = buf.toString('ascii');
        if (!text.startsWith('+ok=')) return; // an unrelated or partial notification - keep waiting for the real one
        finish(parseBleAtResponse(text, count));
      };
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        conn.read.removeListener('valuechanged', onValue);
        if (result.error) delete bleConnections[brand]; // this connection is now suspect - don't reuse it for the next poll
        resolve(result);
      };
      timer = setTimeout(() => finish({ error: `No Bluetooth response within ${timeoutMs}ms` }), timeoutMs);
      conn.read.on('valuechanged', onValue);
      try {
        const modbusReq = buildModbusReadRequest(cfg.slaveId || 1, startAddr, count);
        const command = Buffer.from(`AT+INVDATA=8,${modbusReq.toString('hex').toUpperCase()}\r\n`, 'ascii');
        await conn.write.writeValue(command);
      } catch (e) {
        finish({ error: `Bluetooth write error: ${e.message}` });
      }
    })();
  });
}

function parseBleAtResponse(text, expectedRegCount) {
  const hex = text.slice(4).trim();
  let modbus;
  try { modbus = Buffer.from(hex, 'hex'); } catch (e) { return { error: `Could not parse hex in Bluetooth response: "${hex}"` }; }
  if (modbus.length < 5) return { error: `Bluetooth response too short (${modbus.length} bytes)` };
  return parseModbusReadResponse(modbus, expectedRegCount);
}

async function pollBleRaw(brand, cfg) {
  const results = {};
  for (const range of SOLARMAN_REGISTER_RANGES) {
    const r = await readBleRegisters(brand, cfg, range.start, range.count);
    if (r.error) return { error: r.error, failedRange: range };
    for (let i = 0; i < r.registers.length; i++) results[range.start + i] = r.registers[i];
  }
  return { registers: results };
}

// ===================== LuxPower: proprietary TCP framing (port 8000) =====================
// Frame: prefix A1 1A (2B) + protocol LE u16 (2B) + frame-length LE u16 (2B, bytes after this
// point) + const 0x01 (1B) + TCP function (1B) + datalog serial, ASCII (10B) + payload.
// TranslatedData (function 0xC2) payload: data-length LE u16 (2B) + address (1B: 0=to inverter,
// 1=from inverter) + device function (1B) + inverter serial, ASCII (10B) + starting register LE
// u16 (2B) + [register count LE u16 (2B) on a read request] + CRC-16/Modbus (2B, over every
// byte from the address field through the last data byte, low byte first).
//
// This layout comes from celsworth/lxp-bridge's wiki (TCP Packet Spec, Holdings, Inputs pages)
// and jefflaplante/lux's PROTOCOL.md, cross-checked against each other - NOT an official
// LuxPower spec. jefflaplante/lux's own doc flagged an inconsistency in how the read-request
// frame-length is computed; the explicit field-by-field offsets (ending at a 2-byte CRC at
// offset 36-37, i.e. 32 bytes after the 6-byte frame start) are used here rather than the
// inconsistent formula, but this is the single least-confirmed part of this whole add-on and
// is exactly what "Test connection" is for.
const LUXPOWER_PORT = 8000;
const LUXPOWER_TCP_FUNCTION = { HEARTBEAT: 0xC1, TRANSLATED_DATA: 0xC2, READ_PARAM: 0xC3, WRITE_PARAM: 0xC4 };
const LUXPOWER_DEVICE_FUNCTION = { READ_HOLD: 0x03, READ_INPUT: 0x04 };

function luxpowerSerialToBuffer(serial) {
  const buf = Buffer.alloc(10, 0x00);
  buf.write(String(serial || '').slice(0, 10), 'ascii');
  return buf;
}

function buildLuxpowerReadRequest(datalogSerial, inverterSerial, deviceFunction, startAddr, count) {
  // TranslatedData payload (protocol=1 for requests, per the source - no value-length byte needed then).
  const payload = Buffer.alloc(16);
  payload.writeUInt16LE(16, 0); // data length: bytes of this payload after the data-length field itself, excluding the final CRC - address+function+serial+start+count = 1+1+10+2+2 = 16
  payload.writeUInt8(0x00, 2); // address: 0 = client -> inverter
  payload.writeUInt8(deviceFunction, 3);
  luxpowerSerialToBuffer(inverterSerial).copy(payload, 4);
  payload.writeUInt16LE(startAddr, 14);
  // NOTE: count does not fit in the 16-byte buffer above by design - appended next, then CRC.
  const withCount = Buffer.concat([payload, Buffer.alloc(2)]);
  withCount.writeUInt16LE(count, 16);
  // CRC-16/Modbus over the address byte through the last data byte: offsets 2 through 17 here
  // (this buffer starts at the data-length field, i.e. frame offset 18 - so address is at
  // local offset 2, matching frame offset 20, per the field table in the top comment).
  const crcRegion = withCount.slice(2);
  const crc = modbusCrc16(crcRegion);
  const crcBuf = Buffer.from([crc & 0xFF, (crc >> 8) & 0xFF]); // low byte first, standard Modbus convention - byte order not explicitly confirmed by the source, flagged here
  const payloadWithCrc = Buffer.concat([withCount, crcBuf]);

  const header = Buffer.alloc(8);
  header.writeUInt8(0xA1, 0);
  header.writeUInt8(0x1A, 1);
  header.writeUInt16LE(1, 2); // protocol: 1 for requests, per source
  header.writeUInt16LE(12 + payloadWithCrc.length, 4); // frame length: bytes from the const/function bytes onward (1+1+10-byte serial+payload), i.e. everything after this field itself
  header.writeUInt8(0x01, 6);
  header.writeUInt8(LUXPOWER_TCP_FUNCTION.TRANSLATED_DATA, 7);

  return Buffer.concat([header, luxpowerSerialToBuffer(datalogSerial), payloadWithCrc]);
}

// Returns { registers: [...], raw, error } - mirrors parseSolarmanV5Response's shape. The
// response's TranslatedData payload is assumed to carry a value-length byte (protocol != 1 in
// responses, which the source's own VLB table says means ReadHold/ReadInput responses include
// one) before the register data - this is the best resolution of the source's stated
// inconsistency, not a confirmed fact; "Test connection" exists specifically to catch it being
// wrong.
function parseLuxpowerResponse(buf, expectedRegCount) {
  if (buf.length < 20 || buf[0] !== 0xA1 || buf[1] !== 0x1A) return { error: `Unexpected response start (got ${buf.length} bytes, first bytes 0x${buf[0]?.toString(16)} 0x${buf[1]?.toString(16)})` };
  const tcpFunction = buf[7];
  if (tcpFunction !== LUXPOWER_TCP_FUNCTION.TRANSLATED_DATA) return { error: `Unexpected TCP function 0x${tcpFunction?.toString(16)} (expected 0xC2 TranslatedData)` };
  const dataLength = buf.readUInt16LE(18);
  const payloadStart = 20;
  const payloadEnd = payloadStart + dataLength;
  if (buf.length < payloadEnd) return { error: `Response shorter than its own declared data length (${dataLength} bytes)` };
  const address = buf[payloadStart];
  const deviceFunction = buf[payloadStart + 1];
  if (deviceFunction === (LUXPOWER_DEVICE_FUNCTION.READ_HOLD | 0x80) || deviceFunction === (LUXPOWER_DEVICE_FUNCTION.READ_INPUT | 0x80)) {
    return { error: `Inverter returned a Modbus-style exception (device function 0x${deviceFunction.toString(16)}) - check the register range` };
  }
  // offset payloadStart+12..13: starting register (echoed); +14: value-length byte; +15+: register values LE u16 each.
  const vlbOffset = payloadStart + 14;
  const byteCount = buf[vlbOffset];
  const dataStart = vlbOffset + 1;
  const data = buf.slice(dataStart, dataStart + byteCount);
  if (data.length < byteCount) return { error: `Response truncated - expected ${byteCount} data bytes, got ${data.length}` };
  const registers = [];
  for (let i = 0; i + 1 < data.length; i += 2) registers.push(data.readUInt16LE(i)); // LuxPower register values are little-endian, per source
  if (registers.length < expectedRegCount) return { error: `Expected ${expectedRegCount} registers, got ${registers.length} - frame layout may not match this unit; treat as unconfirmed` };
  return { registers, address, raw: buf };
}

function readLuxpowerRegisters(cfg, deviceFunction, startAddr, count, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch (e) {}
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => finish({ error: `Timed out after ${timeoutMs}ms connecting/waiting for ${cfg.ip}:${cfg.port || LUXPOWER_PORT}` }));
    socket.on('error', (e) => finish({ error: `Connection error: ${e.message}` }));
    // See the matching comment in readSolarmanRegisters above - without this, a remote close with
    // no complete response can hang this promise forever instead of resolving with an error.
    socket.on('close', () => finish({ error: `Connection closed by ${cfg.ip}:${cfg.port || LUXPOWER_PORT} before a complete response arrived` }));
    socket.connect(cfg.port || LUXPOWER_PORT, cfg.ip, () => {
      if (!cfg.datalogSerial || !cfg.inverterSerial) return finish({ error: 'Datalog serial and inverter serial are both required' });
      socket.write(buildLuxpowerReadRequest(cfg.datalogSerial, cfg.inverterSerial, deviceFunction, startAddr, count));
    });
    const chunks = [];
    socket.on('data', (chunk) => {
      chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      if (buf.length >= 20 && buf[0] === 0xA1 && buf[1] === 0x1A) {
        const declaredLen = buf.readUInt16LE(4);
        if (buf.length >= 6 + declaredLen) finish(parseLuxpowerResponse(buf, count));
      }
    });
  });
}

// Grouped to minimise round trips. Register addresses/units are from celsworth/lxp-bridge's
// wiki (Inputs page) - a detailed, independent, reverse-engineered register list, cross-checked
// against Jon's existing LuxPower system's own entity readings where the two overlap.
const LUXPOWER_REGISTER_RANGES = [
  { start: 1, count: 11 },  // 1-3 PV1-3 voltage(0.1V), 4 battery voltage(0.1V), 5 SOC+SOH packed, 6 unused, 7-9 PV1-3 power(W), 10-11 batt charge/discharge power(W)
  { start: 24, count: 4 },  // 24 EPS active power(W), 25 EPS apparent power(unused), 26 power to grid(W), 27 power from grid(W)
  { start: 28, count: 10 }, // 28-30 daily PV1-3(0.1kWh), 31 daily inverter, 32 daily AC-charge, 33 daily batt charge, 34 daily batt discharge, 35 daily EPS, 36 daily export, 37 daily import
  { start: 40, count: 20 }, // 40-59: total energy, 32-bit lo/hi pairs (PV1-3, inverter, AC-charge, batt charge, batt discharge, EPS, export, import)
  { start: 60, count: 4 },  // 60-63: fault/warning codes
  { start: 67, count: 1 },  // 67: battery temperature (NTC, C)
];

async function pollLuxpowerRaw(cfg) {
  const results = {};
  for (const range of LUXPOWER_REGISTER_RANGES) {
    const r = await readLuxpowerRegisters(cfg, LUXPOWER_DEVICE_FUNCTION.READ_INPUT, range.start, range.count);
    if (r.error) return { error: r.error, failedRange: range };
    for (let i = 0; i < r.registers.length; i++) results[range.start + i] = r.registers[i];
  }
  return { registers: results };
}

// Same canonical output shape as decodeSolarmanRegisters() above.
function decodeLuxpowerRegisters(regs) {
  const out = { confidence: {} };
  const set = (key, value, conf) => { out[key] = value; out.confidence[key] = conf; };

  if (regs[5] != null) {
    set('batterySocPct', regs[5] & 0xFF, 'medium'); // packed with SOH in one register; byte order (which half is SOC) not explicitly confirmed by the source
  }
  if (regs[67] != null) set('batteryTempC', regs[67], 'high');
  if (regs[4] != null) set('batteryVoltageRawRegister', regs[4] / 10, 'medium'); // scale (0.1V) stated clearly, but kept diagnostic-only for consistency with the other brands
  // LuxPower gives charge/discharge as two separate, already-signed registers - no sign
  // calibration needed here (unlike Deye/Sunsynk's single combined register).
  if (regs[10] != null) set('batteryChargePowerW', regs[10], 'high');
  if (regs[11] != null) set('batteryDischargePowerW', regs[11], 'high');

  if (regs[7] != null) set('pv1PowerW', regs[7], 'high');
  if (regs[8] != null) set('pv2PowerW', regs[8], 'high');
  if (regs[9] != null) set('pv3PowerW', regs[9], 'high');
  // reg1-3 PV string voltages: the source's own register table flags reg2's label as
  // self-contradictory ("Listed as String 1 but key implies PV string 2") - kept diagnostic-only.
  if (regs[1] != null) set('pv1VoltageV', regs[1] / 10, 'medium');
  if (regs[2] != null) set('pv2VoltageV', regs[2] / 10, 'medium');
  if (regs[3] != null) set('pv3VoltageV', regs[3] / 10, 'medium');

  const pvToday = [regs[28], regs[29], regs[30]].filter((v) => v != null);
  if (pvToday.length) set('pvEnergyTodayKwh', pvToday.reduce((s, v) => s + v, 0) / 10, 'high');
  const pvTotal = [u32(regs, 40, 41), u32(regs, 42, 43), u32(regs, 44, 45)].filter((v) => v != null);
  if (pvTotal.length) set('pvEnergyTotalKwh', pvTotal.reduce((s, v) => s + v, 0) / 10, 'high');

  // No dedicated whole-home load-power register in the source's register list - EPS (backup/
  // off-grid) active power is the nearest match, so this is flagged lower confidence than
  // Deye/Sunsynk's directly-labeled load-power register.
  if (regs[24] != null) set('loadPowerW', toSigned16(regs[24]), 'medium');

  if (regs[27] != null) set('gridImportTodayKwh', undefined, 'n/a'); // no separate daily-import register found distinct from reg37 below; placeholder removed next line
  delete out.gridImportTodayKwh; delete out.confidence.gridImportTodayKwh;
  if (regs[37] != null) set('gridImportTodayKwh', regs[37] / 10, 'high');
  if (regs[36] != null) set('gridExportTodayKwh', regs[36] / 10, 'high');
  const gridImportTotal = u32(regs, 58, 59);
  if (gridImportTotal != null) set('gridImportTotalKwh', gridImportTotal / 10, 'high');
  const gridExportTotal = u32(regs, 56, 57);
  if (gridExportTotal != null) set('gridExportTotalKwh', gridExportTotal / 10, 'high');
  // reg27 is named p_to_user in the source but described as "Power from grid" (import) - the
  // description is trusted over the confusing name, which the source itself seemed unsure of.
  if (regs[27] != null) set('gridImportPowerW', regs[27], 'medium');
  if (regs[26] != null) set('gridExportPowerW', regs[26], 'medium');

  if (regs[33] != null) set('batteryChargeTodayKwh', regs[33] / 10, 'high');
  if (regs[34] != null) set('batteryDischargeTodayKwh', regs[34] / 10, 'high');
  const chargeTotal = u32(regs, 50, 51);
  if (chargeTotal != null) set('batteryChargeTotalKwh', chargeTotal / 10, 'high');
  const dischargeTotal = u32(regs, 52, 53);
  if (dischargeTotal != null) set('batteryDischargeTotalKwh', dischargeTotal / 10, 'high');

  const faultRegs = [regs[60], regs[61], regs[62], regs[63]].filter((v) => v != null);
  out.warningRaw = [];
  out.faultRaw = faultRegs;
  out.hasActiveWarningOrFault = faultRegs.some((v) => v);
  out.confidence.faultWords = 'medium';

  return out;
}

// ===================== Deye/Sunsynk: Deye Cloud (developer.deyecloud.com) =====================
// For a logger with no local connection at all - no Link1/Link2, nothing listening on any port,
// which is exactly what makes WiFi/Bluetooth polling impossible no matter how the IP/port/serial
// are set - this talks to Deye's own cloud OpenAPI instead of the dongle directly. Needs its own
// AppID/AppSecret (free self-service signup at developer.deyecloud.com, NOT the older, slower
// email-and-wait process the classic Solarman Business API needs) plus the Deye Cloud account
// email/password, entered in Settings.
//
// Honesty note on exact endpoint paths/response field names below: Deye doesn't publish a
// machine-readable spec this app could fetch and verify against ahead of time, and there is no
// way to test this against a real account from here - no credentials, no network path to Deye's
// servers that isn't this exact same code. The base URL and auth flow (POST appId/appSecret/
// email/SHA256-hashed-password for a bearer token, POST the bearer token for device data) are
// corroborated by two independent sources - a third-party client built against Deye's own
// developer guide, and Solarman's own sibling OpenAPI that DeyeCloud is built on top of - so that
// part is on reasonably solid ground. The exact named fields a "latest data" response contains
// for a given device are NOT verified the same way, so rather than risk mislabelling a number on
// the dashboard, anything decodeSolarmanCloudData doesn't recognise is kept and shown as-is
// (cloudRawUnmapped) instead of silently dropped - the first real test shows the real field
// names, and the mapping gets corrected from that, not guessed at twice.

function deyeCloudBaseUrl(region) {
  return `https://${(region || 'eu1').trim()}-developer.deyecloud.com/v1.0`;
}

function sha256Hex(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

// Low-level POST helper - always resolves to {ok, status, body} rather than throwing, so a caller
// can surface Deye's own {code, msg} error body verbatim instead of a generic "request failed".
async function deyeCloudPost(cfg, path, body, { withToken } = {}) {
  const cloud = cfg.cloud || {};
  const url = `${deyeCloudBaseUrl(cloud.region)}${path}?appId=${encodeURIComponent(cloud.appId || '')}&language=en`;
  const headers = { 'Content-Type': 'application/json' };
  if (withToken) {
    if (!cloud.token || !cloud.token.accessToken) return { ok: false, status: 0, body: { msg: 'Not logged in to Deye Cloud yet.' } };
    headers.Authorization = `bearer ${cloud.token.accessToken}`;
  }
  try {
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body || {}) });
    let parsed = null;
    try { parsed = await r.json(); } catch (e) { /* non-JSON body - parsed stays null, handled below */ }
    return { ok: r.ok && !!parsed && parsed.success !== false, status: r.status, body: parsed };
  } catch (e) {
    return { ok: false, status: 0, body: { msg: `Connection error reaching Deye Cloud: ${e.message}` } };
  }
}

function deyeCloudTokenIsValid(token) {
  if (!token || !token.accessToken || !token.obtainedAt || !token.expiresIn) return false;
  return Date.now() < token.obtainedAt + token.expiresIn * 1000 - 60 * 1000; // renew a minute early
}

async function deyeCloudLogin(brand, cfg) {
  const cloud = cfg.cloud || {};
  if (!cloud.appId || !cloud.appSecret) return { error: 'Set the Deye Cloud AppID and AppSecret first (from developer.deyecloud.com).' };
  if (!cloud.email || !cloud.password) return { error: 'Set the Deye Cloud account email and password first.' };
  const result = await deyeCloudPost(cfg, '/account/token', {
    appSecret: cloud.appSecret,
    email: cloud.email,
    password: sha256Hex(cloud.password),
  });
  if (!result.ok || !result.body || !result.body.access_token) {
    const msg = (result.body && (result.body.msg || result.body.message)) || `HTTP ${result.status}`;
    return { error: `Deye Cloud login failed: ${msg}` };
  }
  const token = {
    accessToken: result.body.access_token,
    refreshToken: result.body.refresh_token || null,
    obtainedAt: Date.now(),
    expiresIn: Number(result.body.expires_in) || 3600,
  };
  // Persist straight away - a token earned here is useless if lost the moment the process
  // restarts before the next poll gets around to saving it some other way.
  const freshCfg = loadInverterConfig(brand);
  freshCfg.cloud = { ...freshCfg.cloud, token };
  saveInverterConfig(brand, freshCfg);
  return { token };
}

async function deyeCloudEnsureToken(brand, cfg) {
  if (deyeCloudTokenIsValid(cfg.cloud && cfg.cloud.token)) return { ok: true };
  const result = await deyeCloudLogin(brand, cfg);
  return result.error ? { ok: false, error: result.error } : { ok: true };
}

// The actual "what is this device reporting right now" call. deviceSn defaults to the logger
// serial already on file (every other connection method here already asks for that), but can be
// overridden in Settings if Deye Cloud has this device registered under something else.
async function deyeCloudFetchLatest(brand, cfg) {
  const ensured = await deyeCloudEnsureToken(brand, cfg);
  if (!ensured.ok) return { error: ensured.error };
  let liveCfg = loadInverterConfig(brand); // reload - deyeCloudEnsureToken may have just saved a fresh token
  const deviceSn = ((liveCfg.cloud && liveCfg.cloud.deviceSn) || liveCfg.loggerSerial || '').trim();
  if (!deviceSn) return { error: 'Set a device serial number (or the logger serial) to query first.' };
  let result = await deyeCloudPost(liveCfg, '/device/latest', { deviceSn: [deviceSn] }, { withToken: true });
  // A token that's expired early or been revoked server-side shows up as an auth error on the
  // data call itself, not just at login - one forced re-login and retry before giving up, same
  // spirit as the retry-once-on-transient-failure logic used for the local connection methods.
  if (!result.ok && result.body && /invalid token|auth/i.test(String(result.body.msg || ''))) {
    const relogin = await deyeCloudLogin(brand, liveCfg);
    if (!relogin.error) {
      liveCfg = loadInverterConfig(brand);
      result = await deyeCloudPost(liveCfg, '/device/latest', { deviceSn: [deviceSn] }, { withToken: true });
    }
  }
  if (!result.ok) {
    const msg = (result.body && (result.body.msg || result.body.message)) || `HTTP ${result.status}`;
    return { error: `Deye Cloud data request failed: ${msg}` };
  }
  const list = (result.body && (result.body.deviceLatestList || result.body.dataList || result.body.data)) || [];
  const entry = Array.isArray(list) ? (list.find((d) => String(d.deviceSn) === deviceSn) || list[0]) : list;
  const dataList = (entry && (entry.dataList || entry.data)) || [];
  if (!dataList.length) return { error: 'Deye Cloud returned no data for this device serial - double-check it matches what Deye Cloud itself shows for this logger.' };
  return { dataList, collectionTime: entry && (entry.collectionTime || entry.lastUpdateTime) };
}

// Best-effort mapping from commonly-documented Solarman/Deye cloud data keys to this app's own
// decoded field names - see the honesty note at the top of this section. Anything unrecognised is
// kept, not dropped, in cloudRawUnmapped.
function decodeSolarmanCloudData(dataList) {
  const out = { confidence: {}, warningRaw: [], faultRaw: [], hasActiveWarningOrFault: false };
  const byKey = new Map((dataList || []).map((d) => [String(d.key), d]));
  const mapped = new Set();
  const num = (key) => {
    const d = byKey.get(key);
    if (!d || d.value == null || d.value === '') return null;
    const n = Number(d.value);
    return Number.isFinite(n) ? n : null;
  };
  const take = (key, field) => {
    const v = num(key);
    if (v == null) return;
    out[field] = v;
    out.confidence[field] = 'medium'; // unverified field-name mapping - see honesty note above
    mapped.add(key);
  };
  take('SOC', 'batterySocPct');
  take('Pow_I1', 'pv1PowerW');
  take('Pow_I2', 'pv2PowerW');
  take('Pow_I3', 'pv3PowerW');
  take('Pow_Load', 'loadPowerW');
  take('ConsumptionPower', 'loadPowerW'); // seen under either name depending on device/firmware
  take('Pow_Grid', 'gridImportPowerW');
  take('BatteryPower', 'batteryPowerW');
  out.cloudRawUnmapped = (dataList || []).filter((d) => !mapped.has(String(d.key)));
  return out;
}

// ===================== Deye: Link2-native register map =====================
// SOLARMAN_REGISTER_RANGES/decodeSolarmanRegisters above is the Solarman-V5/WiFi-virtual address
// space (514-690) - built for that transport and reused, incorrectly, for Link2 too (see the
// comment above pollLink2Raw). Live testing against a real SUN-...-SG02LP1-EU-AM3-AU unit over
// Link2 (six ground-truth readings taken as the sun went down, each matched against a fresh
// register scan within seconds) found that block is entirely wrong for Link2 on this model: every
// address in it is either flat 0 or a static repeating filler value (confirmed by re-polling hours
// apart in full daylight), while the REAL live PV telemetry sits in a completely different, much
// lower address range that isn't in SOLARMAN_REGISTER_RANGES at all.
//
// This map below is empirically confirmed: addresses 96, 108, 109, 110, 111, 112, 84, 85 and 150
// were each checked against three separate live readings taken 13-21 minutes apart as real PV
// power dropped from ~230W to ~0W at dusk, and matched within the margin explained by the few
// seconds/minutes of lag between reading the inverter's own screen and running the next register
// scan (voltage and current keep drifting in that gap - confirmed separately by re-polling twice a
// few seconds apart and seeing the same small jitter the inverter's own display showed). It also
// matches, address-for-address, an independently community-sourced map for "the new Deye logger"
// firmware (home-assistant community forum, ESPHome thread) for addresses 96/108/109/110/111/112 -
// two unrelated methods landing on the same addresses is strong independent confirmation.
// Crucially, that same community source confirms PV1/PV2 power are NOT separate registers on this
// firmware at all - the inverter's own display computes them as voltage x current - which is
// exactly why no register anywhere in the reachable address space (0-874; 875+ times out) ever
// matched "power" under any transform however hard this was searched for.
//
// Battery fields (addresses 182/183/184/191/238) are carried over from this same investigation but
// were only confirmed against ONE photographed reading, not re-tested across multiple times the
// way PV/grid/load were above - kept as 'medium' confidence rather than 'high' until double-checked
// the same rigorous way. PV3 has no confirmed address (Jon's unit's 3rd string reads ~5-7V/~0A
// unconnected anyway) and is deliberately left out rather than guessed.
function decodeLink2Registers(regs) {
  const out = { confidence: {} };
  const set = (key, value, conf) => { out[key] = value; out.confidence[key] = conf; };

  if (regs[109] != null) set('pv1VoltageV', regs[109] / 10, 'high');
  if (regs[110] != null) set('pv1CurrentA', regs[110] / 10, 'high');
  if (regs[111] != null) set('pv2VoltageV', regs[111] / 10, 'high');
  if (regs[112] != null) set('pv2CurrentA', regs[112] / 10, 'high');
  // Not separate registers on this firmware (confirmed by the community source above as well as
  // this add-on's own exhaustive search of every reachable address) - the inverter's own display
  // computes these as V x I, so this does the same rather than reporting a register that isn't there.
  if (out.pv1VoltageV != null && out.pv1CurrentA != null) set('pv1PowerW', Math.round(out.pv1VoltageV * out.pv1CurrentA), 'high (computed V x I)');
  if (out.pv2VoltageV != null && out.pv2CurrentA != null) set('pv2PowerW', Math.round(out.pv2VoltageV * out.pv2CurrentA), 'high (computed V x I)');

  // Battery and grid energy counters (0.1 kWh), from the standard Deye single-phase map and
  // checked against a live SG02LP1 unit: today's charge + load roughly equals today's PV +
  // import + discharge. These feed the Home Assistant Energy dashboard.
  if (regs[70] != null) set('batteryChargeTodayKwh', regs[70] / 10, 'high');
  if (regs[71] != null) set('batteryDischargeTodayKwh', regs[71] / 10, 'high');
  const chargeTotal = u32(regs, 72, 73);
  if (chargeTotal != null) set('batteryChargeTotalKwh', chargeTotal / 10, 'high');
  const dischargeTotal = u32(regs, 74, 75);
  if (dischargeTotal != null) set('batteryDischargeTotalKwh', dischargeTotal / 10, 'high');
  if (regs[76] != null) set('gridImportTodayKwh', regs[76] / 10, 'high');
  if (regs[77] != null) set('gridExportTodayKwh', regs[77] / 10, 'high');
  const gridImportTotal = u32(regs, 78, 80); // 79 is grid frequency, so the two words are not adjacent
  if (gridImportTotal != null) set('gridImportTotalKwh', gridImportTotal / 10, 'high');
  const gridExportTotal = u32(regs, 81, 82);
  if (gridExportTotal != null) set('gridExportTotalKwh', gridExportTotal / 10, 'high');

  if (regs[108] != null) set('pvEnergyTodayKwh', regs[108] / 10, 'high');
  if (regs[96] != null) set('pvEnergyTotalKwh', regs[96] / 10, 'high');

  if (regs[84] != null) set('loadEnergyTodayKwh', regs[84] / 10, 'high');
  if (regs[85] != null) set('loadEnergyTotalKwh', regs[85] / 10, 'high');

  // Total Load Power (0x00B0/176, community source) x10 - confirmed this way via a 4-way
  // energy-balance cross-check at night with PV at 0: battery V x I computed 255W discharge,
  // this register's raw 23 x10 = 230W load, and Total/Inverter Power (173/175, raw 236, x1)
  // sitting in between - 255W in, 230W to the load, ~25W (~10%) gap that's exactly the kind of
  // inverter conversion loss you'd expect. Raw x1 (23W) was also checked and rejected - far too
  // low for a real house, and it breaks that balance rather than fitting it. This is the field
  // the frontend's "Home" box has been ready to show all along (liveData.loadPower) - Link2 just
  // never populated it until now.
  if (regs[176] != null) set('loadPowerW', regs[176] * 10, 'high (energy-balance cross-check)');

  if (regs[150] != null) set('gridVoltageV', regs[150] / 10, 'high');
  // This is the inverter's OWN internal "Grid Tie Power" reading (0x00A9/169) - confirmed against
  // Jon's own inverter screen, which independently showed "Grid Tie Power: 0W" in every photo he
  // sent, matching this register's own always-0 reading exactly. IMPORTANT: this is NOT the same
  // thing as an externally-wired CT clamp on the grid intake - Deye's own cloud export (a report
  // Jon shared) lists "Internal power" and "External CT Power" as two independently-varying
  // columns, so a physical CT clamp reads a genuinely different signal than this register. No
  // Link2 address for the external-CT reading has been found/confirmed yet - see CHANGELOG.
  if (regs[169] != null) set('gridTiePowerW', regs[169], 'medium');

  // Battery voltage/current (183/191) and SOC/temp (184/182) are now confirmed at TWO separate
  // real-world points, not just one: the first photo (52.40V, 10.3A -> 539W) and a live check
  // where Jon read ~260W directly off the inverter's own screen while this add-on's V x I came to
  // 256W - both times the computed figure landed on the real one. Register 238 ("battery power")
  // was the one actually tested and found wrong the second time: it reported 440W against that
  // same confirmed ~260W, a 72% miss, even though voltage/current/SOC/temp all still checked out.
  // So - exactly like PV power above - battery power is computed as V x I here instead of trusted
  // from its own register; 238 isn't read at all any more. Current is read signed (toSigned16),
  // since charge vs discharge direction has to come from somewhere and a plain magnitude-only
  // register can't carry it - matches the existing applyBatterySign() calibration flow below,
  // unchanged from the Solarman/WiFi path, so Jon's existing sign calibration (if any) carries
  // over rather than needing to be redone for Link2.
  if (regs[184] != null) set('batterySocPct', regs[184], 'medium');
  if (regs[182] != null) set('batteryTempC', (regs[182] - 1000) / 10, 'medium');
  if (regs[183] != null) set('batteryVoltageV', regs[183] / 100, 'high');
  if (regs[191] != null) set('batteryCurrentA', toSigned16(regs[191]) / 10, 'high');
  if (out.batteryVoltageV != null && out.batteryCurrentA != null) set('batteryPowerRawW', Math.round(out.batteryVoltageV * out.batteryCurrentA), 'high (computed V x I)');

  return out;
}

// ===================== Brand-dispatching wrappers (used by the rest of the app) =====================

async function pollInverterRaw(brand, cfg) {
  if (!SOLARMAN_BRANDS.includes(brand)) return pollLuxpowerRaw(cfg);
  if (cfg.connectionMethod === 'bluetooth') return pollBleRaw(brand, cfg);
  if (cfg.connectionMethod === 'link2') return pollLink2Raw(cfg);
  return pollSolarmanRaw(cfg);
}
function decodeInverterRegisters(brand, regs, cfg) {
  if (!SOLARMAN_BRANDS.includes(brand)) return decodeLuxpowerRegisters(regs);
  if (cfg && cfg.connectionMethod === 'link2') return decodeLink2Registers(regs);
  return decodeSolarmanRegisters(regs);
}
function applyInverterCalibration(brand, decoded, cfg) {
  return SOLARMAN_BRANDS.includes(brand) ? applyBatterySign(decoded, cfg.batteryPowerSign) : decoded;
}

// The one function both the poll loop and "Test connection" call - Deye Cloud doesn't produce
// "raw registers" the way WiFi/Bluetooth do, so it's handled as a separate branch entirely rather
// than forced through pollInverterRaw/decodeInverterRegisters. `raw` is whichever "show your
// working" value fits the method: the actual register words for WiFi/Bluetooth, or Deye Cloud's
// own named data list for cloud (so a wiring/scaling problem is visible locally, and a field-
// mapping problem is visible for cloud - same spirit, different shape of evidence).
async function pollAndDecodeInverter(brand, cfg) {
  if (SOLARMAN_BRANDS.includes(brand) && cfg.connectionMethod === 'cloud') {
    const cloudResult = await deyeCloudFetchLatest(brand, cfg);
    if (cloudResult.error) return { error: cloudResult.error };
    const decoded = applyInverterCalibration(brand, decodeSolarmanCloudData(cloudResult.dataList), cfg);
    decoded.cloudCollectionTime = cloudResult.collectionTime || null;
    return { decoded, raw: cloudResult.dataList };
  }
  const raw = await pollInverterRaw(brand, cfg);
  if (raw.error) return raw;
  const decoded = applyInverterCalibration(brand, decodeInverterRegisters(brand, raw.registers, cfg), cfg);
  return { decoded, raw: raw.registers, failedRange: raw.failedRange };
}

let lastInverterSnapshot = { fetched: null, decoded: null, error: null };

// ===================== LAN auto-discovery (recovers from DHCP IP changes) =====================
// A dongle's IP can drift if the router reassigns it - a DHCP lease renewal, a router reboot, a
// router replacement - and until now a change like that silently broke polling until someone
// noticed and re-typed the IP by hand. This scans the local network for a device that answers
// the SAME protocol handshake as the real dongle, using the SAME serial number already on file,
// and - if it finds one at a different address - updates the stored IP automatically. A manual
// "Rediscover now" button in Settings calls the exact same function on demand.
//
// The scan is anchored to the LAST KNOWN IP rather than to this container's own network
// interface. This add-on doesn't run with host networking (see config.yaml), so this container
// sits on Home Assistant's internal supervisor bridge, not the LAN the dongle lives on - even
// though outbound connections to the LAN already work today (that's how every existing poll
// reaches the dongle, and how the probe below reaches scan candidates). Asking the container for
// "my own subnet" would report the wrong network entirely. A DHCP lease renewal changes the host
// part of an address, never the network part (the DHCP server itself is scoped to one subnet),
// so scanning the /24 around the last known IP is the correct, verifiable assumption for the
// overwhelming majority of home routers - rather than guessing at an unverified UDP discovery
// broadcast format for the dongle itself.

function ipToInt(ip) {
  const p = ip.split('.').map(Number);
  return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
}
function intToIp(n) {
  return [(n >>> 24) & 0xFF, (n >>> 16) & 0xFF, (n >>> 8) & 0xFF, n & 0xFF].join('.');
}
function subnetHostsAround(ipAddress, prefixLen = 24) {
  const ipInt = ipToInt(ipAddress);
  const maskInt = prefixLen === 0 ? 0 : (0xFFFFFFFF << (32 - prefixLen)) >>> 0;
  const networkInt = (ipInt & maskInt) >>> 0;
  const hostCount = Math.pow(2, 32 - prefixLen);
  const hosts = [];
  for (let i = 1; i < hostCount - 1; i++) hosts.push(intToIp((networkInt + i) >>> 0)); // skip network/broadcast addresses
  return hosts;
}

function tcpPortOpen(ip, port, timeoutMs = 350) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { socket.destroy(); } catch (e) {}
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => finish(false));
    socket.on('error', () => finish(false));
    socket.connect(port, ip, () => finish(true));
  });
}

async function findOpenPortHosts(hosts, port, concurrency = 40) {
  const open = [];
  for (let i = 0; i < hosts.length; i += concurrency) {
    const batch = hosts.slice(i, i + concurrency);
    const results = await Promise.all(batch.map((ip) => tcpPortOpen(ip, port).then((ok) => (ok ? ip : null))));
    for (const ip of results) if (ip) open.push(ip);
  }
  return open;
}

function defaultInverterPort(brand) {
  return brand === 'luxpower' ? LUXPOWER_PORT : 8899;
}

// Proof of a match is a clean protocol response using the ALREADY-CONFIGURED serial number - not
// just "something is listening on this port". Only the real dongle (or one sharing that exact
// serial, which would be a separate configuration problem either way) answers coherently, since
// the serial is embedded in the request itself for both protocols. Reuses the same reader
// functions and register addresses already verified for normal polling, just for a single
// register with a short timeout. Takes an explicit port (not just cfg.port) so the same helper
// can probe "same IP, different port" as well as "different IP, same port".
async function confirmInverterAt(brand, cfg, candidateIp, candidatePort) {
  const probeCfg = { ...cfg, ip: candidateIp, port: candidatePort };
  const result = SOLARMAN_BRANDS.includes(brand)
    ? await readSolarmanRegisters(probeCfg, SOLARMAN_REGISTER_RANGES[0].start, 1, 2500)
    : await readLuxpowerRegisters(probeCfg, LUXPOWER_DEVICE_FUNCTION.READ_INPUT, LUXPOWER_REGISTER_RANGES[0].start, 1, 2500);
  // Keep the underlying error, not just a yes/no - a failed candidate's error text is the only clue
  // we have for telling "this is probably the real dongle, just rejecting a request addressed to a
  // different serial" apart from "this is clearly some other kind of device entirely" (see
  // describeProbeMismatch below).
  return { ok: !result.error, error: result.error || null };
}

// Turns a failed confirmInverterAt probe's raw error into a plain-English guess at WHAT answered,
// for a candidate that had the port open but didn't check out. Grounded only in error shapes this
// codebase's own parsers actually produce (parseSolarmanV5Response / parseModbusReadResponse /
// readLuxpowerRegisters) - never a guess about the remote device beyond what that text supports.
function describeProbeMismatch(error) {
  const msg = error || '';
  if (/Unexpected response start|missing expected end byte|Unexpected control code|Unexpected Modbus function code/i.test(msg)) {
    return "responded, but not with this protocol at all - likely a different kind of device, not the dongle";
  }
  if (/Modbus exception/i.test(msg)) {
    return 'responded as a Modbus device but rejected the read - could be a dongle with a different slave ID, worth checking by hand';
  }
  if (/Timed out/i.test(msg)) {
    return "connected but never replied - consistent with a Solarman logger silently ignoring a request addressed to a different serial number";
  }
  if (/Connection closed|ECONNRESET/i.test(msg)) {
    return "connected, then closed without replying - consistent with a Solarman logger rejecting a request addressed to a different serial number";
  }
  return msg || 'did not respond in a recognizable way';
}

async function discoverInverterOnLan(brand, cfg) {
  if (!cfg.ip) return { found: false, reason: 'No previously-known IP to scan around - set up the connection manually once first.' };
  const defaultPort = defaultInverterPort(brand);
  const configuredPort = cfg.port || defaultPort;
  // Almost every Solarman-protocol logger (and this app's own LuxPower default) answers on one
  // fixed, well-known port - a configured port that's been changed away from that default is a
  // common, easy-to-make mistake (the field here picks which port THIS APP dials out to, not a
  // setting on the dongle itself). So alongside the real "did the IP change" scan below, also try
  // the brand's normal default port if the configured one differs from it.
  const portsToTry = configuredPort === defaultPort ? [configuredPort] : [configuredPort, defaultPort];

  // Cheapest possible check first: is the dongle still at the EXACT same IP, just answering on a
  // different port than what's configured? Far cheaper than a subnet scan, and the single most
  // likely explanation when the IP itself hasn't actually changed. Also re-probes the configured
  // port itself here (even though a failing Test connection already told us it doesn't work) so
  // that a final failure report can say something concrete about the configured IP itself, not
  // just about the rest of the subnet.
  const sameIpAttempts = [];
  for (const port of portsToTry) {
    const probe = await confirmInverterAt(brand, cfg, cfg.ip, port);
    if (probe.ok) return port === configuredPort ? { found: true, ip: cfg.ip } : { found: true, ip: cfg.ip, port, portChanged: true };
    sameIpAttempts.push({ ip: cfg.ip, port, error: probe.error });
  }

  const candidates = subnetHostsAround(cfg.ip, 24).filter((ip) => ip !== cfg.ip);
  const triedSummaries = [];
  const unmatched = [];
  for (const port of portsToTry) {
    const openHosts = await findOpenPortHosts(candidates, port);
    for (const ip of openHosts) {
      const probe = await confirmInverterAt(brand, cfg, ip, port);
      if (probe.ok) {
        return { found: true, ip, ...(port !== configuredPort ? { port, portChanged: true } : {}) };
      }
      unmatched.push({ ip, port, error: probe.error });
    }
    triedSummaries.push(openHosts.length ? `${openHosts.length} device(s) answer on port ${port}` : `nothing answers on port ${port}`);
  }
  const subnetLabel = `${cfg.ip.split('.').slice(0, 3).join('.')}.0/24`;
  // Surface exactly which IP(s) had the port open but didn't check out, plus a plain-English guess
  // at why - rather than collapsing it all down to a bare count, which leaves no way to actually
  // go investigate. These are real, actionable leads: the open port means SOMETHING is there.
  const candidatesOut = [...sameIpAttempts, ...unmatched].map((c) => ({
    ip: c.ip,
    port: c.port,
    hint: describeProbeMismatch(c.error),
  }));
  const atConfiguredIp = sameIpAttempts.map((a) => `port ${a.port} (${describeProbeMismatch(a.error)})`).join(', ');
  const elsewhere = unmatched.map((u) => `${u.ip}:${u.port} - ${describeProbeMismatch(u.error)}`).join('; ');
  return {
    found: false,
    reason: [
      `Scanned ${subnetLabel} - ${triedSummaries.join('; ')} - but none matched this dongle's serial number.`,
      `At ${cfg.ip} itself: ${atConfiguredIp}.`,
      elsewhere ? `Other device(s) worth checking by hand: ${elsewhere}.` : '',
    ].filter(Boolean).join(' '),
    unmatchedCandidates: candidatesOut,
  };
}

// A quick, targeted follow-up specifically for a refused WiFi connection - rather than just
// suggesting "maybe it's the port" in the abstract, actually try the brand's normal default port
// against this same IP and say definitively whether that guess is right. Only called from
// test-connection (a single manual click, where a couple of extra seconds for a more useful
// answer is a good trade), never from the regular background poll.
async function probeAlternatePort(brand, cfg, altPort) {
  const openNow = await tcpPortOpen(cfg.ip, altPort, 1500);
  if (!openNow) return { port: altPort, open: false };
  const probe = await confirmInverterAt(brand, cfg, cfg.ip, altPort);
  return { port: altPort, open: true, respondsCorrectly: probe.ok };
}

// Turns a raw socket/protocol error string into a short, plain-English cause plus a few concrete
// things to check - so a failed "Test connection" isn't just a dead end. `transient: true` marks
// error classes worth one quick silent retry before giving up (a single dropped packet or a brief
// WiFi hiccup can look identical to a real problem), as opposed to a deterministic failure (wrong
// port, wrong IP) that a retry can't fix and would just make the person wait longer to be told.
function classifyConnectionError(message, brand, connectionMethod) {
  const m = message || '';
  const isSolarman = SOLARMAN_BRANDS.includes(brand);
  if (/ECONNREFUSED/.test(m)) {
    return {
      code: 'ECONNREFUSED',
      transient: false,
      suggestions: [
        connectionMethod === 'link2'
          ? "Link2 almost always runs on one fixed port, 502, set in the logger's own Network Settings page - the port set here is just what this app dials out to, so it needs to match. Also double-check Link2 is actually switched on there, not just Link1/WiFi."
          : isSolarman
          ? 'Deye/Sunsynk WiFi loggers almost always run this service on one fixed port, 8899 - the port set here is what this app dials out to, not a setting on the dongle itself, so it needs to match whatever the dongle actually listens on. If this was changed away from 8899 to work around something else, try changing it back.'
          : "Double-check the port matches what this device's own network settings say it listens on.",
        "If an older Power Dashboard/Solar add-on (or any other integration) is also still polling this exact same physical dongle over WiFi right now, some of these loggers only accept one connection at a time - that can look exactly like this.",
        connectionMethod === 'link2'
          ? 'Confirm the IP is still correct - Rediscovery isn\'t available for Link2 itself, but switching to WiFi temporarily and using "Rediscover now" there will find it (same dongle, same IP), then you can switch back to Link2.'
          : 'Confirm the IP is still correct - "Rediscover now" below will re-scan for it (and will also try the default port automatically if this one keeps failing).',
      ],
    };
  }
  if (/ETIMEDOUT|^Timed out after/.test(m)) {
    return {
      code: 'ETIMEDOUT',
      transient: true,
      suggestions: [
        'Check the dongle has power and its WiFi/link LED is lit.',
        'Check Home Assistant and the dongle can actually reach each other on the network - a guest WiFi, client isolation, or a VLAN between them would cause exactly this.',
        connectionMethod === 'link2'
          ? 'If its IP changed: Rediscovery isn\'t available for Link2 itself, but switching to WiFi temporarily and using "Rediscover now" there will find it (same dongle, same IP), then switch back to Link2.'
          : 'Try "Rediscover now" in case its IP changed.',
      ],
    };
  }
  if (/EHOSTUNREACH|ENETUNREACH/.test(m)) {
    return {
      code: 'EHOSTUNREACH',
      transient: false,
      suggestions: ["There's no network route to that address at all from here - check the IP is on a network Home Assistant can actually reach (not a different VLAN/subnet)."],
    };
  }
  if (/ECONNRESET|Connection closed by/.test(m)) {
    return {
      code: 'ECONNRESET',
      transient: true,
      suggestions: [
        'Double-check the logger serial number (and Modbus slave ID, under Advanced) against the sticker on the dongle - a mismatch makes some of these loggers accept the connection and then drop it rather than reply.',
        'Some of these loggers only accept one connection at a time - if another add-on or integration is also polling this same dongle right now, that can look exactly like this.',
      ],
    };
  }
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) {
    return { code: 'ENOTFOUND', transient: false, suggestions: ["Enter the dongle's numeric IP address (e.g. 192.168.1.50) rather than a hostname."] };
  }
  if (/Modbus exception/.test(m)) {
    return { code: 'MODBUS_EXCEPTION', transient: false, suggestions: ['Double-check the Modbus slave ID, under Advanced.'] };
  }
  if (/truncated|Unexpected Modbus function code/.test(m)) {
    return {
      code: 'MODBUS_MALFORMED',
      transient: true,
      suggestions: ['Got a reply, but not in the expected shape - this can happen if something else talked to the dongle at the same moment. Worth trying again.'],
    };
  }
  return { code: null, transient: false, suggestions: [] };
}

// Tracks consecutive poll failures per brand so auto-rediscovery only kicks in after a real,
// sustained outage (not one dropped packet) and doesn't hammer the network - a cooldown limits it
// to once every 5 minutes per brand on top of the failure threshold.
const inverterConnectionHealth = {};
function getConnectionHealth(brand) {
  return inverterConnectionHealth[brand] || (inverterConnectionHealth[brand] = {
    consecutiveFailures: 0, lastDiscoveryAttempt: 0, lastDiscoveryResult: null, discovering: false,
  });
}
async function maybeAutoRediscover(brand, cfg) {
  if (cfg.connectionMethod === 'bluetooth' || cfg.connectionMethod === 'cloud' || cfg.connectionMethod === 'link2') return; // WiFi-only concept - see the discover endpoint above
  const health = getConnectionHealth(brand);
  health.consecutiveFailures++;
  const FAILURE_THRESHOLD = 3;
  const COOLDOWN_MS = 5 * 60 * 1000;
  if (health.discovering) return;
  if (health.consecutiveFailures < FAILURE_THRESHOLD) return;
  if (Date.now() - health.lastDiscoveryAttempt < COOLDOWN_MS) return;
  health.discovering = true;
  health.lastDiscoveryAttempt = Date.now();
  try {
    console.log(`Inverter (${brand}) failed to connect ${health.consecutiveFailures} times in a row at ${cfg.ip} - scanning the local network for it.`);
    const result = await discoverInverterOnLan(brand, cfg);
    health.lastDiscoveryResult = { ...result, at: new Date().toISOString(), previousIp: cfg.ip };
    const ipChanged = result.found && result.ip !== cfg.ip;
    const portChanged = result.found && !!result.portChanged && result.port !== cfg.port;
    if (ipChanged || portChanged) {
      console.log(
        `Inverter (${brand}) found at ${result.ip}${portChanged ? `:${result.port}` : ''} (was ${cfg.ip}:${cfg.port}) - updating the stored connection.`
      );
      saveInverterConfig(brand, { ...cfg, ip: result.ip, ...(portChanged ? { port: result.port } : {}) });
      health.consecutiveFailures = 0;
    }
  } finally {
    health.discovering = false;
  }
}
function markInverterHealthy(brand) {
  const health = inverterConnectionHealth[brand];
  if (health) health.consecutiveFailures = 0;
}

app.get('/api/inverter/brand', (req, res) => {
  res.json({ activeBrand: loadAllInverterConfig().activeBrand });
});
app.post('/api/inverter/brand', (req, res) => {
  const { brand } = req.body || {};
  if (!INVERTER_BRANDS.includes(brand)) return res.status(400).json({ error: `brand must be one of ${INVERTER_BRANDS.join(', ')}` });
  const store = loadAllInverterConfig();
  store.activeBrand = brand;
  saveAllInverterConfig(store);
  res.json({ activeBrand: brand });
});

app.get('/api/inverter/config/:brand', (req, res) => {
  const { brand } = req.params;
  if (!INVERTER_BRANDS.includes(brand)) return res.status(400).json({ error: `brand must be one of ${INVERTER_BRANDS.join(', ')}` });
  // Password/appSecret/token are the only secrets stored for any brand (cloud-connected
  // Deye/Sunsynk only) - redacted before this ever reaches the UI. Everything else (LAN IP,
  // dongle/inverter serials) is still fine to hand back as-is.
  res.json(redactInverterConfig(loadInverterConfig(brand)));
});
app.post('/api/inverter/config/:brand', (req, res) => {
  const { brand } = req.params;
  if (!INVERTER_BRANDS.includes(brand)) return res.status(400).json({ error: `brand must be one of ${INVERTER_BRANDS.join(', ')}` });
  const cfg = loadInverterConfig(brand);
  const body = req.body || {};
  if (body.ip !== undefined) cfg.ip = String(body.ip).trim();
  if (body.port !== undefined) cfg.port = Number(body.port) || (brand === 'luxpower' ? LUXPOWER_PORT : 8899);
  if (SOLARMAN_BRANDS.includes(brand)) {
    if (body.loggerSerial !== undefined) cfg.loggerSerial = String(body.loggerSerial).trim();
    if (body.slaveId !== undefined) cfg.slaveId = Number(body.slaveId) || 1;
    if (body.connectionMethod !== undefined) {
      if (!['wifi', 'bluetooth', 'cloud', 'link2'].includes(body.connectionMethod)) {
        return res.status(400).json({ error: "connectionMethod must be 'wifi', 'bluetooth', 'cloud', or 'link2'" });
      }
      // Switching away from Bluetooth (or just re-saving with a different serial) frees up the
      // dongle's one Bluetooth slot immediately, rather than leaving it held until the next poll
      // happens to notice - matters most when switching back to the Deye app or to WiFi.
      if (cfg.connectionMethod === 'bluetooth' && body.connectionMethod !== 'bluetooth') disconnectBle(brand).catch(() => {});
      cfg.connectionMethod = body.connectionMethod;
    }
    if (body.cloud !== undefined && typeof body.cloud === 'object' && body.cloud !== null) {
      const current = cfg.cloud || defaultInverterConfig(brand).cloud;
      const next = { ...current };
      if (body.cloud.email !== undefined) next.email = String(body.cloud.email).trim();
      if (body.cloud.password) next.password = String(body.cloud.password); // blank/omitted = keep the saved one, never clear it by accident
      if (body.cloud.appId !== undefined) next.appId = String(body.cloud.appId).trim();
      if (body.cloud.appSecret) next.appSecret = String(body.cloud.appSecret); // same as password above
      if (body.cloud.region !== undefined) next.region = String(body.cloud.region).trim() || 'eu1';
      if (body.cloud.deviceSn !== undefined) next.deviceSn = String(body.cloud.deviceSn).trim();
      // Any actual credential change invalidates whatever token was cached - force a fresh login
      // on the next poll rather than silently keep using a token that may belong to a different
      // account/app now.
      const credsChanged = ['email', 'password', 'appId', 'appSecret', 'region'].some((k) => next[k] !== current[k]);
      next.token = credsChanged ? null : current.token;
      cfg.cloud = next;
    }
    if (body.link2 !== undefined && typeof body.link2 === 'object' && body.link2 !== null) {
      const current = cfg.link2 || defaultInverterConfig(brand).link2;
      const next = { ...current };
      if (body.link2.port !== undefined) next.port = Number(body.link2.port) || 502;
      cfg.link2 = next;
    }
  } else {
    if (body.datalogSerial !== undefined) cfg.datalogSerial = String(body.datalogSerial).trim();
    if (body.inverterSerial !== undefined) cfg.inverterSerial = String(body.inverterSerial).trim();
  }
  // "configured" is the deliberate go-ahead to start the poll loop publishing HA entities -
  // set true by the frontend only once "Test connection" has succeeded and the user confirms
  // ("Use this connection"), not just because connection details were typed in.
  if (body.configured !== undefined) cfg.configured = !!body.configured;
  saveInverterConfig(brand, cfg);
  res.json(redactInverterConfig(cfg));
});

app.post('/api/inverter/calibrate-battery-sign/:brand', (req, res) => {
  const { brand } = req.params;
  if (!SOLARMAN_BRANDS.includes(brand)) return res.status(400).json({ error: 'Battery-sign calibration only applies to Deye/Sunsynk - LuxPower reports charge/discharge as separate registers already.' });
  const { sign } = req.body || {}; // 'positive_is_charging' | 'negative_is_charging'
  if (sign !== 'positive_is_charging' && sign !== 'negative_is_charging') {
    return res.status(400).json({ error: 'sign must be positive_is_charging or negative_is_charging' });
  }
  const cfg = loadInverterConfig(brand);
  cfg.batteryPowerSign = sign;
  saveInverterConfig(brand, cfg);
  res.json(redactInverterConfig(cfg));
});

// One-shot read for the setup UI's "Test connection" button - returns raw register values AND
// decoded ones, specifically so a wiring/scaling/framing problem is visible immediately.
app.post('/api/inverter/test-connection/:brand', async (req, res) => {
  const { brand } = req.params;
  if (!INVERTER_BRANDS.includes(brand)) return res.status(400).json({ error: `brand must be one of ${INVERTER_BRANDS.join(', ')}` });
  const cfg = loadInverterConfig(brand);
  const usingBle = SOLARMAN_BRANDS.includes(brand) && cfg.connectionMethod === 'bluetooth';
  const usingCloud = SOLARMAN_BRANDS.includes(brand) && cfg.connectionMethod === 'cloud';
  const usingLink2 = SOLARMAN_BRANDS.includes(brand) && cfg.connectionMethod === 'link2';
  if (!usingBle && !usingCloud && !cfg.ip) return res.status(400).json({ error: 'Set the dongle IP address first.' }); // Bluetooth finds the dongle by its advertised name (the logger serial), not an IP; cloud has no IP at all; Link2 shares the WiFi method's IP, so it still needs one
  if (SOLARMAN_BRANDS.includes(brand) && !cfg.loggerSerial && !(usingCloud && cfg.cloud && cfg.cloud.deviceSn)) {
    return res.status(400).json({ error: 'Set the logger serial number first.' });
  }
  if (brand === 'luxpower' && (!cfg.datalogSerial || !cfg.inverterSerial)) return res.status(400).json({ error: 'Set both the datalog serial and inverter serial first.' });

  // Deye Cloud has none of the local-connection concepts below (no socket error codes to
  // classify, no "port" to hint at, no transient-blip retry worth the same way) - a login/data-
  // fetch failure either is or isn't an auth/account problem, so it's handled as its own branch
  // rather than forced through logic tuned for TCP/BLE failures.
  if (usingCloud) {
    const startedAt = Date.now();
    const result = await pollAndDecodeInverter(brand, cfg);
    const durationMs = Date.now() - startedAt;
    if (result.error) return res.status(502).json({ error: result.error, durationMs });
    return res.json({ raw: result.raw, decoded: result.decoded, durationMs });
  }

  const startedAt = Date.now();
  let result = await pollInverterRaw(brand, cfg);
  let retried = false;
  if (result.error) {
    // One silent retry for error classes that are plausibly just a momentary blip (a dropped
    // packet, a brief WiFi hiccup) rather than a real, stable problem - a short pause first so a
    // retry right on top of the same congestion isn't just as likely to fail again. Deterministic
    // failures (wrong port, wrong IP, no route) skip this entirely since trying again in 600ms
    // can't change the answer, and would only make the person wait longer to be told.
    const firstClass = classifyConnectionError(result.error, brand, cfg.connectionMethod);
    if (firstClass.transient) {
      await new Promise((r) => setTimeout(r, 600));
      const secondAttempt = await pollInverterRaw(brand, cfg);
      retried = true;
      if (!secondAttempt.error) {
        const durationMs = Date.now() - startedAt;
        const decoded = applyInverterCalibration(brand, decodeInverterRegisters(brand, secondAttempt.registers, cfg), cfg);
        return res.json({ raw: secondAttempt.registers, decoded, durationMs, retried, succeededOnRetry: true });
      }
      result = secondAttempt;
    }
  }
  const durationMs = Date.now() - startedAt;
  if (result.error) {
    const classification = classifyConnectionError(result.error, brand, cfg.connectionMethod);
    let portHint = null;
    // Specifically for a refused WiFi connection on this already-configured port, check whether
    // the brand's normal default port - on this exact same IP - is open and actually talks the
    // right protocol. Turns "maybe it's the port" into a definite yes/no rather than a guess.
    // Skipped for Link2 too: its "default port" concept (502) and wire protocol are different
    // from what this probe actually speaks (Solarman V5/LuxPower), so it couldn't give a
    // meaningful answer here.
    if (!usingBle && !usingLink2 && classification.code === 'ECONNREFUSED' && cfg.ip) {
      const defaultPort = defaultInverterPort(brand);
      if (Number(cfg.port) !== defaultPort) {
        portHint = await probeAlternatePort(brand, cfg, defaultPort).catch(() => null);
      }
    }
    return res.status(502).json({
      error: result.error,
      failedRange: result.failedRange,
      durationMs,
      retried,
      suggestions: classification.suggestions,
      portHint,
    });
  }
  const decoded = applyInverterCalibration(brand, decodeInverterRegisters(brand, result.registers, cfg), cfg);
  res.json({ raw: result.registers, decoded, durationMs, retried });
});

app.get('/api/inverter/live', (req, res) => {
  res.json(lastInverterSnapshot);
});

// Manual "Rediscover now" - runs the exact same scan as the automatic one, on demand, without
// waiting for the failure threshold or cooldown.
app.post('/api/inverter/discover/:brand', async (req, res) => {
  const { brand } = req.params;
  if (!INVERTER_BRANDS.includes(brand)) return res.status(400).json({ error: `brand must be one of ${INVERTER_BRANDS.join(', ')}` });
  const cfg = loadInverterConfig(brand);
  // This is a WiFi-network scan (finds a dongle at a new IP) - meaningless on Bluetooth, which
  // already finds the dongle by its advertised name every time it connects, with no IP involved.
  if (cfg.connectionMethod === 'bluetooth') return res.status(400).json({ error: 'Rediscovery is a WiFi feature - Bluetooth finds the dongle by name each time it connects, so there\'s no IP to look for.' });
  if (cfg.connectionMethod === 'cloud') return res.status(400).json({ error: 'Rediscovery is a WiFi feature - Deye Cloud has no local IP to look for.' });
  // Plain Modbus TCP (Link2) carries no serial number anywhere in its own wire protocol, so there's
  // no way to confirm a candidate device found during a scan is actually THIS dongle rather than
  // some other Modbus device on the LAN - the whole confirmInverterAt() check this relies on is
  // built around that confirmation. Since Link2 shares its IP with the WiFi method (same dongle,
  // same LAN address, just a second port), switching to WiFi temporarily lets rediscovery relocate
  // it there instead, after which switching back to Link2 picks up the corrected IP automatically.
  if (cfg.connectionMethod === 'link2') return res.status(400).json({ error: "Rediscovery isn't available for Link2 - plain Modbus TCP has no serial number of its own to confirm a candidate is really this dongle. If the IP changed, switch to WiFi temporarily (same dongle, same IP) and use \"Rediscover now\" there, then switch back to Link2." });
  const serialReady = SOLARMAN_BRANDS.includes(brand) ? !!cfg.loggerSerial : !!(cfg.datalogSerial && cfg.inverterSerial);
  if (!cfg.ip || !serialReady) {
    return res.status(400).json({ error: 'Set up the connection (IP and serial number) at least once before discovery can look for it.' });
  }
  const health = getConnectionHealth(brand);
  if (health.discovering) return res.status(409).json({ error: 'A scan for this brand is already running - try again in a few seconds.' });
  health.discovering = true;
  health.lastDiscoveryAttempt = Date.now();
  try {
    const result = await discoverInverterOnLan(brand, cfg);
    health.lastDiscoveryResult = { ...result, at: new Date().toISOString(), previousIp: cfg.ip };
    if (result.found) {
      const changed = result.ip !== cfg.ip;
      const portChanged = !!result.portChanged && result.port !== cfg.port;
      if (changed || portChanged) {
        saveInverterConfig(brand, { ...cfg, ip: result.ip, ...(portChanged ? { port: result.port } : {}) });
      }
      health.consecutiveFailures = 0;
      return res.json({ found: true, ip: result.ip, changed, portChanged, port: result.port || cfg.port });
    }
    res.json({ found: false, reason: result.reason, unmatchedCandidates: result.unmatchedCandidates });
  } finally {
    health.discovering = false;
  }
});

app.get('/api/inverter/discovery-status/:brand', (req, res) => {
  const { brand } = req.params;
  if (!INVERTER_BRANDS.includes(brand)) return res.status(400).json({ error: `brand must be one of ${INVERTER_BRANDS.join(', ')}` });
  const health = getConnectionHealth(brand);
  res.json({
    consecutiveFailures: health.consecutiveFailures,
    discovering: health.discovering,
    lastDiscoveryAttempt: health.lastDiscoveryAttempt ? new Date(health.lastDiscoveryAttempt).toISOString() : null,
    lastDiscoveryResult: health.lastDiscoveryResult,
  });
});

// ===================== TEMPORARY DIAGNOSTIC: Link2 raw register scan =====================
// Added to track down a real report that Link2 readings look wrong on a real Deye
// SUN-SG02LP1-EU-AM3 unit: SOLARMAN_REGISTER_RANGES above was only ever community-verified
// against an SG05LP1-EU (see the comment above readLink2Registers), and a live test against the
// actual SG02LP1-EU-AM3 came back with every register at exactly 0 except pv1PowerW (672), which
// itself read the SAME value hours apart in the middle of a sunny afternoon - i.e. not live data,
// not a transport/byte-order bug (readLink2Registers opens a fresh socket per read, and the MBAP
// framing checked out against spec), just the wrong thing living at that address on this model.
// Scans a wide address span in max-sized Modbus reads (125 registers - the most a single 0x03
// request can carry without exceeding the 253-byte PDU limit) so the real device can tell us
// which addresses actually hold live-looking, changing data. This is diagnostic-only: it isn't
// linked from the main dashboard navigation, only from the Link2 settings panel, and should come
// back out once the real map for this model is confirmed and SOLARMAN_REGISTER_RANGES is fixed.
// fc defaults to '3,4': after addr 0-874 came back with no plausible match anywhere for PV
// voltage/power under function 0x03 (read holding registers) - while current and daily/total
// energy DID turn up there - the next real hypothesis is that this model, like LuxPower elsewhere
// in this same file (LUXPOWER_DEVICE_FUNCTION.READ_INPUT), splits live analog telemetry into
// function 0x04 (read input registers) instead. Scanning both function codes over the same
// address span in one call, rather than making the caller pick, keeps this fast to test live.
async function scanLink2FunctionCode(cfg, requestedStart, end, functionCode) {
  const chunkSize = 125;
  const registers = {};
  const failures = [];
  for (let addr = requestedStart; addr < end; addr += chunkSize) {
    const count = Math.min(chunkSize, end - addr);
    const r = await readLink2Registers(cfg, addr, count, 5000, functionCode);
    if (r.error) {
      failures.push({ start: addr, count, error: r.error });
      continue;
    }
    for (let i = 0; i < r.registers.length; i++) registers[addr + i] = r.registers[i];
  }
  const nonZero = Object.fromEntries(Object.entries(registers).filter(([, v]) => v !== 0));
  return { registerCount: Object.keys(registers).length, nonZero, failures, registers };
}

app.get('/api/inverter/link2-register-scan/:brand', async (req, res) => {
  const { brand } = req.params;
  if (!SOLARMAN_BRANDS.includes(brand)) return res.status(400).json({ error: `brand must be one of ${SOLARMAN_BRANDS.join(', ')}` });
  const cfg = loadInverterConfig(brand);
  if (!cfg.ip) return res.status(400).json({ error: 'Set the dongle IP address first.' });

  const requestedStart = Math.max(0, parseInt(req.query.start, 10) || 0);
  const requestedEnd = Math.max(requestedStart, parseInt(req.query.end, 10) || requestedStart + 2000);
  const end = Math.min(requestedEnd, requestedStart + 4000); // hard cap per call - manual diagnostic, not meant to run unbounded
  const fcList = String(req.query.fc || '3,4').split(',').map((s) => parseInt(s, 10)).filter((n) => n === 3 || n === 4);

  const startedAt = Date.now();
  const byFunctionCode = {};
  for (const fc of fcList) {
    byFunctionCode[fc] = await scanLink2FunctionCode(cfg, requestedStart, end, fc);
  }

  // Back-compat top-level fields mirror whichever function code 3 result is present (the add-on's
  // normal, non-diagnostic read path), so anything still reading the old flat shape keeps working.
  const legacy = byFunctionCode[3] || { registerCount: 0, nonZero: {}, failures: [], registers: {} };
  res.json({
    durationMs: Date.now() - startedAt,
    scannedRange: { start: requestedStart, end },
    functionCodes: fcList,
    byFunctionCode, // { "3": {...holding registers...}, "4": {...input registers...} }
    ...legacy,
  });
});

// Publishes one decoded snapshot into Home Assistant as our OWN sensor entities (not routed
// through any other integration) - this is what lets the rest of this app's existing
// entity-picker UI just point at sensor.deye_solar_* and work, the same shape as pointing at
// any other integration's entities, except these ones we fully control and can confidently
// auto-fill because WE chose the naming. The entity prefix stays "deye_solar" regardless of
// which brand is active - that's this add-on's own stable identity in Home Assistant, not the
// inverter brand, so switching brands never breaks a dashboard/automation already pointed here.
const INVERTER_HA_ENTITIES = [
  ['battery_soc', 'batterySocPct', '%', 'battery', 'measurement'],
  ['battery_temperature', 'batteryTempC', '°C', 'temperature', 'measurement'],
  ['battery_charge_power', 'batteryChargePowerW', 'W', 'power', 'measurement'],
  ['battery_discharge_power', 'batteryDischargePowerW', 'W', 'power', 'measurement'],
  ['pv1_power', 'pv1PowerW', 'W', 'power', 'measurement'],
  ['pv2_power', 'pv2PowerW', 'W', 'power', 'measurement'],
  ['pv3_power', 'pv3PowerW', 'W', 'power', 'measurement'],
  ['pv_energy_today', 'pvEnergyTodayKwh', 'kWh', 'energy', 'total_increasing'],
  ['pv1_energy_today', null, 'kWh', 'energy', 'total_increasing'], // per-string today not separately exposed by any of the three brands' register maps found - total only for now
  ['load_power', 'loadPowerW', 'W', 'power', 'measurement'],
  ['load_energy_today', 'loadEnergyTodayKwh', 'kWh', 'energy', 'total_increasing'],
  ['grid_import_energy_today', 'gridImportTodayKwh', 'kWh', 'energy', 'total_increasing'],
  ['grid_export_energy_today', 'gridExportTodayKwh', 'kWh', 'energy', 'total_increasing'],
  ['battery_charge_energy_today', 'batteryChargeTodayKwh', 'kWh', 'energy', 'total_increasing'],
  ['battery_discharge_energy_today', 'batteryDischargeTodayKwh', 'kWh', 'energy', 'total_increasing'],
];

async function publishInverterEntity(token, suffix, value, unit, deviceClass, stateClass) {
  if (value == null) return;
  try {
    await fetch(`http://supervisor/core/api/states/sensor.deye_solar_${suffix}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        state: value,
        attributes: {
          friendly_name: `Deye Solar ${suffix.replace(/_/g, ' ')}`,
          unit_of_measurement: unit,
          device_class: deviceClass,
          state_class: stateClass,
        },
      }),
    });
  } catch (e) {
    console.error(`Failed to publish sensor.deye_solar_${suffix}:`, e.message);
  }
}

async function pollActiveInverterAndPublish() {
  const store = loadAllInverterConfig();
  const brand = store.activeBrand;
  const cfg = store[brand];
  const usingBle = SOLARMAN_BRANDS.includes(brand) && cfg.connectionMethod === 'bluetooth';
  const usingCloud = SOLARMAN_BRANDS.includes(brand) && cfg.connectionMethod === 'cloud';
  const usingLink2 = SOLARMAN_BRANDS.includes(brand) && cfg.connectionMethod === 'link2';
  const ready = SOLARMAN_BRANDS.includes(brand)
    ? !!(cfg.configured && (cfg.loggerSerial || (usingCloud && cfg.cloud && cfg.cloud.deviceSn)) && (usingBle || usingCloud || cfg.ip)) // Bluetooth/cloud need no IP - Bluetooth finds the dongle by name, cloud has no LAN concept at all; Link2 falls through to needing cfg.ip, same as WiFi, since it shares that field
    : !!(cfg.configured && cfg.ip && cfg.datalogSerial && cfg.inverterSerial);
  if (!ready) return;
  // LuxPower polls slower than Deye/Sunsynk (every ~30s, not every ~15s) - see the top-of-
  // section note on community reports that faster polling can crash the dongle. The tick below
  // still runs every 15s so a brand switch is picked up quickly; for LuxPower specifically, this
  // just skips every other tick rather than actually connecting.
  if (brand === 'luxpower' && lastInverterSnapshot.brand === 'luxpower' && lastInverterSnapshot.fetched) {
    const elapsedMs = Date.now() - new Date(lastInverterSnapshot.fetched).getTime();
    if (elapsedMs < 30 * 1000) return;
  }
  // Deye Cloud itself only updates every ~3-5 minutes by default (that's how often the dongle
  // uploads to it - not something polling faster can change), so there's no point asking more
  // often than that - it would just burn through API calls for the same, unchanged reading.
  if (usingCloud && lastInverterSnapshot.brand === brand && lastInverterSnapshot.connectionMethod === 'cloud' && lastInverterSnapshot.fetched) {
    const elapsedMs = Date.now() - new Date(lastInverterSnapshot.fetched).getTime();
    if (elapsedMs < 5 * 60 * 1000) return;
  }
  const token = process.env.SUPERVISOR_TOKEN;
  const connectionMethod = usingBle ? 'bluetooth' : usingCloud ? 'cloud' : usingLink2 ? 'link2' : 'wifi';
  const startedAt = Date.now();
  const result = await pollAndDecodeInverter(brand, cfg);
  const durationMs = Date.now() - startedAt;
  if (result.error) {
    lastInverterSnapshot = { fetched: new Date().toISOString(), decoded: null, error: result.error, brand, connectionMethod, durationMs };
    maybeAutoRediscover(brand, cfg).catch((e) => console.error('Auto-rediscovery error:', e.message));
    return;
  }
  markInverterHealthy(brand);
  const decoded = result.decoded;
  // durationMs lets the Settings UI show a real, measured WiFi-vs-Bluetooth-vs-cloud comparison
  // instead of guessing at which is faster - exactly what was asked for alongside the toggle.
  lastInverterSnapshot = { fetched: new Date().toISOString(), decoded, error: null, brand, connectionMethod, durationMs };
  if (!token) return;
  for (const [suffix, field, unit, deviceClass, stateClass] of INVERTER_HA_ENTITIES) {
    if (field) await publishInverterEntity(token, suffix, decoded[field], unit, deviceClass, stateClass);
  }
}

// The tick runs every 15s (Deye/Sunsynk's actual cadence); pollActiveInverterAndPublish itself
// re-reads which brand is active and, for LuxPower, skips every other tick to stay near 30s -
// so switching brands in the UI takes effect on the next tick without a restart, and LuxPower's
// slower pacing doesn't need a second timer.
setInterval(() => {
  pollActiveInverterAndPublish().catch((e) => console.error('Inverter poll error:', e.message));
}, 15 * 1000);
setTimeout(() => pollActiveInverterAndPublish().catch((e) => console.error('Inverter poll error:', e.message)), 4000);

// --- Warranty records (receipts + serial numbers, kept here so a claim doesn't depend on
// finding a paper receipt or an email years later). Metadata lives in a small JSON file;
// uploaded files (receipt photos/PDFs) are decoded from base64 and written to their own
// directory under /data so they survive add-on restarts/updates the same way the rest of
// this app's historical data does. ---
const WARRANTY_FILE = '/data/warranty-items.json';
const WARRANTY_FILES_DIR = '/data/warranty-files';

function loadWarrantyItems() {
  try {
    return JSON.parse(fs.readFileSync(WARRANTY_FILE, 'utf8'));
  } catch (e) {
    return [];
  }
}
function saveWarrantyItems(items) {
  fs.mkdirSync(path.dirname(WARRANTY_FILE), { recursive: true });
  fs.writeFileSync(WARRANTY_FILE, JSON.stringify(items));
}

// Strict allowlist on what we'll store/serve as a receipt, and a safe-filename generator -
// never trust the browser-supplied original filename for the path on disk.
const WARRANTY_FILE_MIME_EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/heic': '.heic',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
};

function writeWarrantyFile(fileBase64, fileMime) {
  const ext = WARRANTY_FILE_MIME_EXT[fileMime];
  if (!ext) return { error: `Unsupported file type (${fileMime || 'unknown'}) - please upload a JPG, PNG, HEIC or PDF.` };
  let buffer;
  try {
    buffer = Buffer.from(fileBase64, 'base64');
  } catch (e) {
    return { error: 'Could not decode the uploaded file.' };
  }
  if (buffer.length === 0) return { error: 'Uploaded file was empty.' };
  const storedName = `${crypto.randomUUID()}${ext}`;
  fs.mkdirSync(WARRANTY_FILES_DIR, { recursive: true });
  fs.writeFileSync(path.join(WARRANTY_FILES_DIR, storedName), buffer);
  return { storedName, fileMime, sizeBytes: buffer.length };
}

function deleteWarrantyFile(storedName) {
  if (!storedName) return;
  const safeName = path.basename(storedName); // defence in depth even though we generated it ourselves
  try {
    fs.unlinkSync(path.join(WARRANTY_FILES_DIR, safeName));
  } catch (e) {
    // already gone / never existed - fine
  }
}

app.get('/api/warranty/items', (req, res) => {
  res.json(loadWarrantyItems());
});

// Creates a new warranty record. Body: { category, label, serialNumber, purchaseDate, seller,
// notes, fileBase64?, fileMime?, originalFileName? }. The file is optional - a record can just
// hold a serial number and date with no receipt attached yet, and a receipt can be added later
// via PUT.
app.post('/api/warranty/items', (req, res) => {
  const { category, label, serialNumber, purchaseDate, seller, notes, fileBase64, fileMime, originalFileName } = req.body || {};
  if (!category || !label) return res.status(400).json({ error: 'category and label are required.' });

  let fileInfo = null;
  if (fileBase64) {
    const result = writeWarrantyFile(fileBase64, fileMime);
    if (result.error) return res.status(400).json({ error: result.error });
    fileInfo = { storedName: result.storedName, fileMime: result.fileMime, originalFileName: originalFileName || '', sizeBytes: result.sizeBytes };
  }

  const items = loadWarrantyItems();
  const item = {
    id: crypto.randomUUID(),
    category, // e.g. 'inverter', 'battery', 'panels', 'other'
    label,
    serialNumber: serialNumber || '',
    purchaseDate: purchaseDate || '',
    seller: seller || '',
    notes: notes || '',
    file: fileInfo,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  items.push(item);
  saveWarrantyItems(items);
  res.json(item);
});

// Updates an existing record's fields and/or replaces its file. Sending fileBase64 replaces
// (and deletes) any previous file; sending removeFile: true clears the file without adding a
// new one.
app.put('/api/warranty/items/:id', (req, res) => {
  const items = loadWarrantyItems();
  const idx = items.findIndex((i) => i.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Warranty record not found.' });

  const { category, label, serialNumber, purchaseDate, seller, notes, fileBase64, fileMime, originalFileName, removeFile } = req.body || {};
  const item = items[idx];
  if (category !== undefined) item.category = category;
  if (label !== undefined) item.label = label;
  if (serialNumber !== undefined) item.serialNumber = serialNumber;
  if (purchaseDate !== undefined) item.purchaseDate = purchaseDate;
  if (seller !== undefined) item.seller = seller;
  if (notes !== undefined) item.notes = notes;

  if (fileBase64) {
    const result = writeWarrantyFile(fileBase64, fileMime);
    if (result.error) return res.status(400).json({ error: result.error });
    if (item.file) deleteWarrantyFile(item.file.storedName);
    item.file = { storedName: result.storedName, fileMime: result.fileMime, originalFileName: originalFileName || '', sizeBytes: result.sizeBytes };
  } else if (removeFile && item.file) {
    deleteWarrantyFile(item.file.storedName);
    item.file = null;
  }

  item.updatedAt = new Date().toISOString();
  items[idx] = item;
  saveWarrantyItems(items);
  res.json(item);
});

app.delete('/api/warranty/items/:id', (req, res) => {
  const items = loadWarrantyItems();
  const idx = items.findIndex((i) => i.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Warranty record not found.' });
  if (items[idx].file) deleteWarrantyFile(items[idx].file.storedName);
  items.splice(idx, 1);
  saveWarrantyItems(items);
  res.json({ ok: true });
});

// Serves a stored receipt file for viewing/download. storedName is a UUID we generated, not
// user input used directly - but path.basename() guards it regardless.
app.get('/api/warranty/files/:storedName', (req, res) => {
  const safeName = path.basename(req.params.storedName);
  const items = loadWarrantyItems();
  const owning = items.find((i) => i.file && i.file.storedName === safeName);
  if (!owning) return res.status(404).json({ error: 'File not found.' });
  const filePath = path.join(WARRANTY_FILES_DIR, safeName);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File not found on disk.' });
  res.setHeader('Content-Type', owning.file.fileMime || 'application/octet-stream');
  res.sendFile(filePath);
});

// --- Bills (photographed/attached electricity, municipal etc. bills, kept together as a photo
// paper-trail for tax time) - same storage shape and route pattern as warranty records just
// above, including reusing WARRANTY_FILE_MIME_EXT's allowlist (identical set of accepted
// types, no reason to duplicate it under a second name). This add-on only stores what's
// captured here - it has no notion of SARS categories or what's deductible; "category" is a
// neutral filing label the user picks, not a tax determination. ---
const BILLS_FILE = '/data/bills-items.json';
const BILLS_FILES_DIR = '/data/bills-files';

function loadBillsItems() {
  try {
    return JSON.parse(fs.readFileSync(BILLS_FILE, 'utf8'));
  } catch (e) {
    return [];
  }
}
function saveBillsItems(items) {
  fs.mkdirSync(path.dirname(BILLS_FILE), { recursive: true });
  fs.writeFileSync(BILLS_FILE, JSON.stringify(items));
}

function writeBillsFile(fileBase64, fileMime) {
  const ext = WARRANTY_FILE_MIME_EXT[fileMime];
  if (!ext) return { error: `Unsupported file type (${fileMime || 'unknown'}) - please upload a JPG, PNG, HEIC or PDF.` };
  let buffer;
  try {
    buffer = Buffer.from(fileBase64, 'base64');
  } catch (e) {
    return { error: 'Could not decode the uploaded file.' };
  }
  if (buffer.length === 0) return { error: 'Uploaded file was empty.' };
  const storedName = `${crypto.randomUUID()}${ext}`;
  fs.mkdirSync(BILLS_FILES_DIR, { recursive: true });
  fs.writeFileSync(path.join(BILLS_FILES_DIR, storedName), buffer);
  return { storedName, fileMime, sizeBytes: buffer.length };
}

function deleteBillsFile(storedName) {
  if (!storedName) return;
  const safeName = path.basename(storedName); // defence in depth even though we generated it ourselves
  try {
    fs.unlinkSync(path.join(BILLS_FILES_DIR, safeName));
  } catch (e) {
    // already gone / never existed - fine
  }
}

app.get('/api/bills/items', (req, res) => {
  res.json(loadBillsItems());
});

// Creates a new bill record. Body: { category, vendor, amount, billDate, notes, fileBase64?,
// fileMime?, originalFileName? }. The file is optional, same as warranty records.
app.post('/api/bills/items', (req, res) => {
  const { category, vendor, amount, billDate, notes, fileBase64, fileMime, originalFileName } = req.body || {};
  if (!category || !vendor) return res.status(400).json({ error: 'category and vendor are required.' });

  let fileInfo = null;
  if (fileBase64) {
    const result = writeBillsFile(fileBase64, fileMime);
    if (result.error) return res.status(400).json({ error: result.error });
    fileInfo = { storedName: result.storedName, fileMime: result.fileMime, originalFileName: originalFileName || '', sizeBytes: result.sizeBytes };
  }

  const items = loadBillsItems();
  const item = {
    id: crypto.randomUUID(),
    category, // e.g. 'electricity', 'municipal', 'maintenance', 'insurance', 'other' - a filing label, not a tax category
    vendor,
    amount: amount || '',
    billDate: billDate || '',
    notes: notes || '',
    file: fileInfo,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  items.push(item);
  saveBillsItems(items);
  res.json(item);
});

// Updates an existing bill's fields and/or replaces its file. Sending fileBase64 replaces (and
// deletes) any previous file; sending removeFile: true clears the file without adding a new one.
app.put('/api/bills/items/:id', (req, res) => {
  const items = loadBillsItems();
  const idx = items.findIndex((i) => i.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Bill not found.' });

  const { category, vendor, amount, billDate, notes, fileBase64, fileMime, originalFileName, removeFile } = req.body || {};
  const item = items[idx];
  if (category !== undefined) item.category = category;
  if (vendor !== undefined) item.vendor = vendor;
  if (amount !== undefined) item.amount = amount;
  if (billDate !== undefined) item.billDate = billDate;
  if (notes !== undefined) item.notes = notes;

  if (fileBase64) {
    const result = writeBillsFile(fileBase64, fileMime);
    if (result.error) return res.status(400).json({ error: result.error });
    if (item.file) deleteBillsFile(item.file.storedName);
    item.file = { storedName: result.storedName, fileMime: result.fileMime, originalFileName: originalFileName || '', sizeBytes: result.sizeBytes };
  } else if (removeFile && item.file) {
    deleteBillsFile(item.file.storedName);
    item.file = null;
  }

  item.updatedAt = new Date().toISOString();
  items[idx] = item;
  saveBillsItems(items);
  res.json(item);
});

app.delete('/api/bills/items/:id', (req, res) => {
  const items = loadBillsItems();
  const idx = items.findIndex((i) => i.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Bill not found.' });
  if (items[idx].file) deleteBillsFile(items[idx].file.storedName);
  items.splice(idx, 1);
  saveBillsItems(items);
  res.json({ ok: true });
});

// Serves a stored bill file for viewing/download. storedName is a UUID we generated, not user
// input used directly - but path.basename() guards it regardless.
app.get('/api/bills/files/:storedName', (req, res) => {
  const safeName = path.basename(req.params.storedName);
  const items = loadBillsItems();
  const owning = items.find((i) => i.file && i.file.storedName === safeName);
  if (!owning) return res.status(404).json({ error: 'File not found.' });
  const filePath = path.join(BILLS_FILES_DIR, safeName);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File not found on disk.' });
  res.setHeader('Content-Type', owning.file.fileMime || 'application/octet-stream');
  res.sendFile(filePath);
});

// --- Automatic daily capture (PV by string, generation total, battery charge/discharge) ---
// "energy today" entities reset to ~0 at local midnight and climb through the day. By polling
// periodically and watching for that reset, we can log each day's real final totals with no
// manual export needed - but only going forward from when this is first enabled; it has no way
// to know what happened on days before it was watching.
const TRACKER_FILE = '/data/daily-tracker.json';
const DAILY_LOG_FILE = '/data/daily-capture-log.json';
// Where the panels are, for weather and nearby-outage lookups. Never hard-coded: uses the add-on's
// own latitude/longitude options if both are set, otherwise the home location already set in Home
// Assistant (Settings > System > General). Returns null if neither is available.
const ADDON_OPTIONS_FILE = '/data/options.json';
let cachedHaLocation = null;
function validLocation(lat, lon) {
  if (lat == null || lon == null || lat === '' || lon === '') return null;
  const loc = { lat: Number(lat), lon: Number(lon) };
  return Math.abs(loc.lat) <= 90 && Math.abs(loc.lon) <= 180 ? loc : null;
}
async function getLocation() {
  try {
    const opts = JSON.parse(fs.readFileSync(ADDON_OPTIONS_FILE, 'utf8'));
    const own = validLocation(opts.latitude, opts.longitude);
    if (own) return own;
  } catch (e) {
    // No options file, or unreadable - fall through to Home Assistant's own location.
  }
  if (cachedHaLocation) return cachedHaLocation;
  const token = process.env.SUPERVISOR_TOKEN;
  if (!token) return null;
  try {
    const r = await fetch('http://supervisor/core/api/config', { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) return null;
    const data = await r.json();
    cachedHaLocation = validLocation(data.latitude, data.longitude);
    return cachedHaLocation;
  } catch (e) {
    return null;
  }
}
const NO_LOCATION_ERROR = 'No location available - set a home location in Home Assistant, or latitude/longitude in this add-on\'s Configuration tab.';
app.get('/api/location', async (req, res) => {
  res.json(await getLocation() || { lat: null, lon: null });
});
let cachedTimezone = null;

// Every metric we watch, and which saved entity-ID field it reads from. PV1/PV2 are the trigger
// for "a new day has started" (most reliable - solar reliably hits zero overnight); the others
// just get captured alongside whenever that trigger fires, since they all reset together.
// pv3 added for Deye's 3rd MPPT (Luxpower only had PV1/PV2) - everything else carries over
// unchanged from the pattern already proven on the Luxpower-based build.
const DAILY_METRICS = {
  pv1: 'pv1EnergyToday',
  pv2: 'pv2EnergyToday',
  pv3: 'pv3EnergyToday',
  pvTotal: 'pvTodayTotal',
  chargeToday: 'batteryChargeTodayEntity',
  dischargeToday: 'batteryDischargeTodayEntity',
  gridTodayKwh: 'gridFromGridTodayEntity',
  loadTodayKwh: 'loadTodayEntity',
};

function loadTracker() {
  try {
    return JSON.parse(fs.readFileSync(TRACKER_FILE, 'utf8'));
  } catch (e) {
    return { lastValues: {}, lastDate: null };
  }
}
function saveTracker(t) {
  fs.mkdirSync(path.dirname(TRACKER_FILE), { recursive: true });
  fs.writeFileSync(TRACKER_FILE, JSON.stringify(t));
}
function loadDailyLog() {
  try {
    return JSON.parse(fs.readFileSync(DAILY_LOG_FILE, 'utf8'));
  } catch (e) {
    return {};
  }
}
function saveDailyLog(log) {
  fs.mkdirSync(path.dirname(DAILY_LOG_FILE), { recursive: true });
  fs.writeFileSync(DAILY_LOG_FILE, JSON.stringify(log));
}

async function getHaTimezone(token) {
  if (cachedTimezone) return cachedTimezone;
  try {
    const r = await fetch('http://supervisor/core/api/config', { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) return 'UTC';
    const data = await r.json();
    cachedTimezone = data.time_zone || 'UTC';
    return cachedTimezone;
  } catch (e) {
    return 'UTC';
  }
}

function localDateString(tz, date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

async function fetchEntityState(token, entityId) {
  if (!entityId) return null;
  try {
    const r = await fetch(`http://supervisor/core/api/states/${entityId}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) return null;
    const data = await r.json();
    const n = Number(data.state);
    return Number.isFinite(n) ? n : null;
  } catch (e) {
    return null;
  }
}

function categorizeWeatherCode(code) {
  if (code <= 1) return 'Clear';
  if (code <= 3) return 'Overcast';
  return 'Rain';
}

// Looks up the ACTUAL recorded weather (not a forecast) for a specific completed day, so
// auto-captured days get a real category instead of needing the user to set one by hand.
async function fetchHistoricalWeatherCategory(dateStr) {
  try {
    const loc = await getLocation();
    if (!loc) return null;
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&daily=weather_code&start_date=${dateStr}&end_date=${dateStr}&timezone=auto`;
    const r = await fetch(url);
    if (!r.ok) return null;
    const data = await r.json();
    const code = data.daily && data.daily.weather_code && data.daily.weather_code[0];
    return code != null ? categorizeWeatherCode(code) : null;
  } catch (e) {
    return null;
  }
}

// --- Upcoming weather forecast (auto-fills the "Solar forecast" card) ---
// Originally this had to be a manual-entry-only card, because the original prototype sandbox
// this app first lived in blocked outbound calls to arbitrary hosts. That constraint doesn't
// exist here - this backend has real internet access - so there's no reason this still
// needs to be typed in by hand. Independent of the HA/Luxpower connection entirely; only
// needs a lat/lon, not any live entity.
const FORECAST_CACHE_FILE = '/data/weather-forecast-cache.json';

function loadForecastCache() {
  try {
    return JSON.parse(fs.readFileSync(FORECAST_CACHE_FILE, 'utf8'));
  } catch (e) {
    return null;
  }
}
function saveForecastCache(data) {
  fs.mkdirSync(path.dirname(FORECAST_CACHE_FILE), { recursive: true });
  fs.writeFileSync(FORECAST_CACHE_FILE, JSON.stringify(data));
}

app.get('/api/weather-forecast', (req, res) => {
  res.json(loadForecastCache() || { fetched: null, days: [] });
});

async function pollWeatherForecast() {
  try {
    const loc = await getLocation();
    if (!loc) {
      saveForecastCache({ fetched: new Date().toISOString(), days: [], error: NO_LOCATION_ERROR });
      return;
    }
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&daily=weather_code&forecast_days=4&timezone=auto`;
    const r = await fetch(url);
    if (!r.ok) {
      saveForecastCache({ fetched: new Date().toISOString(), days: [], error: `Open-Meteo returned ${r.status}` });
      return;
    }
    const data = await r.json();
    const dates = (data.daily && data.daily.time) || [];
    const codes = (data.daily && data.daily.weather_code) || [];
    const days = dates.map((date, i) => ({ date, category: categorizeWeatherCode(codes[i]) }));
    saveForecastCache({ fetched: new Date().toISOString(), days, error: null });
  } catch (e) {
    saveForecastCache({ fetched: new Date().toISOString(), days: [], error: e.message });
  }
}

setInterval(() => {
  pollWeatherForecast().catch((e) => console.error('Weather forecast poll error:', e.message));
}, 3 * 60 * 60 * 1000);
setTimeout(() => pollWeatherForecast().catch((e) => console.error('Weather forecast poll error:', e.message)), 5000);

// --- Current/real-time weather (distinct from the 4-day forecast above) ---
const CURRENT_WEATHER_CACHE_FILE = '/data/current-weather-cache.json';

function loadCurrentWeatherCache() {
  try {
    return JSON.parse(fs.readFileSync(CURRENT_WEATHER_CACHE_FILE, 'utf8'));
  } catch (e) {
    return null;
  }
}
function saveCurrentWeatherCache(data) {
  fs.mkdirSync(path.dirname(CURRENT_WEATHER_CACHE_FILE), { recursive: true });
  fs.writeFileSync(CURRENT_WEATHER_CACHE_FILE, JSON.stringify(data));
}

app.get('/api/weather-current', (req, res) => {
  res.json(loadCurrentWeatherCache() || { fetched: null });
});

async function pollCurrentWeather() {
  try {
    const loc = await getLocation();
    if (!loc) {
      saveCurrentWeatherCache({ fetched: new Date().toISOString(), error: NO_LOCATION_ERROR });
      return;
    }
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&current=temperature_2m,weather_code,cloud_cover,wind_speed_10m&timezone=auto`;
    const r = await fetch(url);
    if (!r.ok) {
      saveCurrentWeatherCache({ fetched: new Date().toISOString(), error: `Open-Meteo returned ${r.status}` });
      return;
    }
    const data = await r.json();
    const c = data.current || {};
    saveCurrentWeatherCache({
      fetched: new Date().toISOString(),
      temperature: c.temperature_2m,
      cloudCover: c.cloud_cover,
      windSpeed: c.wind_speed_10m,
      category: categorizeWeatherCode(c.weather_code),
      error: null,
    });
  } catch (e) {
    saveCurrentWeatherCache({ fetched: new Date().toISOString(), error: e.message });
  }
}

setInterval(() => {
  pollCurrentWeather().catch((e) => console.error('Current weather poll error:', e.message));
}, 15 * 60 * 1000);
setTimeout(() => pollCurrentWeather().catch((e) => console.error('Current weather poll error:', e.message)), 7000);

async function pollDailyCapture() {
  const token = process.env.SUPERVISOR_TOKEN;
  if (!token) return;
  const store = loadStore();
  let haLive;
  try {
    haLive = JSON.parse(store['ha-live-config'] || '{}');
  } catch (e) {
    return;
  }
  if (!haLive.useLiveHa || !haLive.haConfig) return;

  const current = {};
  for (const [key, field] of Object.entries(DAILY_METRICS)) {
    current[key] = await fetchEntityState(token, haLive.haConfig[field]);
  }
  if (current.pv1 === null && current.pv2 === null && current.pv3 === null) return;

  const tz = await getHaTimezone(token);
  const today = localDateString(tz, new Date());
  const tracker = loadTracker();
  const last = tracker.lastValues || {};

  const pv1Reset = last.pv1 != null && last.pv1 > 0.1 && current.pv1 !== null && current.pv1 < last.pv1 * 0.3;
  const pv2Reset = last.pv2 != null && last.pv2 > 0.1 && current.pv2 !== null && current.pv2 < last.pv2 * 0.3;
  const pv3Reset = last.pv3 != null && last.pv3 > 0.1 && current.pv3 !== null && current.pv3 < last.pv3 * 0.3;

  if ((pv1Reset || pv2Reset || pv3Reset) && tracker.lastDate) {
    const log = loadDailyLog();
    const category = await fetchHistoricalWeatherCategory(tracker.lastDate);
    log[tracker.lastDate] = {
      pv1: last.pv1 || 0,
      pv2: last.pv2 || 0,
      pv3: last.pv3 || 0,
      pvTotal: last.pvTotal || (last.pv1 || 0) + (last.pv2 || 0) + (last.pv3 || 0),
      chargeToday: last.chargeToday || 0,
      dischargeToday: last.dischargeToday || 0,
      gridTodayKwh: last.gridTodayKwh || 0,
      loadTodayKwh: last.loadTodayKwh || 0,
      category: category || null,
    };
    saveDailyLog(log);
  }

  const mergedValues = { ...last };
  Object.keys(DAILY_METRICS).forEach((key) => {
    if (current[key] !== null) mergedValues[key] = current[key];
  });
  saveTracker({ lastValues: mergedValues, lastDate: today });
}

setInterval(() => {
  pollDailyCapture().catch((e) => console.error('Daily capture error:', e.message));
}, 15 * 60 * 1000);
// Also run once shortly after startup, rather than waiting a full 15 minutes for the first check.
setTimeout(() => pollDailyCapture().catch((e) => console.error('Daily capture error:', e.message)), 10000);

// --- Hourly usage pattern (piggybacks on the same 15-min cycle above - no reason for a
// separate poll timer just for this) ---
// Builds the same "typical load by hour of day" picture the old daily-XLS-import usage
// profile gave, but continuously and automatically, from live instantaneous wattage rather
// than a manual file. Reuses the SAME entity IDs the frontend already polls for live
// display (loadPower, pv1Power, pv2Power, pv3Power, pvTotalPower) - no new config fields needed.
const HOURLY_USAGE_FILE = '/data/hourly-usage.json';

function loadHourlyUsage() {
  try {
    return JSON.parse(fs.readFileSync(HOURLY_USAGE_FILE, 'utf8'));
  } catch (e) {
    return { hourlyWattSum: new Array(24).fill(0), hourlyWattCount: new Array(24).fill(0), hourlyPvSum: new Array(24).fill(0) };
  }
}
function saveHourlyUsage(data) {
  fs.mkdirSync(path.dirname(HOURLY_USAGE_FILE), { recursive: true });
  fs.writeFileSync(HOURLY_USAGE_FILE, JSON.stringify(data));
}

app.get('/api/hourly-usage', (req, res) => {
  res.json(loadHourlyUsage());
});

// One-off ingestion of an external, already-aggregated hourly dataset (e.g. a Deye Cloud device
// report covering hours this add-on's own 15-minute sampler either missed or - before the Link2
// register fix landed - sampled using the wrong addresses). Purely additive: adds to the existing
// sum/count per hour-of-day exactly like a real sampleHourlyUsage() tick would have, so it only
// strengthens the running average, never replaces or deletes a day's samples. No way to tell
// this apart from genuine samples once merged, so it isn't reversible - meant for a deliberate,
// one-time backfill (see CHANGELOG), not a repeatable sync.
app.post('/api/hourly-usage/import', (req, res) => {
  const incoming = req.body || {};
  const { hourlyWattSum, hourlyWattCount, hourlyPvSum } = incoming;
  if (!Array.isArray(hourlyWattSum) || hourlyWattSum.length !== 24 || !Array.isArray(hourlyWattCount) || hourlyWattCount.length !== 24 || !Array.isArray(hourlyPvSum) || hourlyPvSum.length !== 24) {
    return res.status(400).json({ error: 'Expected { hourlyWattSum: number[24], hourlyWattCount: number[24], hourlyPvSum: number[24] }.' });
  }
  const current = loadHourlyUsage();
  const merged = {
    hourlyWattSum: current.hourlyWattSum.map((v, i) => v + (Number(hourlyWattSum[i]) || 0)),
    hourlyWattCount: current.hourlyWattCount.map((v, i) => v + (Number(hourlyWattCount[i]) || 0)),
    hourlyPvSum: current.hourlyPvSum.map((v, i) => v + (Number(hourlyPvSum[i]) || 0)),
  };
  saveHourlyUsage(merged);
  res.json({ merged: true, addedSamples: hourlyWattCount.reduce((a, b) => a + (Number(b) || 0), 0), hourlyUsage: merged });
});

async function sampleHourlyUsage() {
  const token = process.env.SUPERVISOR_TOKEN;
  if (!token) return;
  const store = loadStore();
  let haLive;
  try {
    haLive = JSON.parse(store['ha-live-config'] || '{}');
  } catch (e) {
    return;
  }
  if (!haLive.useLiveHa || !haLive.haConfig) return;

  const load = await fetchEntityState(token, haLive.haConfig.loadPower);
  const pv1 = await fetchEntityState(token, haLive.haConfig.pv1Power);
  const pv2 = await fetchEntityState(token, haLive.haConfig.pv2Power);
  const pv3 = await fetchEntityState(token, haLive.haConfig.pv3Power);
  const pvDirect = await fetchEntityState(token, haLive.haConfig.pvTotalPower);
  const pv = pvDirect !== null ? pvDirect : (pv1 || 0) + (pv2 || 0) + (pv3 || 0);
  if (load === null) return;

  const tz = await getHaTimezone(token);
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hour12: false }).format(new Date()));
  const data = loadHourlyUsage();
  data.hourlyWattSum[hour] += load;
  data.hourlyWattCount[hour] += 1;
  data.hourlyPvSum[hour] += pv;
  saveHourlyUsage(data);
}

setInterval(() => {
  sampleHourlyUsage().catch((e) => console.error('Hourly usage sample error:', e.message));
}, 15 * 60 * 1000);
setTimeout(() => sampleHourlyUsage().catch((e) => console.error('Hourly usage sample error:', e.message)), 12000);

// Exposes the raw captured log - the frontend reshapes this into whichever of its own
// structures (per-string monthly chart, generation history, battery cycle log) needs it.
app.get('/api/daily-capture-log', (req, res) => {
  res.json(loadDailyLog());
});

// --- Legacy (Power Dashboard / Solar) backup import support ---
// The daily-capture-log is server-owned (only ever written by the automatic capture loop
// above), so the "Import from Power Dashboard / Solar" card on the frontend needs a dedicated
// endpoint to merge an uploaded legacy copy into it - it can't just POST to the generic
// per-key storage endpoint like the rest of that import does. Same non-destructive rule as
// every other part of that import: a date already here always wins, never overwritten.
app.post('/api/daily-capture-log/import', (req, res) => {
  const incoming = (req.body && req.body.entries) || {};
  if (typeof incoming !== 'object' || Array.isArray(incoming) || incoming === null) {
    return res.status(400).json({ error: 'Expected { entries: { "YYYY-MM-DD": {...}, ... } }.' });
  }
  const current = loadDailyLog();
  let newCount = 0;
  for (const [date, value] of Object.entries(incoming)) {
    if (!date || typeof value !== 'object' || value == null) continue;
    if (current[date] === undefined) { current[date] = value; newCount++; }
  }
  saveDailyLog(current);
  res.json({ newCount, totalDays: Object.keys(current).length });
});

// Parks any legacy backup files this add-on has no matching feature for yet (e.g. Luxpower's
// per-sample voltage history, or its spike/notification event log) verbatim under their own
// folder, so nothing in an imported backup is silently thrown away just because there's nowhere
// for it to go yet. Pure archive - never read back or merged into anything by this add-on;
// browsable later via File editor/Samba/Terminal like any other file under /data.
const LEGACY_PARK_DIR = '/data/legacy-luxpower-import';
app.post('/api/legacy-import/park', (req, res) => {
  const files = (req.body && req.body.files) || {};
  if (typeof files !== 'object' || Array.isArray(files) || files === null) {
    return res.status(400).json({ error: 'Expected { files: { "name.json": <content>, ... } }.' });
  }
  const saved = [];
  try {
    fs.mkdirSync(LEGACY_PARK_DIR, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      const safeName = path.basename(name).replace(/[^a-zA-Z0-9_.-]/g, '_');
      if (!safeName || !safeName.toLowerCase().endsWith('.json')) continue;
      fs.writeFileSync(path.join(LEGACY_PARK_DIR, safeName), JSON.stringify(content));
      saved.push(safeName);
    }
  } catch (e) {
    return res.status(500).json({ error: `Could not save: ${e.message}` });
  }
  res.json({ saved });
});

// --- Automation rules engine ---
// Nothing here is hardcoded - every threshold, entity, colour and duration comes from rules the
// user defines in the frontend and saves to storage. This file only knows HOW to evaluate and
// act on whatever rules exist, never WHAT the rules should be - so this is safe for anyone else
// reusing this code with entirely different devices and thresholds.
const AUTOMATION_STATE_FILE = '/data/automation-state.json';

function loadAutomationState() {
  try {
    return JSON.parse(fs.readFileSync(AUTOMATION_STATE_FILE, 'utf8'));
  } catch (e) {
    return {};
  }
}
function saveAutomationState(state) {
  fs.mkdirSync(path.dirname(AUTOMATION_STATE_FILE), { recursive: true });
  fs.writeFileSync(AUTOMATION_STATE_FILE, JSON.stringify(state));
}

// --- Per-appliance daily energy tracking ---
// Same pattern already proven for PV/battery daily capture (sample periodically, accumulate,
// reset at local midnight) - just applied to whichever appliance's own power sensor is linked,
// rather than the inverter's own entities. This is what makes "shut off after 3kWh today"
// possible at all, since most Sonoff-style plugs only expose instantaneous watts, not their
// own running daily total.
const APPLIANCE_ENERGY_FILE = '/data/appliance-daily-energy.json';

function loadApplianceEnergy() {
  try {
    return JSON.parse(fs.readFileSync(APPLIANCE_ENERGY_FILE, 'utf8'));
  } catch (e) {
    return {}; // { [applianceKey]: { date, kwh, lastSampleAt } }
  }
}
function saveApplianceEnergy(data) {
  fs.mkdirSync(path.dirname(APPLIANCE_ENERGY_FILE), { recursive: true });
  fs.writeFileSync(APPLIANCE_ENERGY_FILE, JSON.stringify(data));
}

async function sampleApplianceEnergy() {
  const token = process.env.SUPERVISOR_TOKEN;
  if (!token) return;
  const store = loadStore();
  let appliances;
  try {
    appliances = JSON.parse(store['appliance-estimates'] || '{}');
  } catch (e) {
    return;
  }
  const entries = Object.entries(appliances).filter(([, a]) => a.powerEntity);
  if (entries.length === 0) return;

  const tz = await getHaTimezone(token);
  const today = localDateString(tz, new Date());
  const energy = loadApplianceEnergy();
  const now = Date.now();

  for (const [key, appliance] of entries) {
    const watts = await fetchEntityState(token, appliance.powerEntity);
    if (watts === null) continue;
    const prev = energy[key];
    // Day rolled over (or first-ever sample) - start fresh rather than carry yesterday's total.
    if (!prev || prev.date !== today) {
      energy[key] = { date: today, kwh: 0, lastSampleAt: now };
      continue; // first sample of the day establishes the baseline timestamp, not yet energy
    }
    // Trapezoidal-ish: treat this sample's wattage as held constant since the last sample,
    // integrated over the elapsed time - reasonable given ~15 min between samples.
    const hoursElapsed = (now - prev.lastSampleAt) / 3600000;
    const addedKwh = (watts / 1000) * hoursElapsed;
    energy[key] = { date: today, kwh: prev.kwh + Math.max(0, addedKwh), lastSampleAt: now };
  }
  saveApplianceEnergy(energy);
}

app.get('/api/appliance-daily-energy', (req, res) => {
  res.json(loadApplianceEnergy());
});

setInterval(() => {
  sampleApplianceEnergy().catch((e) => console.error('Appliance energy sample error:', e.message));
}, 15 * 60 * 1000);
setTimeout(() => sampleApplianceEnergy().catch((e) => console.error('Appliance energy sample error:', e.message)), 14000);

async function callHaService(token, domain, service, entityIds, data) {
  try {
    await fetch(`http://supervisor/core/api/services/${domain}/${service}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ entity_id: entityIds, ...(data || {}) }),
    });
  } catch (e) {
    console.error(`Service call failed (${domain}.${service}):`, e.message);
  }
}

function evaluateTrigger(rule, liveValues) {
  switch (rule.triggerType) {
    case 'batteryBelow':
      return liveValues.soc !== null && liveValues.soc < rule.triggerValue;
    case 'batteryAbove':
      return liveValues.soc !== null && liveValues.soc > rule.triggerValue;
    case 'excessPowerAbove':
      return liveValues.excessWatts !== null && liveValues.excessWatts > rule.triggerValue;
    case 'excessPowerBelow':
      return liveValues.excessWatts !== null && liveValues.excessWatts < rule.triggerValue;
    default:
      return false;
  }
}

// Checks every rule's trigger every 60s and acts only on a false->true edge (not every single
// poll while the condition holds) - this respects a manual override: if someone turns a switch
// back off by hand while the condition is still nominally true, the automation won't immediately
// fight them until the condition actually cycles false then true again.
async function evaluateAutomationRules() {
  const token = process.env.SUPERVISOR_TOKEN;
  if (!token) return;
  const store = loadStore();
  let haLive, rulesConfig;
  try {
    haLive = JSON.parse(store['ha-live-config'] || '{}');
    rulesConfig = JSON.parse(store['automation-rules'] || '{"rules":[]}');
  } catch (e) {
    return;
  }
  if (!haLive.useLiveHa || !haLive.haConfig) return;
  const rules = rulesConfig.rules || [];
  if (rules.length === 0) return;

  const pv1 = await fetchEntityState(token, haLive.haConfig.pv1Power);
  const pv2 = await fetchEntityState(token, haLive.haConfig.pv2Power);
  const pv3 = await fetchEntityState(token, haLive.haConfig.pv3Power);
  const pvTotalDirect = await fetchEntityState(token, haLive.haConfig.pvTotalPower);
  const load = await fetchEntityState(token, haLive.haConfig.loadPower);
  const soc = await fetchEntityState(token, haLive.haConfig.batterySoc);
  const pvTotal = pvTotalDirect !== null ? pvTotalDirect : (pv1 || 0) + (pv2 || 0) + (pv3 || 0);
  const excessWatts = load !== null ? pvTotal - load : null;
  const liveValues = { soc, excessWatts };

  const automationState = loadAutomationState();

  for (const rule of rules) {
    if (!rule.enabled || rule.triggerType === 'applianceEnergyCap') continue;
    const wasTriggered = automationState[rule.id] ? automationState[rule.id].lastTriggerState : false;
    const isTriggered = evaluateTrigger(rule, liveValues);
    const risingEdge = isTriggered && !wasTriggered;

    if (risingEdge && rule.targetEntities && rule.targetEntities.length > 0) {
      if (rule.action === 'turnOn') {
        const domain = rule.targetEntities[0].split('.')[0];
        await callHaService(token, domain, 'turn_on', rule.targetEntities);
      } else if (rule.action === 'turnOff') {
        const domain = rule.targetEntities[0].split('.')[0];
        await callHaService(token, domain, 'turn_off', rule.targetEntities);
      } else if (rule.action === 'lightWarning') {
        automationState[rule.id] = {
          ...automationState[rule.id],
          warningActive: true,
          warningStartedAt: Date.now(),
        };
      }
    }

    // A light warning in progress gets cancelled if the condition recovers before its duration
    // is up - e.g. battery climbed back above the threshold - rather than finishing anyway.
    if (!isTriggered && automationState[rule.id] && automationState[rule.id].warningActive) {
      automationState[rule.id].warningActive = false;
      await callHaService(token, 'light', 'turn_off', rule.targetEntities);
    }

    automationState[rule.id] = { ...automationState[rule.id], lastTriggerState: isTriggered };
  }

  saveAutomationState(automationState);
}

// Separate, faster loop just for actively-warning lights - alternates between the two
// configured colours every few seconds so it actually reads as "flashing," then turns the
// lights off once the user-configured duration has elapsed.
async function runLightWarningFlashes() {
  const token = process.env.SUPERVISOR_TOKEN;
  if (!token) return;
  const store = loadStore();
  let rulesConfig;
  try {
    rulesConfig = JSON.parse(store['automation-rules'] || '{"rules":[]}');
  } catch (e) {
    return;
  }
  const rules = rulesConfig.rules || [];
  const automationState = loadAutomationState();
  let changed = false;

  for (const rule of rules) {
    if (rule.action !== 'lightWarning') continue;
    const ruleState = automationState[rule.id];
    if (!ruleState || !ruleState.warningActive) continue;
    if (!rule.targetEntities || rule.targetEntities.length === 0) continue;

    const elapsedMin = (Date.now() - ruleState.warningStartedAt) / 60000;
    const durationMin = rule.warningDurationMin || 5;

    if (elapsedMin >= durationMin) {
      await callHaService(token, 'light', 'turn_off', rule.targetEntities);
      automationState[rule.id] = { ...ruleState, warningActive: false };
      changed = true;
      continue;
    }

    const flashOn = Math.floor(Date.now() / 3000) % 2 === 0;
    const color = flashOn ? (rule.warningColorA || [255, 0, 0]) : (rule.warningColorB || [0, 255, 0]);
    await callHaService(token, 'light', 'turn_on', rule.targetEntities, { rgb_color: color });
  }

  if (changed) saveAutomationState(automationState);
}

// --- EskomSePush (load shedding schedule, South Africa) ---
// API v3 confirmed against current developer docs before building this (v2 was retired
// 1 September 2026). Free tier is quota-limited (~50 calls/day, and an area fetch costs 2
// calls per their own docs) - so this polls infrequently and caches, rather than hitting the
// API on every page load. The token itself stays server-side, same boundary as the HA token.
const ESKOM_BASE = 'https://developer.sepush.co.za/business/3.0';
const ESKOM_CACHE_FILE = '/data/eskom-cache.json';

function loadEskomCache() {
  try {
    return JSON.parse(fs.readFileSync(ESKOM_CACHE_FILE, 'utf8'));
  } catch (e) {
    return null;
  }
}
function saveEskomCache(data) {
  fs.mkdirSync(path.dirname(ESKOM_CACHE_FILE), { recursive: true });
  fs.writeFileSync(ESKOM_CACHE_FILE, JSON.stringify(data));
}

// Search is user-initiated (setup only), so it's a direct passthrough rather than cached.
app.get('/api/eskom/search', async (req, res) => {
  const store = loadStore();
  const token = store['eskom-token'];
  if (!token) return res.status(400).json({ error: 'No EskomSePush token configured yet.' });
  try {
    const r = await fetch(`${ESKOM_BASE}/areas_search?text=${encodeURIComponent(req.query.text || '')}`, {
      headers: { token },
    });
    const data = await r.json();
    if (!r.ok) return res.status(r.status).json({ error: data.error || `EskomSePush returned ${r.status}` });
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Returns the cached status (never triggers a live call) - fast, and never burns quota just
// because someone has the dashboard open.
app.get('/api/eskom/status', (req, res) => {
  res.json(loadEskomCache() || { fetched: null });
});

async function pollEskomSchedule() {
  const store = loadStore();
  const token = store['eskom-token'];
  const areaId = store['eskom-area-id'];
  if (!token || !areaId) return;
  try {
    const r = await fetch(`${ESKOM_BASE}/area?id=${encodeURIComponent(areaId)}`, {
      headers: { token },
    });
    const data = await r.json();
    if (!r.ok) {
      saveEskomCache({ fetched: new Date().toISOString(), error: data.error || `EskomSePush returned ${r.status}` });
      return;
    }
    saveEskomCache({ fetched: new Date().toISOString(), events: data.events || [], info: data.info || null, error: null });
  } catch (e) {
    saveEskomCache({ fetched: new Date().toISOString(), error: e.message });
  }
}

// Every 2 hours - 12 fetches/day at ~2 credits each keeps comfortably inside the free tier's
// daily allowance even accounting for setup-time area searches using some quota too.
setInterval(() => {
  pollEskomSchedule().catch((e) => console.error('EskomSePush poll error:', e.message));
}, 2 * 60 * 60 * 1000);
setTimeout(() => pollEskomSchedule().catch((e) => console.error('EskomSePush poll error:', e.message)), 15000);

// --- Grid-loss notification (reactive, not polled - EskomSePush's own docs flag the
// topics_nearby endpoint as expensive, 5 credits, "doesn't need to be called often") ---
// Checks grid_connected on the SAME 60s cycle as automation rules (one shared poll, not a
// second one), and only reaches out to EskomSePush on the actual false edge - i.e. once per
// outage, not continuously. Always notifies on the grid loss itself (that's the important
// part); community reports just enrich the message with "is this just me" context when
// available, rather than being a gate that could suppress the one notification that matters.
const GRID_STATE_FILE = '/data/grid-state.json';

function loadGridState() {
  try {
    return JSON.parse(fs.readFileSync(GRID_STATE_FILE, 'utf8'));
  } catch (e) {
    return { lastConnected: null };
  }
}
function saveGridState(state) {
  fs.mkdirSync(path.dirname(GRID_STATE_FILE), { recursive: true });
  fs.writeFileSync(GRID_STATE_FILE, JSON.stringify(state));
}

async function checkGridLoss() {
  const token = process.env.SUPERVISOR_TOKEN;
  if (!token) return;
  const store = loadStore();
  let haLive;
  try {
    haLive = JSON.parse(store['ha-live-config'] || '{}');
  } catch (e) {
    return;
  }
  if (!haLive.useLiveHa || !haLive.haConfig || !haLive.haConfig.gridConnected) return;

  // fetchEntityState only parses numbers - grid_connected is "on"/"off", so read it directly.
  let connected = null;
  try {
    const raw = await fetch(`http://supervisor/core/api/states/${haLive.haConfig.gridConnected}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (raw.ok) {
      const data = await raw.json();
      connected = data.state === 'on';
    }
  } catch (e) {
    return;
  }
  if (connected === null) return;

  const gridState = loadGridState();
  const wasConnected = gridState.lastConnected;
  const justLost = wasConnected === true && connected === false;
  saveGridState({ lastConnected: connected });
  if (!justLost) return;

  // Grid just dropped - check for nearby community reports once, to enrich the message.
  let communityNote = '';
  const eskomToken = store['eskom-token'];
  const loc = eskomToken ? await getLocation() : null;
  if (eskomToken && loc) {
    try {
      const resp = await fetch(`${ESKOM_BASE}/topics_nearby?lat=${loc.lat}&long=${loc.lon}`, { headers: { token: eskomToken } });
      if (resp.ok) {
        const data = await resp.json();
        const topics = data.topics || [];
        const recentPowerReports = topics.filter((t) => {
          const ageMin = (Date.now() - new Date(t.timestamp).getTime()) / 60000;
          return ageMin < 60 && /power|electric|eskom|outage/i.test(t.category || t.body || '');
        });
        communityNote = recentPowerReports.length > 0
          ? ` ${recentPowerReports.length} nearby report(s) suggest this isn't just you.`
          : ' No matching nearby reports yet - could be local to your property.';
      }
    } catch (e) {
      // Community check failing is not a reason to skip the notification itself.
    }
  }

  const notifyService = store['notify-service'];
  if (notifyService) {
    await callHaService(token, 'notify', notifyService, undefined, {
      message: `Grid power has dropped.${communityNote}`,
      title: 'Power Dashboard: grid lost',
    });
  }
}

app.get('/api/ha/notify-services', async (req, res) => {
  const token = process.env.SUPERVISOR_TOKEN;
  if (!token) return res.status(500).json({ error: 'SUPERVISOR_TOKEN not set.' });
  try {
    const r = await fetch('http://supervisor/core/api/services', { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) return res.status(r.status).json({ error: `HA returned ${r.status}` });
    const all = await r.json();
    const notifyDomain = all.find((d) => d.domain === 'notify');
    const services = notifyDomain ? Object.keys(notifyDomain.services) : [];
    res.json({ services });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Appliance daily-energy-cap rules, with a solar-excess override and a hard battery-safety
// floor. Priority order, evaluated fresh each cycle (not purely edge-triggered, since this
// needs to be able to flip back ON again once excess solar reappears, not just fire once):
//   1. Battery below the safety floor -> force off, no exceptions. Protects the battery
//      regardless of what the cap/excess state says.
//   2. Under the daily cap -> leave it alone entirely; this rule only ever acts as a ceiling,
//      never turns anything on by itself.
//   3. At/over the cap: genuine excess solar right now -> allow it to stay on (the whole point
//      of the override - using surplus that would otherwise go unused).
//   4. At/over the cap, no meaningful excess -> force off.
// Only calls the HA service when the DECISION actually changes from last cycle, not every
// time, to avoid repeatedly calling turn_on/turn_off on something already in that state.
async function evaluateApplianceCapRules() {
  const token = process.env.SUPERVISOR_TOKEN;
  if (!token) return;
  const store = loadStore();
  let haLive, rulesConfig;
  try {
    haLive = JSON.parse(store['ha-live-config'] || '{}');
    rulesConfig = JSON.parse(store['automation-rules'] || '{"rules":[]}');
  } catch (e) {
    return;
  }
  if (!haLive.useLiveHa || !haLive.haConfig) return;
  const rules = (rulesConfig.rules || []).filter((r) => r.enabled && r.triggerType === 'applianceEnergyCap');
  if (rules.length === 0) return;

  const pv1 = await fetchEntityState(token, haLive.haConfig.pv1Power);
  const pv2 = await fetchEntityState(token, haLive.haConfig.pv2Power);
  const pv3 = await fetchEntityState(token, haLive.haConfig.pv3Power);
  const pvTotalDirect = await fetchEntityState(token, haLive.haConfig.pvTotalPower);
  const load = await fetchEntityState(token, haLive.haConfig.loadPower);
  const soc = await fetchEntityState(token, haLive.haConfig.batterySoc);
  const pvTotal = pvTotalDirect !== null ? pvTotalDirect : (pv1 || 0) + (pv2 || 0) + (pv3 || 0);
  const excessWatts = load !== null ? pvTotal - load : null;

  const energy = loadApplianceEnergy();
  const automationState = loadAutomationState();

  for (const rule of rules) {
    if (!rule.targetEntities || rule.targetEntities.length === 0 || !rule.applianceKey) continue;
    const applianceEnergy = energy[rule.applianceKey];
    const todayKwh = applianceEnergy ? applianceEnergy.kwh : 0;

    let desiredOff = false;
    if (soc !== null && soc < (rule.batterySafetyFloorPct || 0)) {
      desiredOff = true;
    } else if (todayKwh >= (rule.dailyCapKwh || Infinity)) {
      const hasExcess = excessWatts !== null && excessWatts >= (rule.excessOverrideWatts || 0);
      desiredOff = !hasExcess;
    } else {
      // Under cap and battery fine - this rule has no opinion right now. Clear any leftover
      // decision from a previous day so that later today, if it DOES cross the cap, that's
      // treated as a fresh transition - otherwise a cap-crossing that matches yesterday's
      // last recorded decision would be silently skipped as "no change."
      delete automationState[`applianceCap_${rule.id}`];
      continue;
    }

    const key = `applianceCap_${rule.id}`;
    const lastDecision = automationState[key] ? automationState[key].lastDecision : null;
    const decision = desiredOff ? 'off' : 'on';
    if (decision !== lastDecision) {
      const domain = rule.targetEntities[0].split('.')[0];
      await callHaService(token, domain, desiredOff ? 'turn_off' : 'turn_on', rule.targetEntities);
      automationState[key] = { lastDecision: decision };
    }
  }
  saveAutomationState(automationState);
}

setInterval(() => {
  evaluateAutomationRules().catch((e) => console.error('Automation rules error:', e.message));
  checkGridLoss().catch((e) => console.error('Grid loss check error:', e.message));
  evaluateApplianceCapRules().catch((e) => console.error('Appliance cap rules error:', e.message));
}, 60 * 1000);
setInterval(() => {
  runLightWarningFlashes().catch((e) => console.error('Light warning flash error:', e.message));
}, 3 * 1000);

// ===================== Full backup export / restore =====================
// Everything this add-on stores lives under /data as plain files (storage.json, the inverter
// connection config, warranty records and their receipt files, logs, caches, etc). This backs
// up and restores the lot - rather than hand-picking "important" files and guessing wrong about
// which ones matter - so "Export backup" really means all of it, the same way "Restore from
// backup" in the older Power Dashboard / Solar add-on worked.
const DATA_DIR = '/data';
const PRE_RESTORE_DIR = path.join(DATA_DIR, '_pre_restore_backups'); // auto-snapshot of /data taken just before every restore, so an accidental or wrong restore is itself always reversible - excluded from what a backup itself walks, so this never nests inside its own snapshots
const MAX_PRE_RESTORE_SNAPSHOTS = 5;

function listDataFilesRecursive(dir, base = dir) {
  let results = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return results;
  }
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (fullPath === PRE_RESTORE_DIR) continue; // never back up our own safety-snapshot history
    if (entry.isDirectory()) {
      results = results.concat(listDataFilesRecursive(fullPath, base));
    } else if (entry.isFile()) {
      results.push(path.relative(base, fullPath));
    }
  }
  return results;
}

function buildDataBackupZip() {
  const zip = new AdmZip();
  for (const relPath of listDataFilesRecursive(DATA_DIR)) {
    zip.addFile(relPath.split(path.sep).join('/'), fs.readFileSync(path.join(DATA_DIR, relPath)));
  }
  return zip.toBuffer();
}

// Resolves a zip entry's name safely under /data - rejects anything that would escape it
// (../.. traversal, an absolute path) rather than trusting the archive's own paths, the same
// defence-in-depth already used for warranty file names above.
function safeDataPath(relPath) {
  const resolved = path.normalize(path.join(DATA_DIR, relPath));
  if (resolved !== DATA_DIR && !resolved.startsWith(DATA_DIR + path.sep)) return null;
  return resolved;
}

app.get('/api/backup/export', (req, res) => {
  if (!AdmZip) return res.status(500).json({ error: 'The zip library this needs (adm-zip) is not installed in this image.' });
  try {
    const buffer = buildDataBackupZip();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    res.set('Content-Type', 'application/zip');
    res.set('Content-Disposition', `attachment; filename="deye-solar-backup-${stamp}.zip"`);
    res.send(buffer);
  } catch (e) {
    res.status(500).json({ error: `Could not build the backup: ${e.message}` });
  }
});

// Body: { fileBase64 } - the whole backup zip, base64-encoded (same convention as the warranty
// file uploads above). Writes every file the zip contains into /data, creating folders as
// needed - but only ever adds/overwrites, never deletes something already in /data that the
// backup doesn't happen to mention, so restoring an older backup can't silently wipe out
// something newer than it (e.g. a warranty photo added after the backup was taken).
app.post('/api/backup/restore', (req, res) => {
  if (!AdmZip) return res.status(500).json({ error: 'The zip library this needs (adm-zip) is not installed in this image.' });
  const { fileBase64 } = req.body || {};
  if (!fileBase64) return res.status(400).json({ error: 'No backup file received.' });

  let uploadedBuffer;
  try {
    uploadedBuffer = Buffer.from(fileBase64, 'base64');
  } catch (e) {
    return res.status(400).json({ error: 'Could not decode the uploaded file.' });
  }

  let zip;
  try {
    zip = new AdmZip(uploadedBuffer);
  } catch (e) {
    return res.status(400).json({ error: `That doesn't look like a valid backup zip: ${e.message}` });
  }

  // Safety snapshot of the CURRENT state before anything is overwritten, so this restore can
  // itself be undone. Kept under /data itself (reachable via File editor/Samba/Terminal, same as
  // any other file here) - oldest ones pruned once there are more than a few.
  let snapshotName = null;
  try {
    fs.mkdirSync(PRE_RESTORE_DIR, { recursive: true });
    snapshotName = `pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`;
    fs.writeFileSync(path.join(PRE_RESTORE_DIR, snapshotName), buildDataBackupZip());
    const existing = fs.readdirSync(PRE_RESTORE_DIR).filter((f) => f.startsWith('pre-restore-')).sort();
    for (const old of existing.slice(0, Math.max(0, existing.length - MAX_PRE_RESTORE_SNAPSHOTS))) {
      fs.unlinkSync(path.join(PRE_RESTORE_DIR, old));
    }
  } catch (e) {
    return res.status(500).json({ error: `Stopped before changing anything - couldn't save a safety snapshot of your current data first: ${e.message}` });
  }

  let restoredCount = 0;
  const skipped = [];
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const destPath = safeDataPath(entry.entryName);
    if (!destPath) { skipped.push(`${entry.entryName} (unsafe path, skipped)`); continue; }
    try {
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, entry.getData());
      restoredCount++;
    } catch (e) {
      skipped.push(`${entry.entryName} (${e.message})`);
    }
  }

  res.json({
    restoredCount,
    skipped,
    preRestoreSnapshot: snapshotName,
    warning: 'This add-on needs a restart (Settings → Add-ons → Deye Solar → Restart) for everything just restored to fully take effect - some of what changed is only read into memory on startup.',
  });
});

const distPath = path.join(__dirname, 'dist'); // declared here (before first use below) - also used by the static-serving block further down

// =================== Remote access (Settings > Remote access) ===================
// For viewing this add-on from outside the home network (e.g. a Tailscale Funnel URL pointed at
// this add-on's own external port, per the in-app setup guide) - a bare browser with no
// Tailscale of its own, no X-API-Key header, nothing but the link. Local/ingress access is
// completely unaffected by any of this - see REMOTE_PUBLIC_PATHS and requireApiKeyUnlessIngress
// above. Three layers: (1) password + TOTP code for each enrolled person, confirmed once via a
// scanned QR code before it's usable; (2) once logged in, a 30-day remembered-device cookie so
// it isn't retyped every visit; (3) optionally, Face ID/Touch ID/Windows Hello (WebAuthn) as a
// faster unlock on a device that's already proven itself with (1) at least once. What's served
// here is read-only by construction - no write/config/backup endpoint exists under /api/remote/*
// at all, so there's nothing for this layer to accidentally leave open.
const REMOTE_AUTH_FILE = '/data/remote-auth.json';
const REMOTE_SESSION_DAYS = 30;

function loadRemoteAuth() {
  let store;
  try { store = JSON.parse(fs.readFileSync(REMOTE_AUTH_FILE, 'utf8')); } catch (e) { store = {}; }
  if (!Array.isArray(store.users)) store.users = [];
  if (!Array.isArray(store.sessions)) store.sessions = [];
  if (typeof store.pendingChallenges !== 'object' || !store.pendingChallenges) store.pendingChallenges = {};
  const now = Date.now();
  store.sessions = store.sessions.filter((s) => new Date(s.expiresAt).getTime() > now);
  for (const key of Object.keys(store.pendingChallenges)) {
    if (store.pendingChallenges[key].expiresAt < now) delete store.pendingChallenges[key];
  }
  return store;
}
function saveRemoteAuth(store) {
  fs.mkdirSync(path.dirname(REMOTE_AUTH_FILE), { recursive: true });
  fs.writeFileSync(REMOTE_AUTH_FILE, JSON.stringify(store));
}
function findRemoteUserByName(store, name) {
  const norm = (name || '').trim().toLowerCase();
  return store.users.find((u) => u.name.trim().toLowerCase() === norm);
}
function publicRemoteUser(u, allSessions) {
  return {
    id: u.id, name: u.name, confirmed: u.confirmed, createdAt: u.createdAt,
    isAdmin: !!u.isAdmin,
    webAuthnCount: (u.webAuthnCredentials || []).length,
    sessions: allSessions.filter((s) => s.userId === u.id).map((s) => ({ id: s.id, createdAt: s.createdAt, expiresAt: s.expiresAt, userAgent: s.userAgent })),
  };
}

function getCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

function requireRemoteSession(req, res, next) {
  const token = getCookie(req, 'remote_session');
  if (!token) return res.status(401).json({ error: 'Not logged in.' });
  const store = loadRemoteAuth();
  const session = store.sessions.find((s) => s.token === token);
  if (!session) return res.status(401).json({ error: 'Session expired or signed out - log in again.' });
  const user = store.users.find((u) => u.id === session.userId);
  if (!user) return res.status(401).json({ error: 'Account no longer exists.' });
  req.remoteUser = user;
  next();
}

function issueRemoteSession(res, userId, userAgent) {
  const store = loadRemoteAuth();
  const token = crypto.randomBytes(32).toString('hex');
  const session = {
    id: crypto.randomBytes(8).toString('hex'), token, userId,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + REMOTE_SESSION_DAYS * 24 * 60 * 60 * 1000).toISOString(),
    userAgent: (userAgent || '').slice(0, 200),
  };
  store.sessions.push(session);
  saveRemoteAuth(store);
  res.setHeader('Set-Cookie', `remote_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${REMOTE_SESSION_DAYS * 24 * 60 * 60}`);
}

// rpID has to be exactly the hostname a browser used (no scheme, no port) - derived per-request
// rather than fixed, since every install gets a different Tailscale hostname.
function webAuthnRpId(req) { return req.hostname; }
function webAuthnOrigin(req) { return `${req.protocol}://${req.get('host')}`; }

// --- Local-only user management (adding/revoking people, QR enrollment) ---
// These all ride on the default ingress/X-API-Key gate from requireApiKeyUnlessIngress above -
// deliberately NOT in REMOTE_PUBLIC_PATHS, so creating or listing accounts only ever works from
// inside the home network or with the API key, never from a bare visit to the public URL.
app.get('/api/remote/users', (req, res) => {
  const store = loadRemoteAuth();
  res.json(store.users.map((u) => publicRemoteUser(u, store.sessions)));
});

app.post('/api/remote/users', async (req, res) => {
  if (!otp || !qrcode || !bcrypt) return res.status(500).json({ error: 'Remote access libraries are not installed in this image.' });
  const { name, password } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ error: 'Name is required.' });
  if (!password || password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  const store = loadRemoteAuth();
  if (findRemoteUserByName(store, name)) return res.status(409).json({ error: `"${name}" is already set up - revoke it first if you want to start over.` });
  const secret = await otp.generateSecret({});
  const user = {
    id: 'u_' + crypto.randomBytes(8).toString('hex'),
    name: name.trim(),
    passwordHash: bcrypt.hashSync(password, 10),
    totpSecret: secret,
    confirmed: false,
    isAdmin: false, // view-only by default - see POST /api/remote/users/:id/admin below
    createdAt: new Date().toISOString(),
    webAuthnCredentials: [],
  };
  store.users.push(user);
  saveRemoteAuth(store);
  const otpauth = otp.generateURI({ issuer: 'Deye Solar', label: user.name, secret });
  let qrDataUrl = null;
  try { qrDataUrl = await qrcode.toDataURL(otpauth); } catch (e) { /* manual key entry below still works without the QR image */ }
  res.json({ id: user.id, name: user.name, secret, otpauth, qrDataUrl });
});

app.post('/api/remote/users/:id/confirm', async (req, res) => {
  if (!otp) return res.status(500).json({ error: 'Remote access libraries are not installed in this image.' });
  const store = loadRemoteAuth();
  const user = store.users.find((u) => u.id === req.params.id);
  if (!user) return res.status(404).json({ error: 'No such person.' });
  const { code } = req.body || {};
  if (!(await totpVerify(code, user.totpSecret))) {
    return res.status(400).json({ error: 'Incorrect code - try again (make sure the authenticator app\'s clock is right).' });
  }
  user.confirmed = true;
  saveRemoteAuth(store);
  res.json({ ok: true });
});

// Promotes/demotes a remote-access person between read-only (the default - see "Remote access"
// above, which is deliberately read-only by construction) and full admin, meaning their /remote
// session gets exactly the same access as someone on the home network - every Settings page,
// every write/config/backup endpoint, not just /api/remote/status. Local-only, like the rest of
// user management above: only reachable from inside the home network or with the API key, so a
// remote person can never grant themselves this - only Jon, from Settings, can flip it.
app.post('/api/remote/users/:id/admin', (req, res) => {
  const store = loadRemoteAuth();
  const user = store.users.find((u) => u.id === req.params.id);
  if (!user) return res.status(404).json({ error: 'No such person.' });
  const { isAdmin } = req.body || {};
  user.isAdmin = !!isAdmin;
  saveRemoteAuth(store);
  res.json({ ok: true, isAdmin: user.isAdmin });
});

app.delete('/api/remote/users/:id', (req, res) => {
  const store = loadRemoteAuth();
  const before = store.users.length;
  store.users = store.users.filter((u) => u.id !== req.params.id);
  store.sessions = store.sessions.filter((s) => s.userId !== req.params.id);
  if (store.users.length === before) return res.status(404).json({ error: 'No such person.' });
  saveRemoteAuth(store);
  res.json({ ok: true });
});

app.delete('/api/remote/sessions/:id', (req, res) => {
  const store = loadRemoteAuth();
  const before = store.sessions.length;
  store.sessions = store.sessions.filter((s) => s.id !== req.params.id);
  if (store.sessions.length === before) return res.status(404).json({ error: 'No such session - it may already be expired.' });
  saveRemoteAuth(store);
  res.json({ ok: true });
});

// --- Public: password + TOTP login (the one every person sets up first) ---
app.post('/api/remote/login', async (req, res) => {
  if (!otp || !bcrypt) return res.status(500).json({ error: 'Remote access libraries are not installed in this image.' });
  const { name, password, code } = req.body || {};
  const store = loadRemoteAuth();
  const user = findRemoteUserByName(store, name);
  const generic = () => res.status(401).json({ error: 'Incorrect name, password, or code.' });
  if (!user || !user.confirmed) return generic();
  if (!bcrypt.compareSync(password || '', user.passwordHash)) return generic();
  if (!(await totpVerify(code, user.totpSecret))) return generic();
  issueRemoteSession(res, user.id, req.headers['user-agent']);
  res.json({ ok: true, name: user.name, isAdmin: !!user.isAdmin });
});

app.post('/api/remote/logout', (req, res) => {
  const token = getCookie(req, 'remote_session');
  if (token) {
    const store = loadRemoteAuth();
    store.sessions = store.sessions.filter((s) => s.token !== token);
    saveRemoteAuth(store);
  }
  res.setHeader('Set-Cookie', 'remote_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
});

// --- Public: read-only live status for the /remote dashboard ---
// Reads the SAME sensor.deye_solar_* entities the main Overview tab reads (rather than
// lastInverterSnapshot's raw per-register values directly) so the numbers shown here always
// match what's shown locally - no second, separately-computed "total PV" or sign convention
// that could quietly drift from the real one. pv_total is the one exception: there's no single
// published entity for it (only the per-string pv1/pv2/pv3 ones), so it's summed here exactly
// the way any other consumer of those entities would have to.
app.get('/api/remote/status', requireRemoteSession, async (req, res) => {
  const token = process.env.SUPERVISOR_TOKEN;
  if (!token) return res.status(500).json({ error: 'SUPERVISOR_TOKEN not set on this add-on.' });
  const [soc, pv1, pv2, pv3, load, chargeW, dischargeW, pvToday, loadToday, gridInToday, gridOutToday] = await Promise.all([
    fetchEntityState(token, 'sensor.deye_solar_battery_soc'),
    fetchEntityState(token, 'sensor.deye_solar_pv1_power'),
    fetchEntityState(token, 'sensor.deye_solar_pv2_power'),
    fetchEntityState(token, 'sensor.deye_solar_pv3_power'),
    fetchEntityState(token, 'sensor.deye_solar_load_power'),
    fetchEntityState(token, 'sensor.deye_solar_battery_charge_power'),
    fetchEntityState(token, 'sensor.deye_solar_battery_discharge_power'),
    fetchEntityState(token, 'sensor.deye_solar_pv_energy_today'),
    fetchEntityState(token, 'sensor.deye_solar_load_energy_today'),
    fetchEntityState(token, 'sensor.deye_solar_grid_import_energy_today'),
    fetchEntityState(token, 'sensor.deye_solar_grid_export_energy_today'),
  ]);
  const anyPv = [pv1, pv2, pv3].some((v) => v != null);
  res.json({
    fetched: lastInverterSnapshot.fetched,
    brand: lastInverterSnapshot.brand,
    error: lastInverterSnapshot.error,
    batterySocPct: soc,
    pvNowW: anyPv ? (pv1 || 0) + (pv2 || 0) + (pv3 || 0) : null,
    loadNowW: load,
    batteryChargePowerW: chargeW,
    batteryDischargePowerW: dischargeW,
    pvEnergyTodayKwh: pvToday,
    loadEnergyTodayKwh: loadToday,
    gridImportTodayKwh: gridInToday,
    gridExportTodayKwh: gridOutToday,
  });
});

// --- Public: Face ID / Touch ID / Windows Hello (WebAuthn) ---
// Registering a new one still needs the real password + TOTP code in the SAME request (below) -
// this is an additional fast unlock for a device that's already proven itself, not a second,
// weaker way in.
app.post('/api/remote/webauthn/register-options', async (req, res) => {
  if (!otp || !bcrypt) return res.status(500).json({ error: 'Remote access libraries are not installed in this image.' });
  let simplewebauthn;
  try { simplewebauthn = require('@simplewebauthn/server'); } catch (e) { return res.status(500).json({ error: 'The Face ID/Touch ID library is not installed in this image.' }); }
  const { name, password, code } = req.body || {};
  const store = loadRemoteAuth();
  const user = findRemoteUserByName(store, name);
  const generic = () => res.status(401).json({ error: 'Incorrect name, password, or code.' });
  if (!user || !user.confirmed) return generic();
  if (!bcrypt.compareSync(password || '', user.passwordHash)) return generic();
  if (!(await totpVerify(code, user.totpSecret))) return generic();
  const options = await simplewebauthn.generateRegistrationOptions({
    rpName: 'Deye Solar',
    rpID: webAuthnRpId(req),
    userName: user.name,
    attestationType: 'none',
    excludeCredentials: (user.webAuthnCredentials || []).map((c) => ({ id: c.id, transports: c.transports })),
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred', authenticatorAttachment: 'platform' },
  });
  store.pendingChallenges[user.id] = { challenge: options.challenge, webAuthnUserId: options.user.id, type: 'reg', expiresAt: Date.now() + 5 * 60 * 1000 };
  saveRemoteAuth(store);
  res.json(options);
});

app.post('/api/remote/webauthn/register-verify', async (req, res) => {
  let simplewebauthn;
  try { simplewebauthn = require('@simplewebauthn/server'); } catch (e) { return res.status(500).json({ error: 'The Face ID/Touch ID library is not installed in this image.' }); }
  const { name, response, label } = req.body || {};
  const store = loadRemoteAuth();
  const user = findRemoteUserByName(store, name);
  const pending = user && store.pendingChallenges[user.id];
  if (!user || !pending || pending.type !== 'reg') return res.status(400).json({ error: 'No pending registration for this person - start again.' });
  let verification;
  try {
    verification = await simplewebauthn.verifyRegistrationResponse({
      response, expectedChallenge: pending.challenge, expectedOrigin: webAuthnOrigin(req), expectedRPID: webAuthnRpId(req),
    });
  } catch (e) { return res.status(400).json({ error: `Could not verify: ${e.message}` }); }
  delete store.pendingChallenges[user.id];
  if (!verification.verified || !verification.registrationInfo) { saveRemoteAuth(store); return res.status(400).json({ error: 'Could not verify that registration.' }); }
  const { credential } = verification.registrationInfo;
  user.webAuthnCredentials = user.webAuthnCredentials || [];
  user.webAuthnCredentials.push({
    id: credential.id, publicKey: Buffer.from(credential.publicKey).toString('base64url'), counter: credential.counter,
    transports: credential.transports || [], deviceLabel: (label || 'This device').slice(0, 60), addedAt: new Date().toISOString(),
  });
  saveRemoteAuth(store);
  res.json({ ok: true });
});

app.post('/api/remote/webauthn/login-options', async (req, res) => {
  let simplewebauthn;
  try { simplewebauthn = require('@simplewebauthn/server'); } catch (e) { return res.status(500).json({ error: 'The Face ID/Touch ID library is not installed in this image.' }); }
  const { name } = req.body || {};
  const store = loadRemoteAuth();
  const user = findRemoteUserByName(store, name);
  if (!user || !user.confirmed || !(user.webAuthnCredentials || []).length) {
    return res.status(404).json({ error: 'No Face ID/Touch ID set up for this person yet - log in with the password and code instead.' });
  }
  const options = await simplewebauthn.generateAuthenticationOptions({
    rpID: webAuthnRpId(req),
    allowCredentials: user.webAuthnCredentials.map((c) => ({ id: c.id, transports: c.transports })),
    userVerification: 'preferred',
  });
  store.pendingChallenges[user.id] = { challenge: options.challenge, type: 'auth', expiresAt: Date.now() + 5 * 60 * 1000 };
  saveRemoteAuth(store);
  res.json(options);
});

app.post('/api/remote/webauthn/login-verify', async (req, res) => {
  let simplewebauthn;
  try { simplewebauthn = require('@simplewebauthn/server'); } catch (e) { return res.status(500).json({ error: 'The Face ID/Touch ID library is not installed in this image.' }); }
  const { name, response } = req.body || {};
  const store = loadRemoteAuth();
  const user = findRemoteUserByName(store, name);
  const pending = user && store.pendingChallenges[user.id];
  if (!user || !pending || pending.type !== 'auth') return res.status(400).json({ error: 'No pending sign-in for this person - start again.' });
  const stored = (user.webAuthnCredentials || []).find((c) => c.id === (response && response.id));
  if (!stored) return res.status(400).json({ error: 'That device is not registered for this person.' });
  let verification;
  try {
    verification = await simplewebauthn.verifyAuthenticationResponse({
      response, expectedChallenge: pending.challenge, expectedOrigin: webAuthnOrigin(req), expectedRPID: webAuthnRpId(req),
      credential: { id: stored.id, publicKey: Buffer.from(stored.publicKey, 'base64url'), counter: stored.counter, transports: stored.transports },
    });
  } catch (e) { return res.status(400).json({ error: `Could not verify: ${e.message}` }); }
  delete store.pendingChallenges[user.id];
  if (!verification.verified) { saveRemoteAuth(store); return res.status(400).json({ error: 'Could not verify that sign-in.' }); }
  stored.counter = verification.authenticationInfo.newCounter;
  saveRemoteAuth(store);
  issueRemoteSession(res, user.id, req.headers['user-agent']);
  res.json({ ok: true, name: user.name, isAdmin: !!user.isAdmin });
});

app.get('/remote', (req, res) => {
  res.sendFile(path.join(distPath, 'remote.html'));
});

// --- Serve the built frontend for everything else ---
app.use(express.static(distPath));
app.use((req, res) => {
  res.sendFile(path.join(distPath, 'index.html'));
});

// Must match ingress_port in config.yaml exactly - a mismatch here is a real, previously-hit
// bug (502 Bad Gateway: Supervisor connects to the config.yaml port, finds nothing there if
// this value doesn't match). Don't change one without the other.
const PORT = 8099;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Power dashboard server listening on port ${PORT}`);
});
