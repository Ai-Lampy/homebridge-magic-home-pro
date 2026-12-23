import { dirname, join } from 'node:path';
import { env } from 'node:process';
import { HomebridgePluginUiServer } from '@homebridge/plugin-ui-utils';
import { filterLogger, normalizeConfig } from '../dist/config.js';
import { isPrivateOrLocal } from '../dist/network.js';
import { createRequire } from 'node:module';
import { deviceReport, canIdentify, diagnosticScan, identifyLight } from '../dist/diagnostics.js';

class MagicHomeUiServer extends HomebridgePluginUiServer {
  constructor() {
    super();
    const verified = new Map();
    let busy = false;
    const exclusive = async operation => {
      if (busy) throw new Error('Another light check is running. Please try again.');
      busy = true;
      try { return await operation(); } finally { busy = false; }
    };
    const require = createRequire(import.meta.url);
    const { version } = require('../package.json');
    let installedCore;
    try {
      const pkg = require(join(dirname(require.resolve('homebridge')), '..', 'package.json'));
      if (pkg.name === 'homebridge') installedCore = pkg.version;
    } catch { /* Homebridge may be installed separately from the UI. */ }
    this.onRequest('/device-report', payload => exclusive(() =>
      deviceReport(payload?.host, version, env.HOMEBRIDGE_UI_VERSION, {
        advanced: payload?.advanced === true, cachedCore: payload?.cachedCore,
        timeZone: payload?.timeZone, installedCore,
      })));
    this.onRequest('/identify', payload => exclusive(async () => {
      const match = verified.get(payload?.host);
      if (!match || match.capability !== payload?.capability || Date.now() - Date.parse(match.checkedAt) > 120000) {
        throw new Error('Refresh status or scan again before identifying a light.');
      }
      verified.delete(match.host);
      const result = await identifyLight(match);
      verified.set(match.host, { ...match, ...result });
      return result;
    }));
    this.onRequest('/diagnostic-scan', payload => exclusive(async () => {
      const config = normalizeConfig(payload?.config ?? {});
      const logger = filterLogger({
        info: message => this.pushEvent('scan-log', { level: 'info', message }),
        debug: message => this.pushEvent('scan-log', { level: 'debug', message }),
        warn: message => this.pushEvent('scan-log', { level: 'warn', message }),
        error: message => this.pushEvent('scan-log', { level: 'error', message }),
      }, config.logLevel);
      const cached = normalizeConfig({ devices: payload?.cachedDevices ?? [] }).devices;
      const known = [
        ...config.devices.map(device => ({
          host: device.host, name: device.name, mac: device.mac,
          source: 'configuration', sources: ['configuration'],
        })),
        ...cached.map(device => ({
          host: device.host, name: device.name, mac: device.mac,
          source: 'cache', sources: ['cache'],
        })),
      ];
      const statusOnly = payload?.statusOnly === true;
      const discovery = statusOnly ? {
        ...config.discovery, enabled: false, timeoutMs: 900,
        subnetProbe: { ...config.discovery.subnetProbe, enabled: false },
      } : config.discovery;
      const targets = statusOnly
        ? known.filter(d => isPrivateOrLocal(d.host) && !d.host.startsWith('127.'))
        : known;
      const report = await diagnosticScan(discovery, targets, logger, { active: !statusOnly && payload?.active === true });
      if (!statusOnly) verified.clear();
      else for (const target of targets) verified.delete(target.host);
      for (const item of report) {
        item.identifiable = canIdentify(item);
        if (item.identifiable) verified.set(item.host, item);
      }
      return report;
    }));
    this.ready();
  }
}

new MagicHomeUiServer();
