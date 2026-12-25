# homebridge-atomberg-purifier

Shows an Atomberg Intellon water purifier in HomeKit: TDS, filter life and a replace-filter alert.

It works entirely on your local network. **No Atomberg account, API key or cloud connection.** It is read-only: it never changes a purifier setting.

This is an unofficial community project, not affiliated with Atomberg.

## What you get

| Reading | HomeKit service | Apple Home |
|---|---|---|
| Input and output TDS | Light sensor, where **1 lux = 1 mg/L** (HomeKit has no TDS type) | Yes |
| Replace Filter | Contact sensor, **open** when any part is at or below the threshold | Yes, with notifications |
| Life of 8 parts: pre-filter, sediment, pre-carbon, RO, UF, UV lamp, pump, alkaliser | Filter maintenance | May not be shown; use Eve or Controller, or turn on `filterTiles` |
| Mode, lifetime water, water saved, daily average, runtime, tank level | Custom characteristics on Replace Filter | No; use Eve or Controller |

Daily average is the lifetime water count averaged over the last 7 days. The plugin works it out itself, so it appears after the first full day and may differ slightly from the Atomberg app. Water saved is Atomberg's estimate, not a measurement.

Filter life is an estimate from the purifier's own counters. It assumes every part is original, so it is wrong for a part that has been replaced. None of these readings tell you whether water is safe to drink.

## Requirements

- An Intellon that identifies itself as model `W2`, already on your Wi-Fi. Tested with firmware 87.
- Homebridge 1.8 or newer, or 2.x.
- Homebridge must **receive broadcasts** from the purifier's network. The purifier takes requests on UDP 5600 and broadcasts its replies to `255.255.255.255:5625`, which routers do not forward. In Docker, use host networking.

**Purifier on a separate VLAN?** Give the Homebridge machine an interface in that VLAN. It must also be allowed to send UDP 5600 to the purifier.

## Install

In the Homebridge UI, open **Plugins**, search for `homebridge-atomberg-purifier` and install it. Or from a shell, in the Homebridge storage folder:

```sh
npm install homebridge-atomberg-purifier
```

## Configure

```json
{
  "platform": "AtombergPurifier",
  "name": "Atomberg Purifier"
}
```

Purifiers are found automatically. All other settings are optional:

| Setting | Default | Meaning |
|---|---|---|
| `pollInterval` | `300` | Seconds between readings |
| `replaceThreshold` | `10` | Replace Filter opens at or below this % |
| `filterTiles` | `false` | Adds one humidity sensor per part so its remaining % shows in Apple Home |
| `devices` | `[]` | `{ "id": "<Wi-Fi MAC>", "name": "Kitchen Purifier", "ip": "192.0.2.10" }` to set a name or fixed address |

After three missed polls the sensors show No Response. The plugin keeps trying and never removes an accessory by itself.

## Credits

The protocol work is by [ha-atomberg-water-purifier-local](https://github.com/dtechterminal/ha-atomberg-water-purifier-local), with the tank level field from [AtombergHA](https://github.com/ankur-dm/AtombergHA). Both are MIT licensed; see [NOTICE](NOTICE).

## Development

```sh
npm ci
npm test
```

### Releasing

1. On `main`, bump the version (`npm version <x.y.z> --no-git-tag-version`) and add a `CHANGELOG.md` entry.
2. Merge `main` into `release` and push. GitHub Actions tests, publishes to npm and creates the GitHub release.
