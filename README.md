# Zigbee Console

A self-hosted dashboard for device health and area-based Zigbee security across
multiple Zigbee2MQTT networks. Try the isolated simulation without connecting
to a broker.

![Dashboard with synthetic demonstration devices](docs/dashboard.png)

## Features

- Priority alarm stack, acknowledgement notes and restored-alarm processing.
- Searchable, sortable, paginated issue and healthy-device tables.
- Multiple brokers/base topics, with broker and bridge outage detection.
- Offline, stale, low battery, weak LQI, missing inventory and repeated dropout
  conditions. Global thresholds, device overrides, persistence and hysteresis.
- Timed or indefinite device/category/network shunts. Actual health and history
  remain visible. Expiry rearms a continuing fault once.
- Searchable device report picker, battery/LQI charts, event timelines and CSV export.
- Retirement/restoration, confirmed history deletion and links for moved or
  replacement devices.
- SMTP fault/recovery notifications with duplicate suppression and delivery history.
- Installable PWA with browser push, individual browser removal and delivery history.
- Optional MQTT broker connection monitoring and a bounded live topic log.
- Individual user accounts with feature checkboxes, access presets, per-person
  audit attribution and session revocation.
- Light, Dark and System colour themes, remembered in each browser.
- Residential-style security panel with areas, device zones, Home/Away modes,
  entry/exit delays, bypasses, latched alarm memory and weekly schedules.
- Floor plans with live Zigbee device markers, Health and Security layers,
  Alarm Dash layout import, and a map-only tablet view.
- BMS room monitoring with temperature and humidity limits, live lux readings,
  individual sensor values and out-of-range status.
- Responsive tablet keypad with area LEDs, not-ready zone browsing, code-free
  Away arming and personal four-digit PIN disarming.
- **Force Arm** on the keypad bypasses currently open zones for the Away
  arming cycle and keeps zones waiting for a fresh report under protection.
- Explicit review and confirmation to bypass blocking zones for one area's
  current arm cycle, with assigned-area PIN access for disarming.
- Optional local kiosk page without a dashboard login, restricted to a direct
  local IP address and administrator-selected networks and areas.
- Search devices by name, network or Zigbee identity when configuring a zone;
  assign a zone to one or several areas with independent area arming and alarms.
- Optional security MQTT messages, SMTP alerts and browser push to selected
  registered phones, with independent delivery history and notification links
  that open the Security panel.
- Editable **90-day default retention**. Working alarms, active shunts and current
  configuration survive history cleanup.

Built with React, Vite, Node.js 24, SQLite, MQTT.js and Nodemailer.

## Floor Plan

Open **Floor Plan** in the dashboard. Choose **Edit floor plan** to add a floor,
upload a PNG, JPEG or WebP drawing, and place devices on the map. Search the
inventory for a device, select it, and tap its position. Drag markers to move
them and select **Save floor plan** when finished. Editors can also link a
device marker to an imported door or window.

To monitor a room, choose **Draw room**, tap its corners in order, and select
**Finish room**. Name the room and tick the devices that describe it. You can
also select an imported room and assign its devices. Room assignments work
with or without individual device markers.

After saving, the map shows current temperature, humidity and light readings
with the **Health** layer, and motion, occupancy, presence and configured zone
states with **Security**. Select a room for the individual device readings.
Turn off **Pins** to see just the room view.

To reuse a drawing from Alarm Dash, save its `/api/floorplan/layout` response
as a JSON file and choose **Import Alarm Dash JSON**. This brings across the
drawings, room outlines, labels, and door and window positions. Assign the
devices using the Zigbee inventory after import. Imports and edits are saved
with the app database. Keep exported layout files private.

Use **Health** to locate devices reporting offline, low battery or poor link
quality. Use **Security** to see configured zone states and alarm details. The
available layers follow your account permissions. **Map only** provides a
larger view for a tablet or wall display.

## Health alarm readings

Each alarm shows **At trigger** (the original recorded value or condition) beside
**Now** (the latest fresh reading and its current status). Humidity can therefore
show an alert latched at 77% RH alongside a current 63% RH / Normal reading.
Battery readings use percent and link quality uses LQI. Source/report times are
shown when available. Old records without an original raise event say **Not
recorded**; unavailable, stale or previous-connection measurements are not shown
as current readings. These details do not acknowledge, process or rearm alarms.

## BMS room monitoring

Open **BMS** to see temperature, relative humidity and light levels by room.
Rooms come from Floor Plan device assignments, plus the room names saved in
Device management for devices without a floor-plan room assignment. No drawing
is required. Rooms with the same name on different floors remain separate.
Environment sensors without a room remain visible under **Sensors without a
room**. Choose **Manage rooms** to create or rename a room, search sensors,
select several and move them together. **Assign room** opens the same manager
with that sensor selected. Renaming keeps the room’s limits and humidity alert
identity. Moving replaces room memberships and preserves floor-plan pins. Empty
named rooms can be removed; drawn room outlines stay in the Floor Plan editor.
Room editing requires Device management permission. Concurrent assignment edits
are rejected so another person’s changes cannot be overwritten.

Choose **Edit limits** to set low and high temperature (°C) and humidity (% RH)
limits for each room. Limits start unset; a blank limit is off. Either limit
can be used alone. A reading equal to a limit is within range. Limits persist
in the application database and are included in normal backups. They affect
the BMS status display; they do not send notifications or operate equipment.

Multiple sensors show a minimum–maximum range, and any fresh sensor reading
outside the limits marks that measurement. Expand **Sensor readings** for
individual values, network names and report times. Lux is shown when reported
by a sensor; legacy `illuminance_lux` takes priority over `illuminance`.
Offline, retained-only, expired or previous-connection readings are unavailable.
Temperature, humidity and light can have different reporting times. BMS refreshes
every five seconds and hides readings if its connection to the app is lost.

Viewing BMS requires **Health monitor** access. Editing limits also requires
**Thresholds & retention**. Room assignments retain their existing permissions.

### Humidity warnings and alerts

In **BMS → Humidity warnings & alerts**, enable the all-room policy and save the
two thresholds. Defaults are **Warning at 65% RH** and **Alert above 70% RH**;
monitoring starts disabled. Exactly 70% remains a warning. The policy covers
every room and unassigned humidity sensor, including future sensors. Assigned
room devices share one incident using the highest fresh humidity reading.
Unassigned sensors are monitored individually until assigned to rooms.

The existing health fault persistence and recovery timing apply (initially
120 and 60 seconds). Each room sends one alarm notification per email/browser
channel and stays latched until processed in Health monitor. Severity can increase
without resetting acknowledgement or sending another message. Recovery and later
humidity rises reuse the same unprocessed incident, with no recovery messages.
When humidity is restored, use **Process restored alarm** or **Process all restored**
to clear the latch and allow the next sustained rise to notify. Acknowledgements
and shunts apply; ending a shunt does not rearm a humidity latch.
Alerts appear in **Health monitor** and use the existing enabled email relay
and health browser subscriptions. Email delivery history identifies the room
and measurement; SMTP acceptance does not prove receipt on a phone.

Missing, stale, retained or previous-connection readings neither trigger nor
restore humidity incidents. Pending delivery rechecks current live readings.
Restarting does not replay accepted messages. Disabling the policy suppresses
pending delivery and records a monitoring change rather than claiming recovery.
Room display limits remain separate; the all-room policy controls humidity
warning and alert delivery. Simulation never sends email or browser push.

## Local use

Install Node.js 24 and pnpm 11.25.0, then:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm demo
```

Open <http://127.0.0.1:18920>. Simulation contains 64 synthetic devices, keeps
data in `data/simulation`, and cannot enable real broker or email connections.
To reset it, stop the app and remove only that simulation directory.

`pnpm start` opens a separate live workspace in `data/live` with no brokers and
email disabled. Add each network in Configuration, then enable its connection.
New broker entries start disabled. Simulation databases cannot open as live data.
Existing installations keep their database, credential key, brokers and SMTP
settings when upgrading. Back up the data directory first; do not start a blank
volume over an existing installation.

For development, start the backend and run `pnpm dev` in another terminal. Vite
uses port 18921 and proxies the API to port 18920.

## Docker Compose

```sh
cp .env.example .env
# Set a unique ZIGBEE_HEALTH_PASSWORD of 12–128 characters in .env.
docker compose up --build -d
```

Default binding is loopback on port 18920. For trusted LAN access, set
`BIND_ADDRESS` to the host LAN address and `PUBLIC_HOST` to the hostname or IP
used in the browser. Review port and container/volume names before deployment.
Compose uses an unprivileged process, read-only root filesystem, private data
volume and no Docker socket. Use an authenticated HTTPS reverse proxy for remote
access; do not expose the unencrypted administrative interface to the internet.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Native bind address; Compose uses `0.0.0.0` internally |
| `PORT` | `18920` | Native port; Compose uses `8080` internally |
| `DATA_DIR` | `data/live` or `data/simulation` | Database/key directory |
| `PUBLIC_HOST` | empty | Additional permitted browser hostname(s), comma separated |
| `APP_PASSWORD` | empty | Initial `admin` password; required for first setup outside loopback |
| `TZ` | `UTC` | IANA timezone for displayed timestamps, including DST |
| `BIND_ADDRESS` | `127.0.0.1` | Compose host bind address |
| `APP_PORT` | `18920` | Compose published port |
| `ZIGBEE_HEALTH_PASSWORD` | required | Compose initial `admin` password |

## Users, permissions and sign-in

On first account setup, the app creates username **`admin`** with the configured
`APP_PASSWORD` (or Compose's `ZIGBEE_HEALTH_PASSWORD`). When upgrading from the
shared-password version to the account-based releases, use `admin` and the existing dashboard password.
Existing identity-less sessions are signed out during migration. The database,
device history and notification configuration remain in the same data directory.

The environment password seeds the administrator **once**. After accounts exist,
changing that variable does not change an account password or provide an alternate
login. Use **Your account** to change your own password, or an administrator's
**Users** screen to reset another account. Preserve a working administrator login
and protect the data-directory backup.

Administrators add accounts with an individual username, display name, password
and **Allowed features** checkboxes. Choose an **Access preset** as a starting
point, then adjust the feature checkboxes for that person. New accounts start
with the Viewer preset. Usernames are case-insensitive and cannot be renamed;
display names can be changed. Share initial or reset passwords privately. Each
person can change their own password after signing in.

| Access preset | Starting permissions |
| --- | --- |
| Administrator | Every feature plus user administration; full access is fixed |
| Operator | View health and reports; acknowledge/process alarms and manage shunts |
| Viewer | View device health, alarms and reports |

The following checkboxes are independent except where noted. A non-administrator
whose choices differ from the selected preset is shown as **Custom access**.
The user list and account page show the enabled features and their count.

| Feature checkbox | Access granted |
| --- | --- |
| Health monitor | Device health and the alarm stack |
| History & reports | Event history, device trend reports and report export |
| Acknowledge / process alarms | Acknowledge and process alarms; also enables Health monitor |
| Apply / cancel shunts | Apply and cancel shunts; also enables Health monitor |
| Device records & settings | Device lifecycle, record links, rooms and overrides |
| Brokers & live topic log | Broker configuration and the live topic log |
| Thresholds & retention | Global health thresholds, BMS room limits and retention settings |
| Email settings | Shared SMTP configuration and delivery history |
| App address & global push | Shared HTTPS address and global push settings |
| View security areas & alarms | Area status, zones, security alarm memory and activity |
| Arm / disarm & bypass zones | Manually operate security areas and bypass zones; also enables Security visibility |
| Security setup & alert actions | Configure protection, automated arm/disarm schedules and alert actions; also enables Security visibility |

User administration belongs only to administrators. It cannot be delegated with
a checkbox; selecting every feature for a non-administrator does not grant it.
Administrator checkboxes are checked and locked. At least one enabled
administrator must remain, so the last one cannot be disabled or demoted.

Everyone can manage their own password and notification preferences. Browser
enrolment requires **Health monitor** or **View security areas & alarms**.
Each delivery still requires its matching feature: health notifications need
Health monitor, and security notifications need Security visibility. Removing
one feature suppresses its pending notifications while retaining the browser for
the other feature. Losing both features disables the registration; after access
is restored, enable notifications again from that browser. Turning off Health
monitor also removes acknowledgement and shunt access.

Server-side permission checks apply even if a client manually submits a request.
Alarm acknowledgements, shunts and configuration changes record the acting
username. Accounts are disabled rather than deleted, retaining audit attribution.
Disabling an account ends its sessions, prevents login and stops its browser push
delivery.
Re-enabling an account leaves its old browser subscriptions disabled; that person
can enable notifications again from their browser after signing in.

Administrators can reset passwords and **Sign out everywhere** for a selected
account. A password, access preset or feature-permission change also revokes that
account's existing sessions so the new permissions apply at the next sign-in.
Signing out normally revokes only the current session. Resetting credentials does
not rewrite old audit events or other users' sign-ins.

The login screen offers **Stay signed in for 30 days**, off by default. Without
it, a session lasts up to 12 hours and ends on an app restart. With it, a session
survives restarts for an absolute 30-day period; activity does not extend expiry.
Each session belongs to one enabled user and checks that user's current access.
Account passwords use individually salted password hashes. Only hashes of random
session tokens are stored in SQLite; plaintext passwords and raw session tokens
are not saved there. Cookies are HttpOnly and SameSite=Strict, with Secure on the
configured HTTPS origin. Account and current-access records survive history
retention. Backups include private password hashes and session records.

Cloudflare Access or another authenticated proxy is a separate outer gate. Adding
an app user **does not** add an identity to the proxy's allowlist or grant remote
access through it. Approve and configure any extra proxy identities separately.
Proxy sessions have their own duration and can require a separate login.

### Appearance

Choose **Light**, **Dark** or **System** from the theme control. System follows
the operating system's colour preference. The selected preference is stored in
that browser and applies to the login page, health monitor, reports and dialogs;
changing it does not change another user's browser or the monitoring settings.

The **Health monitor** covers device and broker health. **Security** is a separate
residential-style panel for selected Zigbee devices. New areas start disarmed;
schedules and alert actions start disabled. Administrators have full Security
access. Existing non-administrator accounts keep their current permissions and
receive no Security access automatically. Existing administrator passwords,
stored permissions and remembered sessions are preserved during this upgrade.
See [Security setup and behaviour](docs/security.md).
For a wall tablet, see [Local kiosk setup](docs/kiosk.md). The dedicated kiosk
has its own limited endpoints; the main dashboard still requires sign-in.

## Device identity and lifecycle

Records use their network ID and Zigbee IEEE address. A friendly-name change on
the same network preserves history, settings and alarms. Matching names across
networks remain distinct.

- **Retire** stops collection and monitoring, closes working alarms with a retired
  outcome, suppresses queued notifications and cancels device shunts. History
  remains within retention. Rediscovery does not reactivate the device. This
  does not unpair it from Zigbee2MQTT.
- **Restore** resumes monitoring with a fresh baseline. Old battery, signal and
  availability values do not imply health; a new live report is required.
- **Link previous** connects a retired record to its successor. Moved devices
  must share the same IEEE address; replacement hardware has a different address.
  Reports navigate between records while keeping measurements and alarms
  separate. Links can be removed with an audit reason.
- **Delete history** requires retirement, the current device name, the literal
  `DELETE HISTORY` and a reason. This removes the record's samples, incidents,
  delivery records, device shunts and past events from the current database.
  The retired identity, settings, links and a new deletion audit entry remain
  to prevent automatic rediscovery. Existing backups are unchanged.

Inventory disappearance raises a missing-device condition rather than silently
deleting a record. Retired identities and structural links survive pruning.

## Monitoring and email

The collector subscribes to existing Zigbee2MQTT inventory, state, availability
and events. The health collector publishes no queries, controls, scans or MQTT
will. Read-only broker ACLs are sufficient for health monitoring. If you explicitly
enable a Security MQTT alert, its separate publisher also needs permission to
publish to your chosen event topic. Each broker/base-topic entry represents one
network. Security alerts do not publish device commands or bridge requests.

Retained sensor messages do not establish a live baseline. Non-retained receipt
time is not proof of a newly sampled physical measurement. Source outages suspend
device classification instead of declaring every device offline. Signal is
**LQI**, never invented dBm. Tune timeouts for sleepy devices; availability depends
on your existing bridge configuration.

Configure SMTP in Email. Use TLS/STARTTLS for authenticated SMTP. Acknowledgements
and shunts suppress pending fault messages. An accepted alarm can have one
recovery message. “Accepted” means SMTP acceptance, not inbox delivery. Ambiguous
attempts remain uncertain and are never automatically retried.

### Other MQTT brokers and live logs

Choose **MQTT broker & topic log** for a broker without Zigbee2MQTT. This monitors
the MQTT connection and rejected subscriptions; it does not infer individual
service/device health from arbitrary messages. Leave topic filters empty for
connection-only monitoring, or add up to 20 filters, one per line. For example,
`service/available` or `board/+/state`. Zigbee2MQTT remains the default mode.

**Live log** shows the latest 200 received messages per entry, newest first, with
retained flags, filtering and pause. Logs are held only in memory and clear on
restart, disabling or reconfiguration. Previews are limited to 1,000 characters;
large/binary payloads are omitted and common secret fields are redacted. Redaction
cannot recognise every secret: limit topic scope and review before sharing.
No broad wildcard is selected by default for generic brokers.

MQTT connected and Zigbee inventory/bridge state are displayed separately. A
connected broker with no inventory might use a different base topic or have no
Zigbee2MQTT bridge. A network with device history cannot change mode; add another
entry to preserve its history.

## Installable app and browser notifications

Android Chrome is the primary target. Web Push requires a secure HTTPS origin,
a service worker and an explicit permission grant. The LAN HTTP address remains
usable as a dashboard but cannot enrol normal browser push subscriptions.
The signed-in account needs **Health monitor** or **View security areas & alarms**
to enrol; it receives only the categories it can view. Managing the shared app
address and global push switch requires that separate feature or Administrator
access.

1. Route an HTTPS hostname through your reverse proxy or Cloudflare Tunnel to
   the existing dashboard HTTP origin. Preserve the public `Host` header. Keep
   app account authentication and any existing access protection enabled.
2. In **Configuration → App & notifications**, save that root HTTPS address
   (for example `https://health.example.test`) and enable push delivery. This
   also permits the hostname at the app. Public-host sessions use Secure cookies.
3. Open that HTTPS address in Android Chrome, sign in, choose **Enable on this
   device**, and allow notifications. Give each browser a recognisable label.
4. Use **Send test** for health or **Security preview** for Security and verify
   the notification on your own named phone. The preview raises no alarm. Install via
   Chrome's menu → Add to Home screen → Install, or the in-app Install button
   when Chrome offers it.

The push service receives an encrypted payload; the service worker displays it
without fetching an authenticated API in the background. Tapping it opens the
health monitor or Security panel for the matching category. An expired app/proxy
login may require signing in again. Tapping never acknowledges, shunts, disarms
or resets an alarm. Proxy access rules must allow the
authenticated browser to register the service worker and load its assets; verify
your actual proxy/phone combination after setup.
The manifest link includes credentials for the signed-in browser, including when
an access proxy protects the manifest. Keep that protection enabled; Android
installation still depends on Chrome and the device's installation policies.

Device, area and zone details are omitted by default for lock-screen privacy.
Security push is an explicit per-area alert action: choose **Browser push**, tick
the eligible registered phones and enable the action. New subscriptions receive
future alarms without replaying the current stack. Health fault and optional
recovery notifications follow acknowledgement/shunt rules; Security follows the
separate [area alert rules](docs/security.md#browser-push). The
push service's acceptance does not prove handset delivery. Messages expire after
five minutes; ambiguous outcomes are recorded without automatic retries. Expired
subscriptions are disabled, and can be enabled again from the browser.

Changing the HTTPS app address disables existing subscriptions. Subscriptions
belong to the account that enrolled them; users manage their own browsers and
administrators can manage all browsers. Signing out does not disable push: remove
the browser in notification settings to stop it. Disabling its account also
stops push delivery. Android
permissions, battery restrictions and connectivity affect delivery. Keep SMTP as
a separate fallback where desired. Simulation cannot enrol or send real push.

VAPID signing keys and browser subscription secrets are encrypted using the same
data-directory key as other credentials. Preserve that directory during updates
and backups. No third-party push account or API key is required; the server needs
outbound HTTPS access to the browser's push provider. Supported endpoints include
Chrome/FCM, Firefox, Apple Web Push and Windows push services.

Offline mode displays an explicit connection-unavailable page. Only generic
offline assets are cached; API responses, alarm states and authenticated pages
are never cached by the service worker.

## Storage and backup

SQLite keeps five-minute measurement summaries and individual incident/event
transitions. Cleanup runs hourly. Eligible old history expires under the retention
threshold; working alarms, active shunts and configuration remain independent.
Backup retention is separate.

Broker/SMTP credentials and browser subscription secrets are encrypted with a
separate `secrets.key`; account passwords are stored as salted hashes. Protect the
whole data directory: the database and key together permit credential decryption.
Never commit data, `.env`, backups or real diagnostics.

Create an explicit online backup to a new directory:

```sh
node server/backup.mjs data/live/health.db /private/backups/new-backup
```

It includes the database, matching key and integrity/hash manifest. No schedule
is installed. Restore both `health.db` and `secrets.key` while the app is stopped
and point `DATA_DIR` at that private directory. Keep live/simulation backups separate.

## Development

```sh
pnpm test
pnpm build
```

Tests use synthetic records, loopback brokers and a local SMTP sink. CI also
builds and smoke-tests the container. Real broker and email compatibility depend
on deployment configuration; no production data is included here.

See [CONTRIBUTING.md](CONTRIBUTING.md). Redact addresses, names, credentials and
personal information before sharing issues, logs or screenshots.

## License

[MIT](LICENSE), copyright Zigbee Health contributors. Dependencies retain their
own licenses; see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). No code from
other Zigbee dashboards is included.
