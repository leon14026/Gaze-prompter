import {
  DEFAULT_SETTINGS,
  isValidModel,
  sanitizeSettings,
  type CalibrationModel,
  type PrompterSettings,
} from '@gazeprompter/core';

const KEY = {
  script: 'gazeprompter.script.v1',
  settings: 'gazeprompter.settings.v1',
  calibration: 'gazeprompter.calibration.v1',
} as const;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage may be unavailable (private mode / quota); the app still works */
  }
}

export function loadScript(): string | null {
  return read(KEY.script);
}

export function saveScript(text: string): void {
  write(KEY.script, text);
}

export function loadSettings(): PrompterSettings {
  const raw = read(KEY.settings);
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    const saved = JSON.parse(raw) as Record<string, unknown> | null;
    // 600 ms was the old default (never a deliberate choice), so move those users to the faster default.
    if (saved && saved.dwellMs === 600) delete saved.dwellMs;
    return sanitizeSettings(saved);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: PrompterSettings): void {
  write(KEY.settings, JSON.stringify(s));
}

export interface StoredCalibration {
  model: CalibrationModel;
  viewport: { w: number; h: number };
  meanErrorPctWidth: number;
  /** Left-right (% of width) and up-down (% of height) error; missing in older saves. */
  meanErrXPct?: number;
  meanErrYPct?: number;
  zoneAccuracy: number;
  rating: 'good' | 'ok' | 'poor';
  savedAt: number;
}

export function loadCalibration(): StoredCalibration | null {
  const raw = read(KEY.calibration);
  if (!raw) return null;
  try {
    const c = JSON.parse(raw) as Partial<StoredCalibration>;
    if (!c || !isValidModel(c.model) || !c.viewport || typeof c.savedAt !== 'number') return null;
    return c as StoredCalibration;
  } catch {
    return null;
  }
}

/** True when a calibration from an older version is saved (it can no longer be used). */
export function hasOutdatedCalibration(): boolean {
  const raw = read(KEY.calibration);
  return raw !== null && raw !== '' && loadCalibration() === null;
}

export function saveCalibration(c: StoredCalibration): void {
  write(KEY.calibration, JSON.stringify(c));
}

export function clearCalibration(): void {
  try {
    localStorage.removeItem(KEY.calibration);
  } catch {
    /* ignore */
  }
}
