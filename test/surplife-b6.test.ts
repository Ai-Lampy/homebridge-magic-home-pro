import net from 'node:net';
import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import type { MagicHomePlatform } from '../src/platform.js';

import { MagicHomeTransport, parseState } from '../src/transport.js';
import { normalizeConfig } from '../src/config.js';
import { diagnosticScan, identifyLight } from '../src/diagnostics.js';

// Issue #37: off, red, green, blue and RGB white.
const captures = [
  'ea810200b61524250350f0b46464ff000500640000000102000003',
  'ea810100b61523610150f0b46464ff000500640000000102000003',
  'ea810100b61523610150f03c6464ff000500640000000102000003',
  'ea810100b61523610150f0786464ff000500640000000102000003',
  'ea810100b61523610150f0000064ff000500640000000102000003',
] as const;
const decode = (hex: string) => parseState(Buffer.from(hex, 'hex'), 'current');

it('decodes all five Symphony B6 firmware 21 captures', () => {
  expect(captures.map(hex => {
    const state = decode(hex);
    expect(state).toMatchObject({ b6: true, brightness: 100, capability: 'rgb', firmwareBytes: 'b615' });
    return [state.on, state.red, state.green, state.blue];
  })).toEqual([
    [false, 255, 0, 0], [true, 255, 0, 0], [true, 0, 255, 0], [true, 0, 0, 255], [true, 255, 255, 255],
  ]);
});

it('rejects other models, firmware, invalid fields and incomplete frames', () => {
  const packet = Buffer.from(captures[1], 'hex');
  for (const [offset, value] of [[4, 0xaa], [5, 9], [6, 0], [10, 0], [11, 181], [12, 101], [13, 101], [26, 1]] as const) {
    const invalid = Buffer.from(packet);
    invalid[offset] = value;
    expect(() => parseState(invalid, 'current')).toThrow();
  }
  expect(() => parseState(packet.subarray(0, 26), 'current')).toThrow();
  expect(() => parseState(packet, 'legacy')).toThrow();
});

it('uses extended power for deep scan and Identify with restoration', async () => {
  const query = vi.spyOn(MagicHomeTransport.prototype, 'queryState').mockResolvedValue(decode(captures[0]));
  try {
    const config = normalizeConfig({ discovery: { enabled: false } }).discovery;
    const interfaces = [{ address: '10.0.0.1', netmask: '255.255.255.252', name: 'en0', broadcast: '' }];
    const reports = await diagnosticScan(config, [], { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
      { discovery: { interfaces }, active: true });
    expect(reports).toMatchObject([{ on: false, capability: 'rgb', firmwareBytes: 'b615' }]);
    let on = false;
    const setPower = vi.fn(async (value: boolean) => { on = value; });
    await identifyLight(reports[0]!, { setPower, queryState: async () => decode(captures[on ? 1 : 0]) }, async () => {});
    expect(setPower.mock.calls).toEqual([[true], [false]]);
  } finally {
    query.mockRestore();
  }
});

// Load the built package's real initializer and Homebridge API, not a stub platform.
it('registers a fragmented B6 response and sends RGB and power via Homebridge', async () => {
  const { HomebridgeAPI } = await import('../node_modules/homebridge/dist/api.js');
  const { default: initialize } = await import('../dist/index.js');
  const api = new HomebridgeAPI();
  const server = net.createServer();
  const requests: string[] = [];
  let reply = 'ea810200aa0923240150f078645e000002000cffffffff01000001';
  server.on('connection', socket => {
    socket.on('error', () => socket.destroy());
    socket.once('data', packet => {
      const hex = packet.toString('hex');
      requests.push(hex);
      if (hex === '818a8b96' && reply === captures[0]) {
        socket.write(Buffer.from(reply.slice(0, 28), 'hex'));
        setTimeout(() => socket.end(Buffer.from(reply.slice(28), 'hex')), 75);
      } else if (hex === '818a8b96') socket.end(Buffer.from(reply, 'hex'));
      else socket.end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const registered = vi.spyOn(api, 'registerPlatformAccessories');
  const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() };
  try {
    const registration = once(api, 'registerPlatform');
    initialize(api);
    const [name, Platform, plugin] = await registration;
    expect([name, plugin]).toEqual(['MagicHomePro', 'homebridge-magic-home-pro']);
    const platform: MagicHomePlatform = new Platform(log, {
      platform: name, discovery: { enabled: false },
      devices: [{ host: '127.0.0.1', name: 'Outdoor', colorControlOverride: true, colorControl: 'rgb', cctControl: true }],
    }, api);
    const port = (server.address() as net.AddressInfo).port;
    vi.spyOn(platform, 'transportOptions').mockReturnValue({ port, timeoutMs: 500 });
    api.signalFinished();
    await platform.scan();
    expect(registered).not.toHaveBeenCalled();
    expect(requests).toEqual(['818a8b96', 'ef0177']);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Unknown response header 0xea'));
    reply = captures[0];
    await platform.scan();
    expect(registered).toHaveBeenCalledOnce();
    const accessory = registered.mock.calls[0]![2][0]!;
    expect(accessory.context).toMatchObject({ capability: 'rgb', b6: true });
    const service = accessory.getService(api.hap.Service.Lightbulb)!;
    expect(service.testCharacteristic(api.hap.Characteristic.ColorTemperature)).toBe(false);
    const power = service.getCharacteristic(api.hap.Characteristic.On);
    expect(await power.handleGetRequest()).toBe(false);
    await power.handleSetRequest(true);
    reply = captures[1];
    expect(await power.handleGetRequest()).toBe(true);
    await Promise.all([
      service.getCharacteristic(api.hap.Characteristic.Hue).handleSetRequest(120),
      service.getCharacteristic(api.hap.Characteristic.Brightness).handleSetRequest(50),
    ]);
    await power.handleSetRequest(false);
    await platform.scan();
    expect(registered).toHaveBeenCalledOnce();
    expect(requests.slice(2).filter(p => p !== '818a8b96')).toEqual([
      '71230fa3', 'b0b1b2b300010200000ee00100a13c6432000000001400003f', '71240fa4',
    ]);
  } finally {
    api.signalShutdown();
    server.close();
  }
});

const unusualOff = 'ea810100b61524616e50f07e8564ff000500640000000102000003';

it('replays the rejected off frame', () => {
  expect(decode(unusualOff)).toMatchObject({ on: false, unavailableColor: true });

  expect(() => decode(unusualOff.replace('8564', '8664'))).toThrow();
});

const restartOff = 'ea810100b61524616e50f07fc364ff000500640000000102000003';
const latestOff = 'ea810200b61524616e50f07fc364ff000500640000000102000003';
// Fourth case is synthetic: the other payload under the second supported prefix.
const offReplies = [unusualOff, restartOff, latestOff, unusualOff.replace('ea8101', 'ea8102')];

const capturedOn = 'ea810200b61523616e50f07fc364ff000500640000000102000003';
const partial = [...offReplies, ...offReplies.map(hex => hex.replace('1524', '1523'))];
const reportedOn = (hex: string) => hex.slice(12, 14) === '23';
it('covers reported on and brightness samples', () => {
  expect(partial).toContain(capturedOn);
  const red = ["ea810100b61523610150f0b46464ff000500640000000102000003","ea810100b61523610150f0b46464ff000500640000000102000003","ea810100b61523610150f0b46464ff000500640000000102000003","ea810200b61524610150f0b4644bff000500640000000102000003"];
  expect(new Set(red.slice(0, 3)).size).toBe(1);
  expect(decode(red[0]!)).toMatchObject({ on: true, brightness: 100 });
  expect(decode(red[3]!)).toMatchObject({ on: false, brightness: 75 });
});

it.each(partial)('starts off, retries real timeouts, recovers on the same accessory and polls: %s', async frame => {
  const { HomebridgeAPI } = await import('../node_modules/homebridge/dist/api.js');
  const { default: initialize } = await import('../dist/index.js');
  const api = new HomebridgeAPI();
  const server = net.createServer();
  const requests: string[] = [];
  let reply: string = frame;
  let stalls = 0;
  server.on('connection', socket => {
    socket.on('error', () => socket.destroy());
    socket.once('data', packet => {
      const hex = packet.toString('hex');
      requests.push(hex);
      if (stalls > 0) { stalls--; return; }
      if (hex === '818a8b96' && (reply === latestOff || reply === capturedOn) && requests.length === 1) {
        socket.write(Buffer.from(reply.slice(0, 28), 'hex'));
        setTimeout(() => socket.end(Buffer.from(reply.slice(28), 'hex')), 75);
      } else if (hex === '818a8b96') socket.end(Buffer.from(reply, 'hex'));
      else socket.end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const registered = vi.spyOn(api, 'registerPlatformAccessories');
  const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() };
  try {
    const registration = once(api, 'registerPlatform');
    initialize(api);
    const [name, Platform, plugin] = await registration;
    expect([name, plugin]).toEqual(['MagicHomePro', 'homebridge-magic-home-pro']);
    const platform: MagicHomePlatform = new Platform(log, {
      platform: name, discovery: { enabled: false },
      devices: [{ host: '127.0.0.1', name: 'Outdoor', colorControlOverride: true, colorControl: 'rgb', cctControl: true }],
    }, api);
    const port = (server.address() as net.AddressInfo).port;
    vi.spyOn(platform, 'transportOptions').mockReturnValue({ port, timeoutMs: 160 });
    api.signalFinished();
    await platform.scan();

    expect(registered).toHaveBeenCalledOnce();
    const accessory = registered.mock.calls[0]![2][0]!;
    const service = accessory.getService(api.hap.Service.Lightbulb)!;
    const power = service.getCharacteristic(api.hap.Characteristic.On);
    expect(await power.handleGetRequest()).toBe(reportedOn(frame));
    reply = captures[2];
    const hue = service.getCharacteristic(api.hap.Characteristic.Hue);
    expect(await hue.handleGetRequest()).toBe(120);
    stalls = 4;
    reply = frame;
    await expect(power.handleGetRequest()).rejects.toBeDefined();
    await vi.waitFor(() => expect(log.info).toHaveBeenCalledWith(expect.stringContaining('Recovered')), { timeout: 2500 });
    expect(requests.filter(x => x === 'ef0177')).toHaveLength(2);
    expect(await hue.handleGetRequest()).toBe(120);
    expect(await service.getCharacteristic(api.hap.Characteristic.Saturation).handleGetRequest()).toBe(100);
    for (let i = 0; i < 20; i++) {
      reply = i % 2 ? captures[1] : frame;
      expect(await power.handleGetRequest()).toBe(Boolean(i % 2) || reportedOn(frame));
    }
    expect(registered).toHaveBeenCalledOnce();
    expect(log.error).not.toHaveBeenCalled();
  } finally {
    api.signalShutdown();
    server.close();
  }
});

it.each(partial)('reads power only for %s', frame => {
  expect(decode(frame).brightness).toBeUndefined();
  expect(decode(frame)).toMatchObject({ on: reportedOn(frame), unavailableColor: true, b6: true });
});

it('rejects unverified variants of abnormal off frames', () => {
  for (const hex of partial) {
    for (let index = 0; index < 27; index++) {
      const packet = Buffer.from(hex, 'hex');
      packet[index] = index === 6 ? 0x25 : packet[index]! ^ 1;
      expect(() => parseState(packet, 'current')).toThrow();
    }
    expect(() => decode(hex.slice(0, -2))).toThrow();
    expect(() => decode(hex + '00')).toThrow();
    expect(() => parseState(Buffer.from(hex, 'hex'), 'legacy')).toThrow();
  }
});

it.each(partial)('restores cached identity on startup and off-to-on: %s', async frame => {
  const { HomebridgeAPI } = await import('../node_modules/homebridge/dist/api.js');
  const { default: initialize } = await import('../dist/index.js');
  const api = new HomebridgeAPI();
  const server = net.createServer();
  const requests: string[] = [];
  let reply: string = frame;
  server.on('connection', socket => {
    socket.on('error', () => socket.destroy());
    socket.once('data', packet => {
      const hex = packet.toString('hex');
      requests.push(hex);
      if (hex === '818a8b96') socket.end(Buffer.from(reply, 'hex'));
      else socket.end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const registered = vi.spyOn(api, 'registerPlatformAccessories');
  const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() };
  try {
    const registration = once(api, 'registerPlatform');
    initialize(api);
    const [name, Platform, plugin] = await registration;
    expect([name, plugin]).toEqual(['MagicHomePro', 'homebridge-magic-home-pro']);
    const platform: MagicHomePlatform = new Platform(log, {
      platform: name, discovery: { enabled: false },
      devices: [{ host: '127.0.0.1', name: 'Outdoor', colorControlOverride: true, colorControl: 'rgb', cctControl: true }],
    }, api);
    const port = (server.address() as net.AddressInfo).port;
    vi.spyOn(platform, 'transportOptions').mockReturnValue({ port, timeoutMs: 160 });

    const stableId = 'generated:test';
    const uuid = api.hap.uuid.generate(stableId);
    const cached = new api.platformAccessory('Outdoor', uuid);
    cached.context = { schemaVersion: 1, stableId, host: '127.0.0.1', capability: 'rgb', b6: true };
    const updated = vi.spyOn(api, 'updatePlatformAccessories');
    const removed = vi.spyOn(api, 'unregisterPlatformAccessories');
    platform.configureAccessory(cached);
    api.signalFinished();
    await vi.waitFor(() => expect(updated).toHaveBeenCalledOnce());
    expect(updated.mock.calls[0]![0][0]).toBe(cached);
    const power = cached.getService(api.hap.Service.Lightbulb)!.getCharacteristic(api.hap.Characteristic.On);
    expect(await power.handleGetRequest()).toBe(reportedOn(frame));
    const level = cached.getService(api.hap.Service.Lightbulb)!.getCharacteristic(api.hap.Characteristic.Brightness);
    await expect(level.handleGetRequest()).rejects.toBeDefined();
    await power.handleSetRequest(true);
    reply = captures[1];
    expect(await power.handleGetRequest()).toBe(true);
    expect(await level.handleGetRequest()).toBe(100);
    expect(requests).toContain('71230fa3');
    expect(requests).not.toContain('ef0177');
    expect(cached.UUID).toBe(uuid);
    expect(cached.context.stableId).toBe(stableId);
    expect(registered).not.toHaveBeenCalled();
    expect(removed).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  } finally {
    api.signalShutdown();
    server.close();
  }
});
