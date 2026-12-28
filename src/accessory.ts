import type { CharacteristicValue, PlatformAccessory, Service } from 'homebridge';
import type { MagicHomePlatform } from './platform.js';
import { CHARACTERISTIC_TIMEOUT_MS } from './settings.js';
import { MagicHomeTransport, PowerSession, hsvToRgb, outputBrightness } from './transport.js';
import type { CachedDeviceContext, Capability, DeviceState, DiscoveredDevice } from './types.js';

function rgbToHsv(red: number, green: number, blue: number): [number, number, number] {
  const [r, g, b] = [red, green, blue].map(value => value / 255) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
  let hue = 0;
  if (delta && max === r) hue = 60 * (((g - b) / delta) % 6);
  else if (delta && max === g) hue = 60 * (((b - r) / delta) + 2);
  else if (delta) hue = 60 * (((r - g) / delta) + 4);
  if (hue < 0) hue += 360;
  return [hue, max === 0 ? 0 : delta / max * 100, max * 100];
}

export class MagicHomeAccessory {
  private service!: Service;
  private queue: Promise<void> = Promise.resolve();
  private powerSession = new PowerSession();
  private lastExchange = 0;
  private deadline = 0;
  private generation = 0;
  private batch: { changes: Map<string, () => void>; done: Promise<void> } | undefined;
  private b6: boolean;
  private sequence = 0;
  private hue = 0;
  private saturation = 0;
  private hasColour = false;
  private brightness = 100;
  private colorTemperature = 250;
  private whiteMode = false;
  private capability: Capability;
  private disabledReason: string | undefined;
  private refreshPromise: Promise<DeviceState> | undefined;

  constructor(
    private readonly platform: MagicHomePlatform,
    private readonly accessory: PlatformAccessory<CachedDeviceContext>,
    private device: DiscoveredDevice,
    initialState?: DeviceState,
  ) {
    this.b6 = (initialState ?? accessory.context).b6 === true;
    this.capability = initialState?.capability ?? accessory.context.capability ?? 'unknown';
    if (initialState) this.applyState(initialState);
    const { Service, Characteristic } = platform;
    const accessoryName = device.name ?? accessory.displayName;
    accessory.getService(Service.AccessoryInformation)!
      .setCharacteristic(Characteristic.Name, accessoryName)
      .setCharacteristic(Characteristic.Manufacturer, 'MagicHome / LEDnet')
      .setCharacteristic(Characteristic.Model, this.modelLabel(device))
      .setCharacteristic(Characteristic.SerialNumber, device.mac ?? accessory.context.stableId);
    this.configureService();
  }

  private configureService(): void {
    const { Service, Characteristic } = this.platform;
    const serviceType = this.capability === 'switch' ? Service.Switch : Service.Lightbulb;
    const obsoleteType = this.capability === 'switch' ? Service.Lightbulb : Service.Switch;
    const obsolete = this.accessory.getService(obsoleteType);
    if (obsolete) this.accessory.removeService(obsolete);
    this.service = this.accessory.getService(serviceType) ?? this.accessory.addService(serviceType);
    const accessoryName = this.device.name ?? this.accessory.displayName;
    this.service.setCharacteristic(Characteristic.Name, accessoryName);
    this.service.getCharacteristic(Characteristic.On)
      .onGet(async () => (await this.refresh()).on)
      .onSet(async value => this.enqueue(() => this.execute(transport => transport.setPower(Boolean(value)), 1, true)));
    this.syncOptionalCharacteristics();
  }

  private syncOptionalCharacteristics(): void {
    const { Characteristic } = this.platform;
    const supportsBrightness = this.capability !== 'switch';
    const supportsColor = ['rgb', 'rgbw', 'rgbcct'].includes(this.capability);
    const supportsTemperature = ['rgbcct', 'cct'].includes(this.capability);
    if (supportsBrightness) {
      this.service.getCharacteristic(Characteristic.Brightness)
        .onGet(async () => {
          const state = await this.refresh();
          if (state.unavailableColor && this.hasColour) return this.brightness;
          if (state.brightness === undefined) throw this.platform.serviceCommunicationError();
          return state.brightness;
        })
        .onSet(value => this.change('brightness', () => { this.brightness = Number(value); }));
    } else {
      this.removeCharacteristic(Characteristic.Brightness);
    }
    if (supportsColor) {
      this.service.getCharacteristic(Characteristic.Hue)
        .onGet(async () => { await this.refreshColour(); return this.hue; })
        .onSet(value => this.change('hue', () => {
          this.hue = Number(value);
          this.whiteMode = this.capability === 'rgbw' && this.saturation <= 1;
        }));
      this.service.getCharacteristic(Characteristic.Saturation)
        .onGet(async () => { await this.refreshColour(); return this.saturation; })
        .onSet(value => this.change('saturation', () => {
          this.saturation = Number(value);
          this.whiteMode = this.capability === 'rgbw' && this.saturation <= 1;
        }));
    } else {
      this.removeCharacteristic(Characteristic.Hue);
      this.removeCharacteristic(Characteristic.Saturation);
    }
    if (supportsTemperature) {
      this.service.getCharacteristic(Characteristic.ColorTemperature)
        .onGet(async () => { await this.refresh(); return this.colorTemperature; })
        .onSet((value: CharacteristicValue) => this.change('temperature', () => {
          this.colorTemperature = Math.max(140, Math.min(500, Number(value)));
          this.whiteMode = true;
        }));
    } else {
      this.removeCharacteristic(Characteristic.ColorTemperature);
    }
  }

  private removeCharacteristic(type: typeof this.platform.Characteristic.Brightness): void {
    if (this.service.testCharacteristic(type)) this.service.removeCharacteristic(this.service.getCharacteristic(type));
  }

  update(device: DiscoveredDevice, state?: DeviceState): void {
    if (device.host !== this.device.host || device.colorOrder !== this.device.colorOrder
        || (state && (state.capability !== this.capability || !!state.b6 !== this.b6))) this.invalidate();
    this.device = device;
    this.disabledReason = undefined;
    const { Service, Characteristic } = this.platform;
    const accessoryName = device.name ?? this.accessory.displayName;
    this.accessory.displayName = accessoryName;
    this.accessory.getService(Service.AccessoryInformation)!
      .setCharacteristic(Characteristic.Name, accessoryName)
      .setCharacteristic(Characteristic.Model, this.modelLabel(device));
    this.service.setCharacteristic(Characteristic.Name, accessoryName);
    if (state) {
      const serviceTypeChanged = (this.capability === 'switch') !== (state.capability === 'switch');
      const capabilityChanged = this.capability !== state.capability;
      this.capability = state.capability;
      this.applyState(state);
      if (serviceTypeChanged) this.configureService();
      else if (capabilityChanged) this.syncOptionalCharacteristics();
    }
  }

  private modelLabel(device: DiscoveredDevice): string {
    const type = device.deviceType === 'led-strip' ? 'LED Strip' : device.deviceType === 'lightbulb' ? 'Lightbulb' : undefined;
    return [type, device.model].filter(Boolean).join(' · ') || 'LAN controller';
  }

  disable(reason: string): void {
    this.invalidate();
    this.disabledReason = reason;
  }

  private invalidate(): void {
    this.powerSession.close();
    this.powerSession = new PowerSession();
    this.generation++;
    this.batch = undefined;
    this.refreshPromise = undefined;
  }

  // Reads and power writes are ordering barriers. Never replay queued commands
  // after a controller was disabled or its address changed.
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    if (this.disabledReason) return Promise.reject(this.platform.serviceCommunicationError());
    this.batch = undefined;
    this.refreshPromise = undefined;
    const generation = this.generation;
    const deadline = Date.now() + 2500;
    const task = this.queue.then(async () => {
      if (this.disabledReason || generation !== this.generation || Date.now() + 200 >= deadline) {
        throw this.platform.serviceCommunicationError();
      }
      this.deadline = deadline;
      return operation();
    });
    this.queue = task.then(() => undefined, () => undefined);
    return task;
  }

  private change(field: string, apply: () => void): Promise<void> {
    if (this.disabledReason) return Promise.reject(this.platform.serviceCommunicationError());
    if (!this.batch) {
      const changes = new Map<string, () => void>();
      const ready = new Promise<void>(resolve => setTimeout(resolve, 35));
      const generation = this.generation;
      const done = this.enqueue(async () => {
        await ready;
        if (generation !== this.generation) throw this.platform.serviceCommunicationError();
        if (this.batch?.changes === changes) this.batch = undefined;
        if (this.b6 && !this.hasColour && !['hue', 'saturation', 'brightness'].every(k => changes.has(k))) {
          throw this.platform.serviceCommunicationError();
        }
        for (const update of changes.values()) update();
        await this.sendCurrentOutput();
      });
      const batch = { changes, done };
      this.batch = batch;
      const clear = () => { if (this.batch === batch) this.batch = undefined; };
      void done.then(clear, clear);
    }
    // Reinsert to preserve the last selected mode when RGB and CCT alternate.
    this.batch.changes.delete(field);
    this.batch.changes.set(field, apply);
    return this.batch.done;
  }

  private transport(attempts: number): MagicHomeTransport {
    const budget = Math.max(1, Math.floor((this.deadline - Date.now()) / attempts));
    return new MagicHomeTransport(this.device.host, {
      powerSession: this.powerSession,
      ...this.platform.transportOptions(Math.min(CHARACTERISTIC_TIMEOUT_MS, budget)),
      ...(this.device.colorOrder ? { colorOrder: this.device.colorOrder } : {}),
    });
  }

  private async refreshColour(): Promise<void> {
    const state = await this.refresh();
    if (state.unavailableColor && !this.hasColour) throw this.platform.serviceCommunicationError();
  }

  private refresh(): Promise<DeviceState> {
    if (this.refreshPromise) return this.refreshPromise;
    const pending = this.enqueue(async () => {
      let state = await this.execute(transport => transport.queryState(), 2);
      if (state.capability !== this.capability) {
        state = { ...state, capability: this.capability, brightness: outputBrightness(
          this.capability, state.red, state.green, state.blue, state.warmWhite, state.coolWhite,
        ) };
      }
      this.applyState(state);
      return state;
    });
    this.refreshPromise = pending;
    const clear = (): void => {
      if (this.refreshPromise === pending) this.refreshPromise = undefined;
    };
    void pending.then(clear, clear);
    return pending;
  }

  private applyState(state: DeviceState): void {
    this.b6 = state.b6 === true;
    if (state.unavailableColor || state.brightness === undefined) return;
    this.hasColour = true;
    if (this.b6) {
      this.hue = state.raw[11]! * 2 % 360;
      this.saturation = state.raw[12]!;
      this.brightness = state.brightness;
      this.whiteMode = false;
      return;
    }
    const rgbMaximum = Math.max(state.red, state.green, state.blue);
    const whiteMaximum = Math.max(state.warmWhite, state.coolWhite);
    if (rgbMaximum > 0) [this.hue, this.saturation] = rgbToHsv(state.red, state.green, state.blue);
    this.brightness = state.brightness;
    this.whiteMode = state.capability === 'cct' || whiteMaximum > rgbMaximum;
    const whiteTotal = state.warmWhite + state.coolWhite;
    if (whiteTotal > 0) this.colorTemperature = Math.round(140 + (state.warmWhite / whiteTotal) * 360);
  }

  private async sendCurrentOutput(): Promise<void> {
    if (this.capability === 'cct' || (this.capability === 'rgbcct' && this.whiteMode)) await this.sendWhite();
    else await this.sendColor();
  }

  private async sendColor(): Promise<void> {
    if (this.b6) {
      const sequence = this.sequence;
      this.sequence = (sequence + 1) % 255;
      await this.execute(transport => transport.setB6Color(sequence, this.hue, this.saturation, this.brightness));
      this.hasColour = true;
      return;
    }
    const useRgbwWhite = this.capability === 'rgbw' && this.whiteMode;
    const [red, green, blue] = useRgbwWhite ? [0, 0, 0] : hsvToRgb(this.hue, this.saturation, this.brightness);
    await this.execute(transport => transport.setColor(this.capability, {
      red,
      green,
      blue,
      warmWhite: useRgbwWhite ? this.brightness * 2.55 : 0,
    }));
  }

  private async sendWhite(): Promise<void> {
    const ratio = (this.colorTemperature - 140) / 360;
    const total = Math.round(255 * this.brightness / 100);
    const warm = Math.round(total * ratio);
    await this.execute(transport => transport.setColor(this.capability, {
      red: 0,
      green: 0,
      blue: 0,
      warmWhite: warm,
      coolWhite: total - warm,
    }));
  }

  private async execute<T>(operation: (transport: MagicHomeTransport) => Promise<T>, attempts = 1, power = false): Promise<T> {
    if (this.disabledReason) throw this.platform.serviceCommunicationError();
    const generation = this.generation;
    const session = this.powerSession;
    if (!power) session.close();
    const gap = 45 - (Date.now() - this.lastExchange);
    if (gap > 0) await new Promise(resolve => setTimeout(resolve, gap));
    const valid = () => generation === this.generation && !this.disabledReason;
    for (let attempt = 0; ; attempt++) {
      if (!valid() || this.deadline - Date.now() < 100) throw this.platform.serviceCommunicationError();
      try {
        const result = await operation(this.transport(attempts));
        if (valid()) return result;
      } catch (error) {
        if (!valid()) throw this.platform.serviceCommunicationError();
        session.close();
        if (attempt || this.deadline - Date.now() < 320) {
          const kind = power ? 'power' : attempts === 2 ? 'status' : 'output';
          const reason = error instanceof Error ? error.message : String(error);
          this.platform.deviceWentOffline(this.accessory, this.device,
            new Error(`${kind} failed after ${attempt + 1} attempt(s): ${reason}`));
          throw this.platform.serviceCommunicationError();
        }
        await new Promise(resolve => setTimeout(resolve, 120));
      } finally {
        this.lastExchange = Date.now();
        if (!valid()) session.close();
      }
      if (!valid()) throw this.platform.serviceCommunicationError();
    }
  }
}
