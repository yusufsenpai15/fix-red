// ========== SETTINGS MODULE ==========
import fs from 'fs';
import { SETTINGS_DB } from './config.js';

const DEFAULT_SETTINGS = {
  cooldown_duration: 60000,
};

export function getSettings() {
  try {
    if (!fs.existsSync(SETTINGS_DB)) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(SETTINGS_DB, 'utf8')) };
  } catch { return { ...DEFAULT_SETTINGS }; }
}

export function setSetting(key, value) {
  const s = getSettings();
  s[key] = value;
  fs.mkdirSync('database', { recursive: true });
  fs.writeFileSync(SETTINGS_DB, JSON.stringify(s, null, 2), 'utf8');
}

export function getSetting(key) {
  return getSettings()[key] ?? DEFAULT_SETTINGS[key];
}

export function saveSettings(data) {
  fs.mkdirSync('database', { recursive: true });
  fs.writeFileSync(SETTINGS_DB, JSON.stringify({ ...DEFAULT_SETTINGS, ...data }, null, 2), 'utf8');
}
