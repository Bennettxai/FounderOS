import { execFileSync } from 'node:child_process';
import { expect, test } from 'vitest';
import source from '../src/main/machines/desktop-idle.py?raw';

test('the exact guest probe accepts only a known desktop, idle input and no network activity', () => {
  // Exercise the guest code against synthetic /proc records, without touching a live desktop.
  const checks = `
assert classify(1800000, ["systemd","Xorg","xfce4-session","dbus-daemon"], []) == "idle"
assert classify(1799999, ["systemd","Xorg"], []) == "busy"
assert classify(1800000, [], []) != "idle"
assert classify(1800000, ["systemd","Xorg","unknown-worker"], []) != "idle"
assert classify(1800000, ["systemd","Xorg","chrome"], []) != "idle"
assert classify(1800000, ["systemd","Xorg","bash"], []) != "idle"
assert classify(1800000, ["systemd","Xorg","sshd"], ["01"]) != "idle"
assert classify(1800000, ["systemd","Xorg","sshd"], ["0A"]) == "idle"
assert classify(1800000, ["systemd"], []) != "idle"
`;
  const script = 'import sys\nsys.argv=["idle","1800000"]\n__name__="test"\n' + source + checks;
  expect(execFileSync('python3', ['-I', '-S', '-c', script], { encoding: 'utf8' })).toBe('');
});
