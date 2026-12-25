import type { API, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig } from 'homebridge';
import { PurifierAccessory, type AccessoryOptions } from './accessory.js';
import { PurifierClient } from './client.js';
import { normalizeId, type Message } from './protocol.js';

export const PLUGIN_NAME = 'homebridge-atomberg-purifier';
export const PLATFORM_NAME = 'AtombergPurifier';

const READ_ATTEMPTS = 3;
const READ_RETRY_MS = 2_000;
const BEACON_READ_GAP_MS = 10_000;
const MISSED_POLLS = 3;
const MAX_DEVICES = 16;

interface Device {
  id: string;
  name: string;
  ip?: string;
  fixedIp: boolean;
  lastStatus: number;
  lastRead: number;
  available?: boolean;
  view: PurifierAccessory;
}

export class AtombergPurifierPlatform implements DynamicPlatformPlugin {
  private readonly cached = new Map<string, PlatformAccessory>();
  private readonly devices = new Map<string, Device>();
  private readonly configured = new Map<string, { name?: string; ip?: string }>();
  private readonly options: AccessoryOptions;
  private readonly pollMs: number;
  private readonly started = Date.now();
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly log: Logging,
    config: PlatformConfig,
    private readonly api: API,
    private readonly client = new PurifierClient(),
  ) {
    this.options = {
      replaceThreshold: clamp(config.replaceThreshold, 10, 0, 100),
      filterTiles: config.filterTiles === true,
    };
    this.pollMs = clamp(config.pollInterval, 300, 30, 3600) * 1000;
    for (const entry of Array.isArray(config.devices) ? config.devices : []) {
      const id = normalizeId(String(entry?.id ?? ''));
      if (id) {
        this.configured.set(id, { name: entry.name || undefined, ip: entry.ip || undefined });
      } else {
        log.warn(`Ignoring a configured purifier with an invalid device ID: ${entry?.id}`);
      }
    }
    api.on('didFinishLaunching', () => this.start());
    api.on('shutdown', () => {
      clearInterval(this.timer);
      this.client.stop();
    });
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.cached.set(accessory.UUID, accessory);
  }

  private start(): void {
    for (const accessory of this.cached.values()) {
      if (typeof accessory.context.id === 'string') {
        this.addDevice(accessory.context.id, accessory.context.ip);
      }
    }
    for (const [id, { ip }] of this.configured) {
      this.addDevice(id, ip);
    }
    this.client.on('message', (message, address) => this.onMessage(message, address));
    this.client.on('error', error => this.log.error(`Cannot listen for purifiers, retrying: ${error.message}`));
    this.client.on('listening', () => {
      this.log.info('Listening for Atomberg purifiers');
      this.poll();
    });
    this.client.start();
    this.timer = setInterval(() => this.poll(), this.pollMs);
  }

  private onMessage(message: Message, address: string): void {
    const known = this.devices.get(message.id);
    const device = known ?? this.addDevice(message.id, address);
    if (!device) {
      return;
    }
    if (!device.fixedIp && device.ip !== address) {
      device.ip = address;
      device.view.accessory.context.ip = address;
      this.api.updatePlatformAccessories([device.view.accessory]);
    }
    if (message.type === 'beacon') {
      // A new or returning purifier: read it now, not at the next poll.
      if (!device.available && Date.now() - device.lastRead > BEACON_READ_GAP_MS) {
        this.read(device);
      }
      return;
    }
    device.lastStatus = Date.now();
    device.view.update(message.state);
    if (!device.available) {
      device.available = true;
      const { inputTds, outputTds, mode, filters } = message.state;
      this.log.info(`${device.name}: connected. TDS ${inputTds ?? '?'} -> ${outputTds ?? '?'} mg/L, mode ${mode}, filter life ${JSON.stringify(filters)}`);
    }
  }

  private addDevice(id: string, ip?: string): Device | undefined {
    const existing = this.devices.get(id);
    if (existing) {
      return existing;
    }
    const settings = this.configured.get(id);
    if (!settings && this.devices.size >= MAX_DEVICES) {
      return undefined;
    }
    const uuid = this.api.hap.uuid.generate(`${PLUGIN_NAME}:${id}`);
    const cached = this.cached.get(uuid);
    const name = settings?.name ?? cached?.displayName ?? `Water Purifier ${id.slice(-4).toUpperCase()}`;
    const accessory = cached ?? new this.api.platformAccessory(name, uuid);
    accessory.context.id = id;
    accessory.context.ip = settings?.ip ?? ip;
    const device: Device = {
      id, name, ip: accessory.context.ip, fixedIp: settings?.ip !== undefined, lastStatus: 0, lastRead: 0,
      view: new PurifierAccessory(this.api, accessory, id, this.options),
    };
    this.devices.set(id, device);
    if (cached) {
      cached.displayName = name;
      cached.getService(this.api.hap.Service.AccessoryInformation)!
        .updateCharacteristic(this.api.hap.Characteristic.Name, name);
      this.api.updatePlatformAccessories([accessory]);
    } else {
      this.log.info(`Adding ${name}`);
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
    }
    return device;
  }

  /** Polling never stops for a purifier that is offline, and accessories are never removed. */
  private poll(): void {
    for (const device of this.devices.values()) {
      const lastSeen = Math.max(device.lastStatus, this.started);
      if (device.available !== false && Date.now() - lastSeen > MISSED_POLLS * this.pollMs) {
        device.available = false;
        device.view.setUnavailable();
        this.log.warn(`${device.name}: not responding. Still trying.`);
      }
      this.read(device);
    }
  }

  private read(device: Device, attempt = 1): void {
    if (!device.ip) {
      return;
    }
    const sent = Date.now();
    device.lastRead = sent;
    this.client.read(device.ip);
    if (attempt < READ_ATTEMPTS) {
      setTimeout(() => {
        if (device.lastStatus < sent) {
          this.read(device, attempt + 1);
        }
      }, READ_RETRY_MS).unref();
    }
  }
}

function clamp(value: unknown, fallback: number, min: number, max: number): number {
  const number = Number(value ?? fallback);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}
