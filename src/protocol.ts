// Atomberg W2 local protocol.
// Field positions and capacities come from dtechterminal/ha-atomberg-water-purifier-local
// (MIT, see NOTICE). The tank level position comes from ankur-dm/AtombergHA (MIT).

export const COMMAND_PORT = 5600;
export const STATE_PORT = 5625;
export const READ_COMMAND = '{"read":1}';

const MIN_FIELDS = 53;
const MODES: Record<number, string> = {
  0: 'RO + UV',
  1: 'Adaptive',
  2: 'TasteTune 50-100 ppm',
  3: 'TasteTune 75-125 ppm',
  4: 'TasteTune 100-150 ppm',
  10: 'Vacay',
};

export const FILTERS = [
  { key: 'pre', name: 'Pre Filter' },
  { key: 'sediment', name: 'Sediment Filter' },
  { key: 'carbon', name: 'Pre Carbon Filter' },
  { key: 'ro', name: 'RO Membrane' },
  { key: 'uf', name: 'UF Membrane' },
  { key: 'uv', name: 'UV Lamp' },
  { key: 'pump', name: 'Pump' },
  { key: 'alkaliser', name: 'Alkaliser' },
] as const;
export type FilterKey = (typeof FILTERS)[number]['key'];

export interface PurifierState {
  firmware: string;
  mode: string;
  inputTds?: number;
  outputTds?: number;
  lifetimeWater?: number;
  waterSaved?: number;
  tankLevel?: number;
  /** Hours. The Atomberg app calls this Runtime; it is the UV lamp counter. */
  runtime?: number;
  filters: Partial<Record<FilterKey, number>>;
}

export type Message =
  | { type: 'beacon'; id: string }
  | { type: 'status'; id: string; state: PurifierState };

export function normalizeId(value: string): string | undefined {
  const id = value.toLowerCase().replace(/[:-]/g, '');
  return /^[0-9a-f]{12}$/.test(id) ? id : undefined;
}

/** Decodes a W2 beacon or full status. Anything else (fans, noise) returns undefined. */
export function decode(data: Buffer): Message | undefined {
  if (data.length === 0 || data.length > 8192) {
    return undefined;
  }
  const text = data.toString('latin1').trim();
  const beacon = /^([0-9a-fA-F]{12})_W2$/.exec(text);
  if (beacon) {
    return { type: 'beacon', id: beacon[1]!.toLowerCase() };
  }
  if (text.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(text)) {
    return undefined;
  }
  let message: unknown;
  try {
    message = JSON.parse(Buffer.from(text, 'hex').toString('utf8'));
  } catch {
    return undefined;
  }
  const { device_id, state_string } = (message ?? {}) as Record<string, unknown>;
  if (typeof device_id !== 'string' || typeof state_string !== 'string') {
    return undefined;
  }
  const id = normalizeId(device_id);
  const fields = state_string.split(',');
  if (!id || fields.length < MIN_FIELDS || fields[2] !== 'W2' || fields.at(-1) !== 'END') {
    return undefined;
  }
  return { type: 'status', id, state: parseFields(fields) };
}

function parseFields(fields: string[]): PurifierState {
  // A missing or invalid counter stays undefined; it must never look like zero.
  const num = (index: number): number | undefined => {
    const raw = fields[index]?.trim();
    const value = raw ? Number(raw) : NaN;
    return Number.isFinite(value) && value >= 0 && value <= 1e12 ? value : undefined;
  };
  const litres = (index: number) => {
    const value = num(index);
    return value === undefined ? undefined : value / 1000;
  };
  // Remaining capacity, rounded up as in the Atomberg app.
  const left = (used: number | undefined, capacity: number) =>
    used === undefined ? undefined : Math.max(0, Math.min(100, Math.ceil((1 - used / capacity) * 100)));

  const ro = litres(24);
  const uf = litres(25);
  const scaled = litres(40);
  // The app only uses the scaled counters after the first 100 scaled litres.
  const early = scaled !== undefined && scaled <= 100;
  const prefiltered = early ? (ro === undefined || uf === undefined ? undefined : 2 * ro + uf) : scaled;
  const membrane = scaled === undefined ? undefined : early ? ro : litres(44);
  const mode = num(17);
  const uvSeconds = num(26);

  return {
    firmware: fields[4] ?? '',
    mode: mode === undefined ? 'Unknown' : MODES[mode] ?? `Unknown (${mode})`,
    inputTds: num(6),
    outputTds: num(41),
    lifetimeWater: litres(19),
    waterSaved: ro === undefined || uf === undefined ? undefined : ro * 1.5 + uf * 3,
    tankLevel: litres(29),
    runtime: uvSeconds === undefined ? undefined : uvSeconds / 3600,
    filters: {
      pre: left(prefiltered, 25_000),
      sediment: left(prefiltered, 25_000),
      carbon: left(prefiltered, 25_000),
      ro: left(membrane, 12_500),
      uf: left(uf, 12_000),
      uv: left(uvSeconds, 6_000 * 3600),
      pump: left(num(27), 2_000 * 3600),
      alkaliser: left(litres(19), 12_500),
    },
  };
}
