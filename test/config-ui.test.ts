import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

type Listener = () => void | Promise<void>;

class FakeClassList {
  private readonly values = new Set<string>();
  add(...values: string[]): void { values.forEach(value => this.values.add(value)); }
  remove(...values: string[]): void { values.forEach(value => this.values.delete(value)); }
  toggle(value: string, force?: boolean): void {
    if (force ?? !this.values.has(value)) this.values.add(value); else this.values.delete(value);
  }
}

class FakeElement {
  readonly children: FakeElement[] = [];
  readonly classList = new FakeClassList();
  readonly listeners = new Map<string, Listener>();
  parent?: FakeElement;
  className = '';
  textContent = '';
  value = '';
  type = '';
  checked = false;
  hidden = false;
  disabled = false;
  required = false;
  readOnly = false;
  download = '';
  clicked = false;
  click(): void { this.clicked = true; }
  remove(): void { this.parent?.children.splice(this.parent.children.indexOf(this), 1); }
  selected = false;

  constructor(readonly tagName: string) {}

  append(...children: FakeElement[]): void {
    for (const child of children) {
      child.parent = this;
      this.children.push(child);
      if (this.tagName === 'select' && child.selected) this.value = child.value;
    }
  }

  replaceChildren(...children: FakeElement[]): void {
    this.children.splice(0);
    this.append(...children);
  }

  addEventListener(name: string, listener: Listener): void { this.listeners.set(name, listener); }
  setAttribute(): void { /* Attribute values are not needed by these behavioural tests. */ }
  async dispatch(name: string): Promise<void> { await this.listeners.get(name)?.(); }
}

const flush = async (): Promise<void> => {
  await new Promise<void>(resolve => setImmediate(resolve));
  await new Promise<void>(resolve => setImmediate(resolve));
};

function descendants(root: FakeElement): FakeElement[] {
  return [root, ...root.children.flatMap(descendants)];
}

function uiHarness(config: Record<string, unknown>, report: Record<string, unknown>[] = [], clipboard?: { writeText: (text: string) => Promise<void> }, legacyCopy = false) {
  const ids = [
    'panel-scan', 'panel-devices', 'tab-scan', 'tab-devices', 'config-status', 'scan-status', 'scan',
    'deep-scan', 'device-summary', 'refresh-status', 'scan-results', 'configured-devices',
  ];
  const elements = new Map(ids.map(id => [id, new FakeElement(id === 'scan' || id.startsWith('tab-') ? 'button' : 'div')]));
  const updates: Record<string, unknown>[][] = [];
  const requests: { path: string; payload: Record<string, unknown> }[] = [];
  let saves = 0;
  const homebridge = {
    getPluginConfig: async () => [structuredClone(config)],
    getCachedAccessories: async () => [],
    updatePluginConfig: async (blocks: Record<string, unknown>[]) => { updates.push(structuredClone(blocks)); },
    savePluginConfig: async () => { saves += 1; },
    request: async (path: string, payload: Record<string, unknown>) => {
      requests.push({ path, payload });
      if (path === '/device-report') return { status: 'Unsupported', report: 'TCP 5577: Unsupported' };
      return path === '/identify' ? { on: true, brightness: 72 } : structuredClone(report);
    },
    showSpinner: () => undefined,
    hideSpinner: () => undefined,
  };
  const links: FakeElement[] = [];
  const blobs: Blob[] = [];
  const document = {
    execCommand: (cmd: string) => legacyCopy && cmd === 'copy',
    createRange: () => ({ selectNodeContents: () => undefined }),
    querySelector: (selector: string) => elements.get(selector.replace(/^#/, '')),
    createElement: (tagName: string) => {
      const el = new FakeElement(tagName);
      if (tagName === 'a') links.push(el);
      return el;
    },
    createTextNode: (text: string) => {
      const node = new FakeElement('#text');
      node.textContent = text;
      return node;
    },
  };
  const html = fs.readFileSync('homebridge-ui/public/index.html', 'utf8');
  const script = html.match(/<script>([\s\S]*)<\/script>/)?.[1];
  if (!script) throw new Error('Config UI script was not found');
  vm.runInNewContext(script, { document, homebridge, navigator: { clipboard }, window: {
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
  }, Blob, URL: {
    createObjectURL(blob: Blob) { blobs.push(blob); return 'blob:report'; },
    revokeObjectURL() {},
  }, setTimeout: (fn: Listener) => fn(), Set, Number, String, Boolean, Array, Object, Error });
  const all = (id: string): FakeElement[] => descendants(elements.get(id)!);
  const button = (id: string, text: string): FakeElement => {
    const match = all(id).find(element => element.tagName === 'button' && element.textContent === text);
    if (!match) throw new Error(`Button “${text}” was not rendered`);
    return match;
  };
  return { links, blobs, requests, elements, updates, get saves() { return saves; }, all, button };
}

describe('custom Config UI behaviour', () => {
  it('can clear a room and distinguishes another MAC at the same IP', async () => {
    const host = '192.168.1.8';
    const ui = uiHarness({ devices: [{ host, name: 'Lamp', mac: '112233445566', location: 'Hall' }] },
      [{ host, mac: 'AABBCCDDEEFF', capability: 'dimmer', tcpReachable: true }]);
    await flush();
    await ui.elements.get('tab-devices')!.dispatch('click');
    await ui.button('configured-devices', 'Edit Details').dispatch('click');
    ui.all('configured-devices').find(item => item.value === 'Hall')!.value = '';
    await ui.button('configured-devices', 'Save Changes').dispatch('click');
    expect(ui.updates.at(-1)?.[0].devices[0]).not.toHaveProperty('location');
    await ui.elements.get('scan')!.dispatch('click');
    await ui.button('scan-results', 'Add Device').dispatch('click');
    expect(ui.updates.at(-1)?.[0].devices).toHaveLength(2);
  });

  it('scans and adds a reviewed device to the plugin configuration', async () => {
    const ui = uiHarness(
      { platform: 'MagicHomePro', name: 'Magic Home Pro', devices: [], excludedDevices: [] },
      [{ host: '192.168.1.20', mac: 'AA:BB:CC:DD:EE:FF', model: 'AK001', capability: 'dimmer', tcpReachable: true }],
    );
    await flush();
    await ui.elements.get('scan')!.dispatch('click');
    await ui.button('scan-results', 'Add Device').dispatch('click');

    expect(ui.saves).toBe(1);
    expect(ui.updates.at(-1)?.[0].devices).toEqual([expect.objectContaining({
      host: '192.168.1.20', mac: 'AABBCCDDEEFF', detectedCapability: 'dimmer',
    })]);
  });

  it('reveals override choices only when enabled, saves edits, and removes the device', async () => {
    const ui = uiHarness({
      platform: 'MagicHomePro',
      name: 'Magic Home Pro',
      excludedDevices: [],
      devices: [{ name: 'Kitchen', host: '192.168.1.20', mac: 'AABBCCDDEEFF', detectedCapability: 'rgbw' }],
    });
    await flush();
    await ui.elements.get('tab-devices')!.dispatch('click');
    await ui.button('configured-devices', 'Edit Details').dispatch('click');

    const checkboxes = descendants(ui.all('configured-devices').find(el => el.className === 'device-editor')!)
      .filter(element => element.type === 'checkbox');
    const selects = ui.all('configured-devices').filter(element => element.tagName === 'select');
    const textInputs = ui.all('configured-devices').filter(element => element.tagName === 'input' && element.type === 'text');
    expect(selects[1]?.parent?.parent?.hidden).toBe(true);
    expect(selects[2]?.parent?.parent?.hidden).toBe(true);

    textInputs[2]!.value = '999.1.1.1';
    await ui.button('configured-devices', 'Save Changes').dispatch('click');
    expect(ui.updates).toHaveLength(0);
    expect(ui.elements.get('config-status')!.textContent).toContain('valid IPv4 address');
    textInputs[2]!.value = '192.168.1.20';

    checkboxes[1]!.checked = true;
    await checkboxes[1]!.dispatch('change');
    checkboxes[2]!.checked = true;
    await checkboxes[2]!.dispatch('change');
    expect(selects[1]?.parent?.parent?.hidden).toBe(false);
    expect(selects[2]?.parent?.parent?.hidden).toBe(false);

    await ui.button('configured-devices', 'Save Changes').dispatch('click');
    expect(ui.updates.at(-1)?.[0].devices).toEqual([expect.objectContaining({
      colorControlOverride: true,
      colorControl: 'rgbw',
      colorOrder: 'RGBW',
    })]);
    expect(ui.all('configured-devices').some(element => element.textContent.includes('Colour control: RGBW'))).toBe(true);
    expect(ui.all('configured-devices').some(element => element.textContent.includes('Colour order: RGBW'))).toBe(true);

    await ui.button('configured-devices', 'Edit Details').dispatch('click');
    const enabledOverrides = descendants(ui.all('configured-devices').find(el => el.className === 'device-editor')!)
      .filter(element => element.type === 'checkbox');
    enabledOverrides[1]!.checked = false;
    enabledOverrides[2]!.checked = false;
    await ui.button('configured-devices', 'Save Changes').dispatch('click');
    expect(ui.updates.at(-1)?.[0].devices).toEqual([expect.objectContaining({
      colorControlOverride: false,
    })]);
    expect(ui.updates.at(-1)?.[0].devices[0]).not.toHaveProperty('colorControl');
    expect(ui.updates.at(-1)?.[0].devices[0]).not.toHaveProperty('colorOrder');
    expect(ui.all('configured-devices').some(element => element.textContent.includes('Colour control:'))).toBe(false);
    expect(ui.all('configured-devices').some(element => element.textContent.includes('Colour order:'))).toBe(false);

    await ui.button('configured-devices', 'Remove Device').dispatch('click');
    await ui.button('configured-devices', 'Confirm Remove Kitchen').dispatch('click');
    expect(ui.updates.at(-1)?.[0].devices).toEqual([]);
    expect(ui.updates.at(-1)?.[0].excludedDevices).toEqual([{ host: '192.168.1.20', mac: 'AABBCCDDEEFF' }]);
  });
});

it('deep scans only on request and identifies a light without saving it', async () => {
  const host = '192.168.1.20';
  const ui = uiHarness({ devices: [] }, [{ host, tcpReachable: true, identifiable: true,
    capability: 'rgb', on: true, brightness: 72, checkedAt: new Date().toISOString() }]);
  await flush();
  expect(ui.requests).toHaveLength(0);
  await ui.elements.get('scan')!.dispatch('click');
  expect(ui.requests[0]?.payload.active).toBe(false);
  await ui.elements.get('deep-scan')!.dispatch('click');
  expect(ui.requests[1]?.payload.active).toBe(true);
  await ui.button('scan-results', 'Identify').dispatch('click');
  expect(ui.requests[2]).toMatchObject({ path: '/diagnostic-scan', payload: { statusOnly: true,
    config: { devices: [{ host }] } } });
  expect(ui.requests[3]).toEqual({ path: '/identify', payload: { host, capability: 'rgb' } });
  expect(ui.saves).toBe(0);
});

it('refreshes saved lights without resetting edits or confusing off with offline', async () => {
  const devices = [{ name: 'A', host: '192.168.1.5' }, { name: 'B', host: '192.168.1.6' }];
  const ui = uiHarness({ devices }, [
    { ...devices[0], tcpReachable: true, on: false, checkedAt: new Date().toISOString() },
    { ...devices[1], tcpReachable: false },
  ]);
  await flush();
  await ui.elements.get('tab-devices')!.dispatch('click');
  await ui.button('configured-devices', 'Edit Details').dispatch('click');
  ui.all('configured-devices').find(e => e.value === 'A')!.value = 'Pending';
  await ui.elements.get('refresh-status')!.dispatch('click');
  expect(ui.requests.at(-1)?.payload.statusOnly).toBe(true);
  expect(ui.elements.get('device-summary')?.textContent).toContain('1 online · 1 offline');
  expect(ui.all('configured-devices').some(e => e.textContent.includes('Off · Last seen'))).toBe(true);
  expect(ui.all('configured-devices').some(e => e.value === 'Pending')).toBe(true);
  expect(ui.button('configured-devices', 'Identify').hidden).toBe(true);
  expect(ui.saves).toBe(0);
});

it('checks only the selected saved device and copies only the preview', async () => {
  const copied: string[] = [];
  const host = '192.168.1.100';
  const ui = uiHarness({ devices: [{ name: 'Private name', host }, { host: '192.168.1.101' }] },
    [], { writeText: async text => { copied.push(text); } });
  await flush();
  await ui.elements.get('tab-devices')!.dispatch('click');
  const copy = ui.button('configured-devices', 'Copy Diagnostic Report');
  expect(copy.hidden).toBe(true);
  await ui.button('configured-devices', 'Run Diagnostics').dispatch('click');
  expect(ui.requests).toEqual([{ path: '/device-report', payload: { host, advanced: false, timeZone: expect.any(String), cachedCore: undefined } }]);
  expect(copy.hidden).toBe(false);
  await copy.dispatch('click');
  expect(copied).toEqual(['TCP 5577: Unsupported']);
  expect(ui.saves).toBe(0);
});

it('labels unsupported responses separately and keeps reports available without clipboard access', async () => {
  const device = { name: 'Test', host: '192.168.1.5' };
  const ui = uiHarness({ devices: [device] }, [{ ...device, tcpReachable: false, unsupportedReply: true }]);
  await flush();
  await ui.elements.get('scan')!.dispatch('click');
  expect(ui.elements.get('scan-status')!.textContent).toContain('1 unsupported · 0 not responding');
  await ui.button('scan-results', 'Run Diagnostics').dispatch('click');
  await ui.button('scan-results', 'Copy Diagnostic Report').dispatch('click');
  expect(ui.all('scan-results').some(e => e.textContent.includes('Automatic copy unavailable'))).toBe(true);
  await ui.elements.get('tab-devices')!.dispatch('click');
  await ui.elements.get('refresh-status')!.dispatch('click');
  expect(ui.elements.get('device-summary')!.textContent).toContain('0 offline · 1 unsupported');
  expect(ui.all('configured-devices').some(e => e.textContent === 'Unsupported')).toBe(true);
  expect(ui.button('configured-devices', 'Identify').hidden).toBe(true);
});

it('uses HTTP fallback, downloads the same preview, clears it and resets advanced mode', async () => {
  const ui = uiHarness({ devices: [{ name: 'Test', host: '192.168.1.1' }] }, [], undefined, true);
  await flush();
  const id = 'configured-devices';
  const checkbox = ui.all(id).find(el => el.type === 'checkbox' && el.parent?.tagName === 'label'
    && el.parent.children.some(child => child.textContent.startsWith('Advanced diagnostics')))!;
  expect(checkbox.checked).toBe(false);
  checkbox.checked = true;
  const run = ui.button(id, 'Run Diagnostics');
  await run.dispatch('click');
  expect(ui.requests[0]?.payload.advanced).toBe(true);
  expect(checkbox.checked).toBe(false);
  await ui.button(id, 'Copy Diagnostic Report').dispatch('click');
  expect(ui.all(id).some(e => e.textContent === 'Diagnostic report copied.')).toBe(true);
  await ui.button(id, 'Download Diagnostic Report').dispatch('click');
  expect(ui.links[0]).toMatchObject({ clicked: true, download: 'magic-home-pro-diagnostics.txt' });
  expect(await ui.blobs[0]!.text()).toBe('TCP 5577: Unsupported');
  await ui.button(id, 'Close Report').dispatch('click');
  expect(ui.all(id).find(el => el.tagName === 'pre')).toMatchObject({ hidden: true, textContent: '' });
  expect(ui.button(id, 'Copy Diagnostic Report').hidden).toBe(true);
  await run.dispatch('click');
  expect(ui.requests[1]?.payload.advanced).toBe(false);
  expect(ui.saves).toBe(0);
});
