FROM node:20-alpine
WORKDIR /app

# Build the frontend
COPY app/package.json ./
RUN npm install
COPY app/ ./
RUN npm run build

# Install backend deps (express) into the same node_modules.
# Pinned to the major version this was actually tested against - Express 5's route-matching
# library (path-to-regexp) made a breaking change to wildcard route syntax, so an unpinned
# install here would silently pick up whatever's newest and can break again the same way.
RUN npm install express@5

# node-ble talks Bluetooth LE by making calls over D-Bus to the Home Assistant host's own
# bluetoothd (via the host_dbus: true permission in config.yaml) - it's a pure-JS D-Bus client
# (ships dbus-next itself), not a raw-HCI library, so no bluez/dbus system packages are needed
# in this image itself. Used only for the optional Bluetooth connection method (Deye/Sunsynk);
# the existing WiFi connection doesn't touch this at all.
RUN npm install node-ble@1

# adm-zip builds/reads the full-data-folder backup zip for the "Export backup" / "Restore from
# backup" feature - zero dependencies of its own, pure JS, nothing extra needed in this image.
RUN npm install adm-zip@0.6.1

# Remote access (Settings > Remote access): TOTP 2FA + optional Face ID/Touch ID/Windows Hello
# for whoever reaches this add-on from outside the home network (e.g. via a Tailscale Funnel
# URL) - see server.cjs's "Remote access" section. otplib generates/verifies the 6-digit codes,
# qrcode renders the enrollment QR as a data URI (no network call out to a third-party QR
# service), bcryptjs hashes the password half of each login, @simplewebauthn/server implements
# the actual WebAuthn (Face ID etc.) registration/verification ceremony - all pure JS, no native
# build step, same reasoning as adm-zip above.
RUN npm install otplib@13 qrcode@1 bcryptjs@3 @simplewebauthn/server@14

# Backend server (.cjs - this directory's package.json has "type": "module" for Vite,
# so a plain .js file here would be misread as an ES module and require() would break)
COPY server/server.cjs ./server.cjs

EXPOSE 8099
CMD ["node", "server.cjs"]
