// Synthetic status record. The values and device ID are made up.
export const ID = '020000000001';
export const base = {
  2: 'W2', 4: '87', 6: '1000.40', 17: '1', 19: '2500000', 24: '2000000', 25: '1200000',
  26: '2160000', 27: '720000', 29: '8000', 40: '5000000.00', 41: '80.60', 44: '2500000.00',
};
export function status(changes = {}, length = 57, id = ID) {
  const fields = Array(length).fill('0');
  Object.assign(fields, base, changes);
  fields[length - 1] = 'END';
  return Buffer.from(Buffer.from(JSON.stringify({ device_id: id, state_string: fields.join(',') })).toString('hex'));
}
