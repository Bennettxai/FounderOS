import { describe, expect, test } from 'vitest';
import { agentTone, statusLabel } from '../src/shared/status';

describe('agentTone: the status dot tells the truth', () => {
  test('active is ok', () => expect(agentTone('active')).toBe('ok'));
  test('idle and training are warn', () => {
    expect(agentTone('idle')).toBe('warn');
    expect(agentTone('training')).toBe('warn');
  });
  test('planned is off: it is not running', () => expect(agentTone('planned')).toBe('off'));
  test('error states are err', () => {
    expect(agentTone('error')).toBe('err');
    expect(agentTone('failed')).toBe('err');
  });
  test('an unknown status is off, never ok', () => {
    expect(agentTone('rebooting')).toBe('off');
    expect(agentTone('')).toBe('off');
  });
  test('case does not matter', () => expect(agentTone('ACTIVE')).toBe('ok'));
});

describe('statusLabel', () => {
  test('shows the reported status, uppercased', () => {
    expect(statusLabel('planned')).toBe('PLANNED');
    expect(statusLabel('rebooting')).toBe('REBOOTING');
  });
  test('says unknown when there is nothing', () => expect(statusLabel('  ')).toBe('UNKNOWN'));
});
