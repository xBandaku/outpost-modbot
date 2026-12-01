// Giveaway helpers: picking winners and storing running giveaways so they survive restarts.
import { randomInt } from 'node:crypto';
import { JsonFile } from './jsonfile.js';

/** Picks up to `count` different winners, skipping bots. `rand(n)` returns 0..n-1. */
export function pickWinners(users, count, rand = randomInt) {
  const pool = users.filter((u) => !u.bot);
  const winners = [];
  while (winners.length < count && pool.length) {
    winners.push(pool.splice(rand(pool.length), 1)[0]);
  }
  return winners;
}

export class GiveawayStore {
  constructor(path) {
    this.file = new JsonFile(path, { giveaways: [] });
  }

  add(g) {
    this.file.data.giveaways.push(g);
    this.file.save();
  }

  get(messageId) {
    return this.file.data.giveaways.find((g) => g.messageId === messageId) ?? null;
  }

  running() {
    return this.file.data.giveaways.filter((g) => !g.ended);
  }

  markEnded(messageId, winnerIds) {
    const g = this.get(messageId);
    if (!g) return;
    g.ended = true;
    g.winnerIds = winnerIds;
    this.file.save();
  }
}
