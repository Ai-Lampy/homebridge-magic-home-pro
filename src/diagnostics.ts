import { setTimeout as delay } from 'node:timers/promises';
import { cidrHosts, eligibleInterfaces, ipv4ToNumber, isPrivateOrLocal, type IPv4Interface } from './network.js';
import { probeSubnets } from './subnet-probe.js';
import {
  discoverAllCandidates, mergeDiscoveredDevices, type CandidateDiscoveryOptions, type DiscoveryLogger,
} from './discovery.js';
import { powerByte, MagicHomeTransport, TransportError, type QueryResult, CURRENT_QUERY, LEGACY_QUERY } from './transport.js';
import type { DeviceState, DiagnosticAttempt, DiscoveryConfig, DiscoveredDevice } from './types.js';

export interface DiagnosticScanOptions {
  discovery?: CandidateDiscoveryOptions;
  active?: boolean;
  queryState?: (device: DiscoveredDevice, timeoutMs: number) => Promise<DeviceState>;
}

export async function diagnosticScan(
  config: DiscoveryConfig,
  known: DiscoveredDevice[],
  logger: DiscoveryLogger,
  options: DiagnosticScanOptions = {},
): Promise<DiagnosticAttempt[]> {
  const replies = new Map<string, DeviceState>();
  const [normal, active] = await Promise.all([
    discoverAllCandidates(config, logger, { ...options.discovery, known }),
    options.active ? scanLocal(options.discovery?.interfaces ?? eligibleInterfaces(config.interfaces),
      replies, options.discovery?.signal) : [],
  ]);
  const candidates = mergeDiscoveredDevices([...normal, ...active]);
  const queryState = options.queryState ?? (async (device: DiscoveredDevice, timeoutMs: number) =>
    new MagicHomeTransport(device.host, { timeoutMs }).queryState());
  const check = async (device: DiscoveredDevice): Promise<DiagnosticAttempt> => {
    const base: DiagnosticAttempt = {
      host: device.host,
      source: device.sources.join(', '),
      tcpReachable: false,
      protocols: [CURRENT_QUERY.toString('hex'), LEGACY_QUERY.toString('hex')],
      ...(device.model ? { model: device.model } : {}),
      ...(device.mac ? { mac: device.mac } : {}),
    };
    try {
      const state = replies.get(device.host) ?? await queryState(device, config.timeoutMs);
      return { ...base, tcpReachable: true, checkedAt: new Date().toISOString(), on: state.on,
        ...(state.unavailableColor ? { unavailableColor: true } :
          state.b6 ? { unverifiedBrightness: true } : { brightness: state.brightness! }), firmwareBytes: state.firmwareBytes, capability: state.capability };
    } catch (error) {
      return { ...base, checkedAt: new Date().toISOString(), error: (error as Error).message,
        ...(error instanceof TransportError && error.unsupportedReply ? { unsupportedReply: true } : {}) };
    }
  };
  const results: DiagnosticAttempt[] = [];
  for (let start = 0; start < candidates.length; start += 12) {
    results.push(...await Promise.all(candidates.slice(start, start + 12).map(check)));
  }
  return results;
}

export function localTargets(interfaces: IPv4Interface[]): string[] {
  const own = new Set(interfaces.map(i => i.address));
  const hosts = new Set<string>();
  for (const { address, netmask } of interfaces) {
    if (!/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)) continue;
    const prefix = Math.max(24, Math.clz32(~ipv4ToNumber(netmask)));
    for (const host of cidrHosts(address + '/' + prefix)) {
      if (!own.has(host)) hosts.add(host);
      if (hosts.size >= 508) return [...hosts];
    }
  }
  return [...hosts];
}

async function scanLocal(interfaces: IPv4Interface[], replies: Map<string, DeviceState>, signal?: AbortSignal) {
  const hosts = localTargets(interfaces);
  const results = await probeSubnets({
    enabled: true, cidrs: hosts.map(host => host + '/32'),
    concurrency: 20, ratePerSecond: 60, allowPublic: false,
  }, 300, signal, {
    query: async (host, timeoutMs) => {
      const state = await new MagicHomeTransport(host, { timeoutMs }).queryState();
      if (![0x23, 0x24].includes(powerByte(state) ?? -1)) throw new Error('Unexpected power field');
      replies.set(host, state);
    },
  });
  return results.map(device => ({ ...device, source: 'active', sources: ['active'] }));
}

export function canIdentify(report: DiagnosticAttempt): boolean {
  return report.tcpReachable && isPrivateOrLocal(report.host) && !report.host.startsWith('127.')
    && !report.host.startsWith('169.254.')
    && ['dimmer', 'rgb', 'rgbw', 'rgbcct', 'cct'].includes(report.capability ?? '');
}

export async function identifyLight(report: DiagnosticAttempt,
  transport: Pick<MagicHomeTransport, 'queryState' | 'setPower'> = new MagicHomeTransport(report.host, { timeoutMs: 900 }),
  pause: (ms: number) => Promise<void> = ms => delay(ms),
) {
  if (!canIdentify(report)) throw new Error('Check a supported local light first.');
  let changed = false;
  const check = async () => {
    const state = await transport.queryState();
    if (state.capability !== report.capability) {
      changed = true;
      throw new Error('Controller type changed. Scan again.');
    }
    if (powerByte(state) !== (state.on ? 0x23 : 0x24)) throw new Error('Cannot determine power state.');
    return state;
  };
  const before = await check();
  const setAndCheck = async (on: boolean, restoring: boolean) => {
    for (let i = 0; i < 2; i++) {
      await pause(100);
      try {
        await transport.setPower(on);
        await pause(180);
        const state = await check();
        if (state.on === on) return state;
      } catch (error) {
        if (!(error instanceof Error) || changed) throw error;
        if (i === 1) throw new Error((restoring ? 'Power restoration' : 'Power change') + ' failed: ' + error.message);
      }
    }
    throw new Error(restoring ? 'Power restoration not confirmed. Check the light.' : 'Light did not change power.');
  };
  let after: DeviceState | undefined;
  try {
    await setAndCheck(!before.on, false);
    await pause(750);
  } finally {
    if (!changed) after = await setAndCheck(before.on, true);
  }
  if (!after) throw new Error('Power restoration not confirmed. Check the light.');
  return { on: after.on, ...(after.b6 ? { unavailableColor: !!after.unavailableColor, unverifiedBrightness: !after.unavailableColor } : { brightness: after.brightness }), checkedAt: new Date().toISOString() };
}

/** A single private controller, fixed state queries only. Raw responses are opt-in. */
export async function deviceReport(host: string, version: string, uiVersion?: string,
  options: { advanced?: boolean; cachedCore?: string; installedCore?: string; timeZone?: string } = {}) {
  if (typeof host !== 'string' || !isPrivateOrLocal(host) || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) {
    throw new Error('Diagnostics require a private LAN IPv4 address.');
  }
  const advanced = options.advanced === true;
  const validVersion = (value?: string) => typeof value === 'string' && /^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(value);
  const core = validVersion(options.cachedCore) ? options.cachedCore + ' (last reported)'
    : validVersion(options.installedCore) ? options.installedCore + ' (installed)' : 'unavailable';
  const attempts: QueryResult[] = [];
  const state = await new MagicHomeTransport(host, { timeoutMs: 1500 }).queryState(attempts, advanced).catch(() => undefined);
  const unsupported = attempts.some(a => a.outcome === 'unsupported' && a.bytes > 0);
  const status = state ? 'Online' : unsupported ? 'Unsupported' : 'Offline';
  const now = new Date();
  const format = (timeZone: string) => new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium', timeStyle: 'long', timeZone,
  }).format(now);
  let checked = format('UTC');
  if (typeof options.timeZone === 'string') {
    try { checked = format(options.timeZone); } catch { /* Use UTC for unknown zones. */ }
  }
  const lines = [
    'Magic Home Pro ' + version,
    'Homebridge core: ' + core,
    'Node.js ' + process.version,
    ...(validVersion(uiVersion) ? ['Homebridge UI ' + uiVersion] : []),
    'Checked: ' + checked,
    ...(advanced ? ['Advanced: raw TCP replies included where available. Review before sharing.'] : []),
    'TCP 5577: ' + status,
  ];
  for (const item of attempts) {
    const query = item.protocol === 'current' ? CURRENT_QUERY : LEGACY_QUERY;
    const header = item.header === undefined ? '' : ' · header 0x' + item.header.toString(16).padStart(2, '0');
    lines.push(item.protocol + ' tx=' + query.toString('hex') + ': ' + item.outcome + header + ' · ' + item.bytes + ' bytes');
    if (advanced && item.rx) lines.push(item.protocol + ' rx=' + item.rx);
  }
  if (state) {
    if (state.b6) lines.push('Protocol: Surplife B6 firmware 21 (whole-controller RGB)');
    lines.push('Detected control: ' + state.capability, 'Power: ' + (state.on ? 'On' : 'Off'));
    if (state.unavailableColor) lines.push('Colour and brightness unavailable; cached values may be stale.');
    else if (state.b6 && state.on) lines.push('Brightness unverified: controller value may be stale.');
    else if (!['switch', 'unknown'].includes(state.capability) && state.on) lines.push('Brightness: ' + state.brightness + '%');
  }
  return { status, report: lines.join('\n') };
}
