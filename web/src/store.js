import { game } from './chain.js';

// Everything is tied to one deployment, so a redeploy starts clean.
const name = (key) => `coinflip:${game}:${key}`;

export const load = (key) => {
  const raw = localStorage.getItem(name(key));
  return raw === null ? null : JSON.parse(raw);
};
export const save = (key, value) => localStorage.setItem(name(key), JSON.stringify(value));
export const drop = (key) => localStorage.removeItem(name(key));
