import type { API, Characteristic, CharacteristicValue, PlatformAccessory, Service, WithUUID } from 'homebridge';
import { dailyAverage, record, restore } from './history.js';
import { FILTERS, type PurifierState } from './protocol.js';

type CharacteristicType = WithUUID<new () => Characteristic>;
type Getter = (state: PurifierState) => CharacteristicValue | undefined;

export interface AccessoryOptions {
  replaceThreshold: number;
  filterTiles: boolean;
}

/** Extra readings with no HomeKit equivalent. Eve and Controller show these; Apple Home does not. */
function extraCharacteristics(api: API) {
  const { Characteristic, Formats, Perms } = api.hap;
  const make = (name: string, uuid: string, unit?: string): CharacteristicType => {
    const type = class extends Characteristic {
      static readonly UUID = uuid;
      constructor() {
        super(name, uuid, {
          format: unit ? Formats.FLOAT : Formats.STRING,
          perms: [Perms.PAIRED_READ, Perms.NOTIFY],
          ...(unit ? { unit, minValue: 0, maxValue: 10_000_000, minStep: 0.1 } : {}),
        });
        this.value = this.getDefaultValue();
      }
    };
    return type as unknown as CharacteristicType;
  };
  return {
    mode: make('Purification Mode', '6E0B1A01-7C3E-4B52-9D0E-A7B1C5D2E301'),
    lifetimeWater: make('Lifetime Water', '6E0B1A02-7C3E-4B52-9D0E-A7B1C5D2E301', 'L'),
    waterSaved: make('Water Saved', '6E0B1A03-7C3E-4B52-9D0E-A7B1C5D2E301', 'L'),
    tankLevel: make('Tank Level', '6E0B1A04-7C3E-4B52-9D0E-A7B1C5D2E301', 'L'),
    runtime: make('Runtime', '6E0B1A05-7C3E-4B52-9D0E-A7B1C5D2E301', 'h'),
    dailyAverage: make('Daily Average', '6E0B1A06-7C3E-4B52-9D0E-A7B1C5D2E301', 'L'),
  };
}

export class PurifierAccessory {
  private state?: PurifierState;
  private average?: number;
  private showAverage?: () => void;
  private readonly bindings: { service: Service; type: CharacteristicType; get: Getter }[] = [];
  private readonly sensors: Service[] = [];

  constructor(
    private readonly api: API,
    readonly accessory: PlatformAccessory,
    id: string,
    options: AccessoryOptions,
  ) {
    const { Service: S, Characteristic: C } = api.hap;
    const extra = extraCharacteristics(api);
    const due = (life: number | undefined) => life !== undefined && life <= options.replaceThreshold;

    accessory.getService(S.AccessoryInformation)!
      .setCharacteristic(C.Manufacturer, 'Atomberg')
      .setCharacteristic(C.Model, 'Intellon (W2)')
      .setCharacteristic(C.SerialNumber, id);

    const input = this.sensor(S.LightSensor, 'Input TDS', 'input-tds');
    this.bind(input, C.CurrentAmbientLightLevel, s => lux(s.inputTds));
    const output = this.sensor(S.LightSensor, 'Output TDS', 'output-tds');
    this.bind(output, C.CurrentAmbientLightLevel, s => lux(s.outputTds));

    const replace = this.sensor(S.ContactSensor, 'Replace Filter', 'replace-filter');
    this.bind(replace, C.ContactSensorState, s => {
      const lives = Object.values(s.filters).filter(life => life !== undefined);
      return lives.length === 0 ? undefined : lives.some(due)
        ? C.ContactSensorState.CONTACT_NOT_DETECTED
        : C.ContactSensorState.CONTACT_DETECTED;
    });
    this.bind(replace, extra.mode, s => s.mode);
    this.bind(replace, extra.lifetimeWater, s => s.lifetimeWater);
    this.bind(replace, extra.waterSaved, s => s.waterSaved);
    this.bind(replace, extra.tankLevel, s => s.tankLevel);
    this.bind(replace, extra.runtime, s => s.runtime);
    // Added once there is a full day of data, so it never shows as an error or a false zero.
    this.showAverage = () => this.bind(replace, extra.dailyAverage, () => this.average);

    for (const { key, name } of FILTERS) {
      const filter = this.service(S.FilterMaintenance, name, `filter-${key}`);
      this.bind(filter, C.FilterLifeLevel, s => s.filters[key]);
      this.bind(filter, C.FilterChangeIndication, s => s.filters[key] === undefined ? undefined : due(s.filters[key])
        ? C.FilterChangeIndication.CHANGE_FILTER
        : C.FilterChangeIndication.FILTER_OK);

      const tile = accessory.getServiceById(S.HumiditySensor, `tile-${key}`);
      if (options.filterTiles) {
        this.bind(this.sensor(S.HumiditySensor, `${name} Life`, `tile-${key}`), C.CurrentRelativeHumidity, s => s.filters[key]);
      } else if (tile) {
        accessory.removeService(tile);
      }
    }
  }

  update(state: PurifierState, now = Date.now()): void {
    const { Characteristic: C, Service: S } = this.api.hap;
    this.state = state;
    this.updateAverage(state.lifetimeWater, now);
    if (/\d/.test(state.firmware)) {
      this.accessory.getService(S.AccessoryInformation)!.updateCharacteristic(C.FirmwareRevision, state.firmware);
    }
    for (const { service, type, get } of this.bindings) {
      const value = get(state);
      if (value !== undefined) {
        service.updateCharacteristic(type, value);
      }
    }
    this.setActive(true);
  }

  private updateAverage(litres: number | undefined, now: number): void {
    if (litres === undefined) {
      return;
    }
    const { context } = this.accessory;
    const stored = restore(context.water);
    const samples = record(stored, litres, now);
    if (samples !== stored) {
      context.water = samples;
      this.api.updatePlatformAccessories([this.accessory]);
    }
    this.average = dailyAverage(samples, litres, now);
    if (this.average !== undefined) {
      this.showAverage?.();
      this.showAverage = undefined;
    }
  }

  setUnavailable(): void {
    this.state = undefined;
    this.setActive(false);
  }

  private setActive(active: boolean): void {
    for (const service of this.sensors) {
      service.updateCharacteristic(this.api.hap.Characteristic.StatusActive, active);
    }
  }

  private service(type: WithUUID<typeof Service>, name: string, subtype: string): Service {
    const { Characteristic: C } = this.api.hap;
    const existing = this.accessory.getServiceById(type, subtype);
    if (existing) {
      return existing;
    }
    const service = this.accessory.addService(type, name, subtype);
    service.addOptionalCharacteristic(C.ConfiguredName);
    service.setCharacteristic(C.ConfiguredName, name);
    return service;
  }

  private sensor(type: WithUUID<typeof Service>, name: string, subtype: string): Service {
    const service = this.service(type, name, subtype);
    service.updateCharacteristic(this.api.hap.Characteristic.StatusActive, false);
    this.sensors.push(service);
    return service;
  }

  private bind(service: Service, type: CharacteristicType, get: Getter): void {
    this.bindings.push({ service, type, get });
    if (!service.characteristics.some(c => c.UUID === type.UUID)) {
      service.addOptionalCharacteristic(type);
    }
    service.getCharacteristic(type)!.onGet(() => {
      const value = this.state && get(this.state);
      if (value === undefined) {
        // Shows "No Response" instead of presenting an old or invented reading.
        throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
      }
      return value;
    });
  }
}

/** HomeKit has no TDS type, so 1 lux stands for 1 mg/L. HomeKit's minimum is 0.0001 lux. */
function lux(tds: number | undefined): number | undefined {
  return tds === undefined ? undefined : Math.min(100_000, Math.max(0.0001, Math.round(tds)));
}
