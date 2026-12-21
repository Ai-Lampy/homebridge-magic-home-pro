import type { CharacteristicValue, PlatformAccessory } from 'homebridge';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MagicHomeAccessory } from '../src/accessory.js';
import type { MagicHomePlatform } from '../src/platform.js';
import { MagicHomeTransport } from '../src/transport.js';
import type { CachedDeviceContext, Capability, DeviceState, DiscoveredDevice } from '../src/types.js';

class FakeCharacteristic {
  getter?: () => CharacteristicValue | Promise<CharacteristicValue>;
  setter?: (value: CharacteristicValue) => void | Promise<void>;
  onGet(handler: () => CharacteristicValue | Promise<CharacteristicValue>): this { this.getter = handler; return this; }
  onSet(handler: (value: CharacteristicValue) => void | Promise<void>): this { this.setter = handler; return this; }
}

class FakeService {
  readonly characteristics = new Map<unknown, FakeCharacteristic>();
  readonly values = new Map<unknown, unknown>();
  setCharacteristic(type: unknown, value: unknown): this { this.values.set(type, value); return this; }
  getCharacteristic(type: unknown): FakeCharacteristic {
    const characteristic = this.characteristics.get(type) ?? new FakeCharacteristic();
    this.characteristics.set(type, characteristic);
    return characteristic;
  }
  testCharacteristic(type: unknown): boolean { return this.characteristics.has(type); }
  removeCharacteristic(characteristic: FakeCharacteristic): void {
    for (const [type, value] of this.characteristics) {
      if (value === characteristic) this.characteristics.delete(type);
    }
  }
}

const Service = { AccessoryInformation: 'information', Lightbulb: 'lightbulb', Switch: 'switch' };
const Characteristic = {
  Manufacturer: 'manufacturer', Model: 'model', SerialNumber: 'serial', Name: 'name', On: 'on',
  Brightness: 'brightness', Hue: 'hue', Saturation: 'saturation', ColorTemperature: 'temperature',
};

class FakeHapStatusError extends Error {
  constructor(readonly hapStatus: number) { super(`HAP status ${hapStatus}`); }
}

function state(
  capability: Capability,
  values: Partial<Pick<DeviceState, 'red' | 'green' | 'blue' | 'warmWhite' | 'coolWhite' | 'brightness'>> = {},
): DeviceState {
  return {
    on: false,
    brightness: values.brightness ?? 39,
    red: values.red ?? 100,
    green: values.green ?? 0,
    blue: values.blue ?? 0,
    warmWhite: values.warmWhite ?? 0,
    coolWhite: values.coolWhite ?? 0,
    raw: Buffer.alloc(14),
    query: 'current',
    capability,
    firmwareBytes: '814124614110',
  };
}

function harness(capability: Capability, initialState = state(capability)) {
  const services = new Map<unknown, FakeService>([[Service.AccessoryInformation, new FakeService()]]);
  const platform = {
    Service,
    Characteristic,
    transportOptions: vi.fn((maxTimeoutMs?: number) => ({ ...(maxTimeoutMs ? { timeoutMs: maxTimeoutMs } : {}) })),
    deviceWentOffline: vi.fn(),
    serviceCommunicationError: () => new FakeHapStatusError(-70402),
  } as unknown as MagicHomePlatform;
  const context: CachedDeviceContext = {
    schemaVersion: 1,
    stableId: 'mac:A405FD896051',
    host: '192.168.1.58',
    mac: 'A405FD896051',
    capability,
  };
  const accessory = {
    context,
    displayName: 'Test Controller',
    UUID: 'test-uuid',
    getService: (type: unknown) => services.get(type),
    addService: (type: unknown) => {
      const service = new FakeService();
      services.set(type, service);
      return service;
    },
    removeService: (service: FakeService) => {
      for (const [type, candidate] of services) if (candidate === service) services.delete(type);
    },
  } as unknown as PlatformAccessory<CachedDeviceContext>;
  const device: DiscoveredDevice = {
    host: context.host,
    mac: context.mac,
    source: 'discovery',
    sources: ['discovery'],
  };
  return { accessory, device, handler: new MagicHomeAccessory(platform, accessory, device, initialState), platform, services };
}

afterEach(() => vi.restoreAllMocks());

describe('accessory capability behaviour', () => {
  it('removes cached colour controls when a controller is identified as a dimmer', () => {
    const { accessory, device, handler, services } = harness('rgbcct');
    const lightbulb = services.get(Service.Lightbulb)!;
    expect(lightbulb.testCharacteristic(Characteristic.Hue)).toBe(true);
    expect(lightbulb.testCharacteristic(Characteristic.ColorTemperature)).toBe(true);

    handler.update(device, state('dimmer'));

    expect(lightbulb.testCharacteristic(Characteristic.Brightness)).toBe(true);
    expect(lightbulb.testCharacteristic(Characteristic.Hue)).toBe(false);
    expect(lightbulb.testCharacteristic(Characteristic.Saturation)).toBe(false);
    expect(lightbulb.testCharacteristic(Characteristic.ColorTemperature)).toBe(false);

    handler.update({ ...device, name: 'Kitchen LEDs' }, state('dimmer'));
    expect(accessory.displayName).toBe('Kitchen LEDs');
    expect(services.get(Service.AccessoryInformation)!.values.get(Characteristic.Name)).toBe('Kitchen LEDs');
    expect(lightbulb.values.get(Characteristic.Name)).toBe('Kitchen LEDs');
  });

  it('replaces Switch and Lightbulb services when the effective capability changes', () => {
    const { device, handler, services } = harness('switch');
    expect(services.has(Service.Switch)).toBe(true);
    expect(services.has(Service.Lightbulb)).toBe(false);

    handler.update(device, state('rgb'));
    expect(services.has(Service.Switch)).toBe(false);
    expect(services.has(Service.Lightbulb)).toBe(true);
    expect(services.get(Service.Lightbulb)!.testCharacteristic(Characteristic.Hue)).toBe(true);

    handler.update(device, state('switch'));
    expect(services.has(Service.Lightbulb)).toBe(false);
    expect(services.has(Service.Switch)).toBe(true);
    expect(services.get(Service.Switch)!.testCharacteristic(Characteristic.Brightness)).toBe(false);
  });

  it('keeps RGBW colour and white output mutually exclusive', async () => {
    const setColor = vi.spyOn(MagicHomeTransport.prototype, 'setColor').mockResolvedValue();
    const { services } = harness('rgbw', state('rgbw', { brightness: 50, red: 128 }));
    const lightbulb = services.get(Service.Lightbulb)!;

    await lightbulb.getCharacteristic(Characteristic.Saturation).setter?.(100);
    expect(setColor).toHaveBeenLastCalledWith('rgbw', expect.objectContaining({ warmWhite: 0 }));

    await lightbulb.getCharacteristic(Characteristic.Saturation).setter?.(0);
    expect(setColor).toHaveBeenLastCalledWith('rgbw', {
      red: 0, green: 0, blue: 0, warmWhite: 127.49999999999999,
    });

    await lightbulb.getCharacteristic(Characteristic.Hue).setter?.(120);
    expect(setColor).toHaveBeenLastCalledWith('rgbw', {
      red: 0, green: 0, blue: 0, warmWhite: 127.49999999999999,
    });
  });

  it('reads both white channels for a forced CCT profile', async () => {
    vi.spyOn(MagicHomeTransport.prototype, 'queryState').mockResolvedValue(
      state('dimmer', { red: 0, warmWhite: 127, coolWhite: 128, brightness: 50 }),
    );
    const { services } = harness('cct');
    const bulb = services.get(Service.Lightbulb)!;
    await expect(bulb.getCharacteristic(Characteristic.Brightness).getter?.()).resolves.toBe(100);
  });

  it('preserves CCT white mode when brightness changes and reports the observed temperature', async () => {
    const cctState = state('cct', { brightness: 60, red: 0, warmWhite: 153, coolWhite: 153 });
    vi.spyOn(MagicHomeTransport.prototype, 'queryState').mockResolvedValue(cctState);
    const setColor = vi.spyOn(MagicHomeTransport.prototype, 'setColor').mockResolvedValue();
    const { services } = harness('cct', cctState);
    const lightbulb = services.get(Service.Lightbulb)!;

    await lightbulb.getCharacteristic(Characteristic.Brightness).setter?.(50);
    expect(setColor).toHaveBeenLastCalledWith('cct', expect.objectContaining({
      red: 0, green: 0, blue: 0,
      warmWhite: expect.any(Number), coolWhite: expect.any(Number),
    }));
    expect((setColor.mock.calls.at(-1)?.[1].warmWhite ?? 0) + (setColor.mock.calls.at(-1)?.[1].coolWhite ?? 0))
      .toBe(128);

    await expect(lightbulb.getCharacteristic(Characteristic.ColorTemperature).getter?.()).resolves.toBe(320);
  });

  it('does not expose unconfirmed colour characteristics for unknown controllers', () => {
    const { services } = harness('unknown');
    const lightbulb = services.get(Service.Lightbulb)!;
    expect(lightbulb.testCharacteristic(Characteristic.Brightness)).toBe(true);
    expect(lightbulb.testCharacteristic(Characteristic.Hue)).toBe(false);
    expect(lightbulb.testCharacteristic(Characteristic.Saturation)).toBe(false);
  });

  it('coalesces simultaneous characteristic reads into one bounded state request', async () => {
    let resolveState!: (value: DeviceState) => void;
    const queryState = vi.spyOn(MagicHomeTransport.prototype, 'queryState').mockImplementation(() =>
      new Promise(resolve => { resolveState = resolve; }));
    const refreshed = state('rgb', { brightness: 42, red: 0, green: 100, blue: 0 });
    const { platform, services } = harness('rgb');
    const lightbulb = services.get(Service.Lightbulb)!;

    const reads = [
      lightbulb.getCharacteristic(Characteristic.On).getter?.(),
      lightbulb.getCharacteristic(Characteristic.Brightness).getter?.(),
      lightbulb.getCharacteristic(Characteristic.Hue).getter?.(),
      lightbulb.getCharacteristic(Characteristic.Saturation).getter?.(),
    ];
    await Promise.resolve();
    expect(queryState).toHaveBeenCalledTimes(1);
    expect(platform.transportOptions).toHaveBeenCalledWith(1_000);

    resolveState(refreshed);
    await expect(Promise.all(reads)).resolves.toEqual([false, 42, 120, 100]);
  });

  it('reports one offline event and a HomeKit communication status for concurrent failed reads', async () => {
    vi.spyOn(MagicHomeTransport.prototype, 'queryState').mockRejectedValue(new Error('controller unavailable'));
    const { platform, services } = harness('rgb');
    const lightbulb = services.get(Service.Lightbulb)!;
    const reads = [
      lightbulb.getCharacteristic(Characteristic.On).getter?.(),
      lightbulb.getCharacteristic(Characteristic.Brightness).getter?.(),
      lightbulb.getCharacteristic(Characteristic.Hue).getter?.(),
      lightbulb.getCharacteristic(Characteristic.Saturation).getter?.(),
    ];

    const results = await Promise.allSettled(reads);
    expect(results).toHaveLength(4);
    for (const result of results) {
      expect(result).toMatchObject({ status: 'rejected', reason: { hapStatus: -70402 } });
    }
    expect(platform.deviceWentOffline).toHaveBeenCalledTimes(1);
  });
});

describe('per-controller command ordering', () => {
  it('retries a transient power error before the next queued command', async () => {
    const { services, platform } = harness('dimmer');
    const power = vi.spyOn(MagicHomeTransport.prototype, 'setPower')
      .mockRejectedValueOnce(new Error('reset')).mockResolvedValue();
    const control = services.get(Service.Lightbulb)!.getCharacteristic('on');
    await Promise.all([control.setter!(true), control.setter!(false)]);
    expect(power.mock.calls).toEqual([[true], [true], [false]]);
    expect(platform.deviceWentOffline).not.toHaveBeenCalled();
  });

  it('recovers a transient status read without disabling a dimmer', async () => {
    const { services, platform } = harness('dimmer');
    const read = vi.spyOn(MagicHomeTransport.prototype, 'queryState')
      .mockRejectedValueOnce(new Error('reset')).mockResolvedValue(state('dimmer'));
    const control = services.get(Service.Lightbulb)!.getCharacteristic('on');
    await control.getter!();
    expect(read).toHaveBeenCalledTimes(2);
    expect(platform.deviceWentOffline).not.toHaveBeenCalled();
  });

  it('combines a slider burst with hue and saturation into one final colour', async () => {
    const write = vi.spyOn(MagicHomeTransport.prototype, 'setColor').mockResolvedValue();
    const bulb = harness('rgb').services.get(Service.Lightbulb)!;
    const set = (key: string, value: number) => bulb.getCharacteristic(key).setter!(value);
    await Promise.all([set('brightness', 20), set('hue', 120), set('saturation', 100), set('brightness', 80)]);
    expect(write).toHaveBeenCalledExactlyOnceWith('rgb', { red: 0, green: 204, blue: 0, warmWhite: 0 });
  });

  it('respects the final white mode and separates batches at power changes', async () => {
    const calls: string[] = [];
    vi.spyOn(MagicHomeTransport.prototype, 'setColor').mockImplementation(async (_, color) => {
      calls.push(color.coolWhite ? 'white' : 'rgb');
    });
    vi.spyOn(MagicHomeTransport.prototype, 'setPower').mockImplementation(async on => { calls.push(String(on)); });
    const bulb = harness('rgbcct').services.get(Service.Lightbulb)!;
    const set = (key: string, value: number | boolean) => bulb.getCharacteristic(key).setter!(value);
    await Promise.all([set('temperature', 300), set('hue', 120), set('temperature', 250),
      set('on', false), set('on', true), set('hue', 220)]);
    expect(calls).toEqual(['white', 'false', 'true', 'rgb']);
  });

  it('does not let an earlier read erase changes or serve a later read', async () => {
    let release!: (s: DeviceState) => void;
    const query = vi.spyOn(MagicHomeTransport.prototype, 'queryState')
      .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
      .mockResolvedValue(state('rgb', { brightness: 80 }));
    const write = vi.spyOn(MagicHomeTransport.prototype, 'setColor').mockResolvedValue();
    const control = harness('rgb').services.get(Service.Lightbulb)!.getCharacteristic('brightness');
    const first = control.getter!();
    const change = control.setter!(80);
    const last = control.getter!();
    await Promise.resolve();
    expect(write).not.toHaveBeenCalled();
    release(state('rgb', { brightness: 10 }));
    await expect(Promise.all([first, change, last])).resolves.toEqual([10, undefined, 80]);
    expect(write).toHaveBeenCalledWith('rgb', expect.objectContaining({ red: 204 }));
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('drops pending writes and ignores a late failure after an address change', async () => {
    const { handler, device, services, platform } = harness('rgb');
    let fail!: (err: Error) => void;
    vi.spyOn(MagicHomeTransport.prototype, 'queryState')
      .mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
    const power = vi.spyOn(MagicHomeTransport.prototype, 'setPower').mockResolvedValue();
    const control = services.get(Service.Lightbulb)!.getCharacteristic('on');
    const pending = Promise.allSettled([control.getter!(), control.setter!(true)]);
    await Promise.resolve();
    handler.update({ ...device, host: '192.168.1.81' }, state('rgb'));
    fail(new Error('old host'));
    expect((await pending).map(r => r.status)).toEqual(['rejected', 'rejected']);
    expect(platform.deviceWentOffline).not.toHaveBeenCalled();
    expect(power).not.toHaveBeenCalled();
    await control.setter!(true);
    expect(power).toHaveBeenCalledOnce();
  });

  it('never replays a delayed slider command after a disable and reactivation', async () => {
    const { handler, device, services } = harness('dimmer');
    const write = vi.spyOn(MagicHomeTransport.prototype, 'setColor').mockResolvedValue();
    const pending = services.get(Service.Lightbulb)!.getCharacteristic('brightness').setter!(90);
    await Promise.resolve();
    handler.disable('offline');
    handler.update(device, state('dimmer'));
    await expect(pending).rejects.toMatchObject({ hapStatus: -70402 });
    expect(write).not.toHaveBeenCalled();
  });
});
