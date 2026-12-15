import { describe, expect, it } from 'vitest';
import { filterLogger, normalizeConfig } from '../src/config.js';
import { readCachedContext, stableDeviceId } from '../src/identity.js';

describe('configuration and identity', () => {
  it.each(['error', 'warn', 'info', 'debug', 'trace'] as const)('filters messages at %s level', level => {
    const messages: string[] = [];
    const write = (message: string) => messages.push(message);
    const log = filterLogger({ error: write, warn: write, info: write, debug: write }, level);
    const levels = ['error', 'warn', 'info', 'debug'] as const;
    for (const key of levels) log[key](key);
    expect(messages).toEqual(level === 'trace' ? levels : levels.slice(0, levels.indexOf(level) + 1));
  });

  it('defaults missing and partial nested objects safely', () => {
    const config = normalizeConfig({
      discovery: { retries: 99, subnetProbe: null },
      devices: [{ host: 'bad' }, {
        host: '192.168.1.2', location: 'Kitchen', deviceType: 'led-strip', cctControl: true,
        colorControl: 'rgbwwcw', colorControlOverride: true, colorOrder: 'GRBWC', detectedCapability: 'dimmer',
      }],
      excludedDevices: [{ host: '192.168.1.3', mac: 'aa:bb:cc:dd:ee:ff' }, { host: 'bad' }],
    });
    expect(config.discovery.retries).toBe(10);
    expect(config.discovery.subnetProbe.enabled).toBe(false);
    expect(config.devices).toHaveLength(1);
    expect(config.devices[0]).toMatchObject({
      location: 'Kitchen', deviceType: 'led-strip', cctControl: true, colorControl: 'rgbwwcw',
      colorControlOverride: true, colorOrder: 'GRBWC', detectedCapability: 'dimmer',
    });
    expect(config.excludedDevices).toEqual([{ host: '192.168.1.3', mac: 'AABBCCDDEEFF' }]);
  });

  it('does not treat colour profiles saved by the old UI as explicit overrides', () => {
    const [device] = normalizeConfig({
      devices: [{ host: '192.168.1.2', colorControl: 'rgbcct', colorOrder: '' }],
    }).devices;
    expect(device).toMatchObject({ host: '192.168.1.2', colorControlOverride: false });
    expect(device).not.toHaveProperty('colorControl');
    expect(device).not.toHaveProperty('colorOrder');
  });

  it('uses normalized MAC rather than changing IP for identity', () => {
    const a = stableDeviceId({ host: '192.168.1.2', mac: 'aa:bb:cc:dd:ee:ff' });
    const b = stableDeviceId({ host: '192.168.1.99', mac: 'AA-BB-CC-DD-EE-FF' });
    expect(a).toBe('mac:AABBCCDDEEFF');
    expect(b).toBe(a);
  });

  it('does not collide when separate MAC-less devices have the same display name', () => {
    const a = stableDeviceId({ host: '192.168.1.2', name: 'LED Controller', model: 'AK001' });
    const b = stableDeviceId({ host: '192.168.1.3', name: 'LED Controller', model: 'AK001' });
    expect(a).toMatch(/^generated:/);
    expect(b).toMatch(/^generated:/);
    expect(a).not.toBe(b);
  });

  it('rejects old and corrupt cached contexts without throwing', () => {
    expect(readCachedContext(null)).toBeUndefined();
    expect(readCachedContext({ host: '192.168.1.2' })).toBeUndefined();
    expect(readCachedContext({ schemaVersion: 1, stableId: 'x', host: 'garbage' })).toBeUndefined();
  });
});
