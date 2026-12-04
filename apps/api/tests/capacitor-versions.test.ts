// An APK builder installs the newest release of any Capacitor package the app does not declare.
// A new major then arrives unasked and can need a newer Node than the build runs on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

type Manifest = { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
const read = (path: string) => JSON.parse(readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8'));

test('capacitor: core, cli, android and every plugin are declared and locked on one major', () => {
  const pkg = read('package.json') as Manifest;
  const declared = { ...pkg.dependencies, ...pkg.devDependencies };
  const names = Object.keys(declared).filter((n) => n.startsWith('@capacitor/'));
  for (const needed of ['@capacitor/core', '@capacitor/cli', '@capacitor/android']) assert.ok(names.includes(needed), `${needed} must be declared`);
  const locked = (read('package-lock.json') as { packages: Record<string, { version: string }> }).packages;
  const major = (v: string) => v.replace(/^\D*/, '').split('.')[0];
  const expected = major(declared['@capacitor/core']!);
  for (const name of names) {
    assert.match(declared[name]!, /^[\^~]?\d/, `${name} needs a bounded version`);
    assert.equal(major(declared[name]!), expected, name);
    assert.equal(major(locked[`node_modules/${name}`]!.version), expected, `${name} in package-lock.json`);
  }
});
