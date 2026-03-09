import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as yaml from 'js-yaml';
import type { BastionConfig } from '../types';

const CONFIG_DIR = path.join(os.homedir(), '.bastionctl');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.yaml');

export function loadConfig(): BastionConfig {
  if (!fs.existsSync(CONFIG_FILE)) {
    return {};
  }
  const raw = fs.readFileSync(CONFIG_FILE, 'utf-8');
  return (yaml.load(raw) as BastionConfig) ?? {};
}

export function saveConfig(config: BastionConfig): void {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  const existing = loadConfig();
  const merged = { ...existing, ...config };
  // undefined のキーは YAML に書き出さない
  const cleaned = Object.fromEntries(
    Object.entries(merged).filter(([, v]) => v !== undefined),
  );
  fs.writeFileSync(CONFIG_FILE, yaml.dump(cleaned), 'utf-8');
}

export function getConfigPath(): string {
  return CONFIG_FILE;
}
