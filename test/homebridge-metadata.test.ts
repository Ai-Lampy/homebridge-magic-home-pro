import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('Homebridge plugin metadata', () => {
  it('explicitly loads Node types for the TypeScript 6 build', () => {
    const config = JSON.parse(fs.readFileSync('tsconfig.json', 'utf8'));
    expect(config.compilerOptions.types).toContain('node');
  });
  it('declares the package fields used by Homebridge', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    expect(pkg).toMatchObject({
      name: 'homebridge-magic-home-pro',
      displayName: 'Magic Home Pro',
      version: '0.7.1-beta.4',
      main: 'dist/index.js',
      engines: { homebridge: '^2.0.0', node: '^22.12.0 || ^24.0.0 || ^26.0.0' },
      funding: { type: 'paypal', url: 'https://paypal.me/lxmitch' },
    });
    expect(pkg.keywords).toEqual([
      'homebridge-plugin', 'supports-hap', 'homebridge', 'homekit', 'apple-home', 'magic-home',
      'magic-home-pro', 'magichome', 'lednet', 'led-controller', 'wifi-led', 'led-strip',
      'lightbulb', 'dimmer', 'rgb', 'rgbw', 'rgbww', 'rgbcct', 'cct', 'smart-lighting',
      'local-control', 'lan',
    ]);
    expect(pkg.keywords).not.toContain('supports-matter');
    expect(pkg.devDependencies.homebridge).toBe('^2.6.0');
    const dependencyMajor = (name: string): number => Number.parseInt(pkg.devDependencies[name], 10);
    expect(dependencyMajor('@eslint/js')).toBe(9);
    expect(dependencyMajor('eslint')).toBe(9);
    expect([5, 6]).toContain(dependencyMajor('typescript'));
    expect(dependencyMajor('typescript-eslint')).toBe(8);
    expect(dependencyMajor('vitest')).toBe(5);
    for (const field of ['dependencies', 'optionalDependencies', 'bundledDependencies', 'peerDependencies']) {
      const declaration = pkg[field];
      if (Array.isArray(declaration)) expect(declaration).not.toContain('homebridge');
      else expect(declaration ?? {}).not.toHaveProperty('homebridge');
    }
    expect(fs.readFileSync('LICENSE', 'utf8')).toContain('IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE');
  });

  it('uses a strict object schema with the expected platform identity', () => {
    const configSchema = JSON.parse(fs.readFileSync('config.schema.json', 'utf8'));
    expect(configSchema).toMatchObject({
      pluginAlias: 'MagicHomePro',
      pluginType: 'platform',
      singular: true,
      customUi: true,
      schema: {
        type: 'object',
        required: ['name'],
        additionalProperties: false,
      },
    });
    expect(configSchema.schema.properties.devices.items.properties.colorOrder).not.toHaveProperty('default');
    expect(configSchema.schema.properties.devices.items.properties.detectedCapability.enum).toContain('dimmer');
  });

  it('publishes a Homebridge UI fragment rather than a complete HTML document', () => {
    const ui = fs.readFileSync('homebridge-ui/public/index.html', 'utf8');
    expect(ui).not.toMatch(/<(?:html|head|body)\b/i);
    expect(ui).not.toContain('<textarea');
    expect(ui).toContain('homebridge.getPluginConfig()');
    expect(ui).toContain('Scan for Devices');
    expect(ui).toContain('Add Device');
    expect(ui).toContain('Devices');
    expect(ui).toContain('Remove Device');
    expect(ui).toContain('Confirm Remove');
    expect(ui).not.toContain('window.confirm');
    expect(ui).toContain('Enable Colour Control');
    expect(ui).toContain('Enable Colour Order');
    expect(ui).toContain('colorControlField.hidden = !colorControlEnabled.checked');
    expect(ui).toContain('colorOrderField.hidden = !colorOrderEnabled.checked');
    expect(ui).toContain("throw new Error('Enter a valid IPv4 address.')");
    expect(ui).toContain('mac.readOnly = true');
    expect(ui).toContain('Detected control:');
    expect(ui).toContain('CCT control: enabled');
    expect(ui).toContain('Colour control:');
    expect(ui).toContain('Colour order:');
    expect(ui).toContain('height: 40px');
    expect(ui).toContain('font-size: 12px');
    expect(ui.indexOf('id="configured-devices"')).toBeLessThan(ui.indexOf('alert alert-info room-note'));
    expect(ui).toContain('homebridge.getCachedAccessories()');
    expect(ui).toContain('cachedDevices: cachedAccessories.map');
    expect(ui).toContain('background: #fff');
    expect(ui).toContain('Configured devices');
    expect(ui).toContain('Edit Details');
    expect(ui).toContain('role="tablist"');
    expect(ui).toContain('aria-selected');
    expect(ui).toContain('id="config-status"');
    expect(ui).not.toContain('homebridge.toast.success');
    for (const field of ['Device Name', 'Location / Room label', 'Device Type', 'CCT Control', 'Colour Control', 'Colour Order']) {
      expect(ui).toContain(field);
    }
    for (const profile of ['RGB', 'RGBW', 'RGBWW', 'RGBCCT', 'RGBWCCT', 'RGBWWCW']) {
      expect(ui).toContain(profile);
    }
    expect(ui).toContain('homebridge.savePluginConfig()');
  });

  it('provides release notes for the package version', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    const notes = execFileSync(process.execPath, ['scripts/extract-release-notes.mjs', pkg.version], {
      encoding: 'utf8',
    });
    expect(notes.trim().length).toBeGreaterThan(0);
    const workflow = fs.readFileSync('.github/workflows/publish-npm.yml', 'utf8');
    expect(workflow).toContain('gh release create');
    expect(workflow).toContain('--notes-file release-notes.md');
    expect(workflow).toContain('echo "tag=beta"');
    expect(workflow).toContain('echo "tag=latest"');
    expect(workflow).toContain('npm publish --tag "$NPM_TAG" --provenance --access public');
    expect(workflow).toContain('--prerelease');
  });

  it('tests every supported Node.js version on each GitHub update', () => {
    const workflow = fs.readFileSync('.github/workflows/test-node.yml', 'utf8');
    expect(workflow).toMatch(/\bpush:/);
    expect(workflow).toMatch(/\bpull_request:/);
    for (const version of ['22', '24', '26']) expect(workflow).toContain(`- ${version}`);
    const publishWorkflow = fs.readFileSync('.github/workflows/publish-npm.yml', 'utf8');
    expect(publishWorkflow).toContain('needs: test-node-support');
    expect(workflow).toContain('npm pack --dry-run --ignore-scripts');
  });

  it('publishes repository security, contribution, and dependency-update policies', () => {
    expect(fs.readFileSync('SECURITY.md', 'utf8')).toContain('Private Vulnerability Reporting');
    expect(fs.readFileSync('CONTRIBUTING.md', 'utf8')).toContain('pnpm run check');
    const dependabot = fs.readFileSync('.github/dependabot.yml', 'utf8');
    expect(dependabot).toContain('package-ecosystem: npm');
    expect(dependabot).toContain('package-ecosystem: github-actions');
    expect(dependabot).toContain('dependency-name: typescript');
    expect(dependabot).toContain('dependency-name: eslint');
  });
});
