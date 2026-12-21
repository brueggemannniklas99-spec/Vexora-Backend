'use strict';

const LOADOUT_SLOTS = Object.freeze({
  character: 'outfit',
  backpack: 'backpack',
  pickaxe: 'pickaxe',
  glider: 'glider',
  wrap: 'wrap',
  emote: 'emote',
});

function updateLoadout(current, slot, cosmeticId, index = 0) {
  if (!Object.hasOwn(LOADOUT_SLOTS, slot)) throw new TypeError('Unknown loadout slot');
  if (slot === 'emote' && (!Number.isInteger(index) || index < 0 || index > 5)) {
    throw new RangeError('Emote index must be between 0 and 5');
  }
  const loadout = { ...(current || {}) };
  if (slot === 'emote') {
    const dances = Array.isArray(loadout.dance) ? [...loadout.dance] : [];
    while (dances.length <= index) dances.push(null);
    dances[index] = cosmeticId;
    loadout.dance = dances;
  } else if (cosmeticId === null) {
    delete loadout[slot];
  } else {
    loadout[slot] = cosmeticId;
  }
  return loadout;
}

module.exports = { LOADOUT_SLOTS, updateLoadout };
