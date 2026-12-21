// Static game data: platforms, enemy types, game modes and wave generation.

const L = (cost, dmg, range, rate, extra = {}) => ({ cost, dmg, range, rate, ...extra });

// Seconds a platform spends offline to reach each level (index = target level).
export const UPGRADE_TIME = [0, 2, 3.5, 5.5, 9];
export const SELL_RATE = 0.75;

export const TOWERS = {
  emitter: {
    name: 'Basic Emitter', finalName: 'Rail Lance', color: '#7dd3fc',
    ground: true, air: true, shot: 'bolt',
    blurb: 'Cheapest platform and the main maze wall. Hits ground and air.',
    finalBlurb: 'Long-range rail shot that hits instantly.',
    levels: [
      L(5, 8, 2.6, 1), L(10, 18, 2.7, 1), L(25, 36, 2.8, 1),
      L(55, 72, 3.0, 1), L(150, 260, 4.2, 0.8, { rail: true }),
    ],
  },
  rapid: {
    name: 'Rapid Projector', finalName: 'Pulse Array', color: '#fbbf24',
    ground: true, air: true, shot: 'bolt',
    blurb: 'Low damage per shot, very fast fire. Hits ground and air.',
    finalBlurb: 'Very high sustained output.',
    levels: [
      L(15, 4, 3.0, 4), L(25, 8, 3.0, 4.2), L(50, 16, 3.2, 4.5),
      L(100, 30, 3.4, 5), L(200, 62, 3.8, 6.5),
    ],
  },
  launcher: {
    name: 'Area Launcher', finalName: 'Barrage Platform', color: '#fb923c',
    ground: true, air: false, shot: 'shell',
    blurb: 'Long range splash shells. Great against ground clusters. Ground only.',
    finalBlurb: 'Fires a three-shell barrage.',
    levels: [
      L(20, 14, 3.6, 0.65, { splash: 1.0 }), L(30, 30, 3.8, 0.65, { splash: 1.1 }),
      L(60, 64, 4.0, 0.65, { splash: 1.2 }), L(120, 135, 4.3, 0.7, { splash: 1.3 }),
      L(250, 220, 5.2, 0.75, { splash: 1.6, shells: 3 }),
    ],
  },
  impact: {
    name: 'Impact Platform', finalName: 'Seismic Disruptor', color: '#c084fc',
    ground: true, air: false, shot: 'quake',
    blurb: 'Short range shockwave that hits everything around it and can stun. Ground only.',
    finalBlurb: 'Huge shockwave with a high stun chance.',
    levels: [
      L(30, 24, 1.6, 0.7, { stun: 0.10, stunTime: 0.6 }), L(40, 50, 1.6, 0.7, { stun: 0.12, stunTime: 0.7 }),
      L(80, 105, 1.7, 0.7, { stun: 0.15, stunTime: 0.8 }), L(160, 220, 1.8, 0.75, { stun: 0.18, stunTime: 0.9 }),
      L(320, 620, 2.3, 0.8, { stun: 0.30, stunTime: 1.3 }),
    ],
  },
  cryo: {
    name: 'Cryo Array', finalName: 'Blizzard Array', color: '#a5f3fc',
    ground: true, air: true, shot: 'beam',
    blurb: 'Slows its target. Weak against resistant units. Hits ground and air.',
    finalBlurb: 'Freezes every enemy in range at once.',
    levels: [
      L(25, 2, 2.6, 1, { slow: 0.5, slowTime: 2.5 }), L(30, 4, 2.7, 1, { slow: 0.45, slowTime: 2.5 }),
      L(60, 8, 2.8, 1, { slow: 0.4, slowTime: 2.5 }), L(120, 16, 3.0, 1, { slow: 0.35, slowTime: 2.5 }),
      L(240, 40, 3.6, 1, { slow: 0.25, slowTime: 3, aoe: true }),
    ],
  },
  specialist: {
    name: 'Flak Lancer', finalName: 'Skyfall Battery', color: '#4ade80',
    ground: false, air: true, shot: 'missile',
    blurb: 'Anti-air missiles that leave a corroding burn. Air only.',
    finalBlurb: 'Locks on to three air targets per volley.',
    levels: [
      L(30, 30, 3.8, 1, { dot: 4, multi: 1 }), L(40, 65, 4.0, 1, { dot: 8, multi: 1 }),
      L(80, 140, 4.2, 1, { dot: 16, multi: 1 }), L(160, 300, 4.5, 1, { dot: 35, multi: 2 }),
      L(320, 800, 5.5, 1, { dot: 100, multi: 3 }),
    ],
  },
};
export const TOWER_ORDER = ['emitter', 'rapid', 'launcher', 'impact', 'cryo', 'specialist'];

// hp is a multiplier on the wave's base health; speed in cells per second.
export const CREEPS = {
  standard: { name: 'Standard', color: '#f87171', hp: 1, speed: 1.6, count: 10, interval: 0.9, reward: 1,
    desc: 'Basic ground units.' },
  cluster: { name: 'Cluster', color: '#fb7185', hp: 0.45, speed: 1.6, count: 20, interval: 0.22, reward: 0.5,
    desc: 'Arrive in tight groups. Splash damage shines.' },
  swift: { name: 'Swift', color: '#facc15', hp: 0.75, speed: 3.0, count: 10, interval: 0.7, reward: 1,
    desc: 'Twice as fast as normal.' },
  dividing: { name: 'Dividing', color: '#34d399', hp: 1.7, speed: 1.4, count: 4, interval: 1.6, reward: 1,
    splits: 2, gens: 2, desc: 'Split into smaller offspring when destroyed, twice over.' },
  resistant: { name: 'Resistant', color: '#94a3b8', hp: 1.15, speed: 1.5, count: 10, interval: 0.9, reward: 1.2,
    resistant: true, desc: 'Barely slowed and cannot be stunned.' },
  aerial: { name: 'Aerial', color: '#60a5fa', hp: 0.9, speed: 1.5, count: 8, interval: 1.0, reward: 1.1,
    air: true, desc: 'Fly straight over the maze. Need anti-air.' },
  boss: { name: 'Boss', color: '#f472b6', hp: 18, speed: 0.75, count: 1, interval: 2, reward: 15,
    desc: 'Huge health and bounty. May inherit the traits of the waves around it.' },
};

const CYCLE = ['standard', 'cluster', 'swift', 'dividing', 'resistant', 'aerial'];

// Difficulty knobs (all optional): lives, credits, hpMul, growth (health per wave),
// rewardGrow (kill reward growth per wave, default 0.15), countMul, countGrow (extra enemies per wave), rewardMul, waveTimer, escortFrom
// (from this wave on, ground waves bring a few flyers along).
export const MODES = [
  { id: 'easy', group: 'Classic', name: 'Easy', desc: 'One entry on the left, 30 integrity, more time between waves.',
    entries: ['left'], lives: 30, credits: 80, hpMul: 0.8, growth: 1.085, countMul: 0.8, rewardMul: 1.15, rewardGrow: 0.25,
    waveTimer: 30, waves: 50 },
  { id: 'standard', group: 'Classic', name: 'Standard', desc: 'Left and top entries. Flyers start escorting ground waves from wave 16.',
    entries: ['left', 'top'], credits: 50, growth: 1.095, rewardGrow: 0.25, countGrow: 0.01, escortFrom: 16, waves: 50 },
  { id: 'hard', group: 'Classic', name: 'Hard', desc: 'Tougher waves, 15 integrity, 20 seconds between waves and escorts from wave 11.',
    entries: ['left', 'top'], lives: 15, credits: 60, hpMul: 1.15, growth: 1.10, rewardGrow: 0.25, countGrow: 0.015, rewardMul: 0.95,
    waveTimer: 20, escortFrom: 11, twinBoss: true, waves: 50 },
  { id: 'emitters', group: 'Challenge', name: 'Emitters only', desc: 'Only Basic Emitters and Cryo Arrays are available.',
    entries: ['left', 'top'], credits: 60, towers: ['emitter', 'cryo'], waves: 40 },
  { id: 'budget', group: 'Challenge', name: 'Fixed budget', desc: '600 credits for the whole game. Kills pay nothing.',
    entries: ['left'], credits: 600, rewardMul: 0, noEarlyBonus: true, waves: 40 },
  { id: 'century', group: 'Challenge', name: 'Century', desc: 'One hundred waves. How far can you go?',
    entries: ['left', 'top'], credits: 50, growth: 1.105, countGrow: 0.01, escortFrom: 16, waves: 100 },
  { id: 'blitz', group: 'Challenge', name: 'Blitz', desc: 'Waves every 10 seconds. Clear 40 against the clock.',
    entries: ['left'], credits: 70, waveTimer: 10, waves: 40, timed: true },
  { id: 'asteroids', group: 'Variant', name: 'Asteroid field', desc: 'Fixed asteroids litter the sector. Build around them.',
    entries: ['left', 'top'], credits: 50, rocks: 0.1, waves: 50 },
  { id: 'swarm', group: 'Variant', name: 'Swarm', desc: 'Only cluster, dividing and swift waves.',
    entries: ['left', 'top'], credits: 60, cycle: ['cluster', 'dividing', 'swift'], waves: 50 },
];

export function baseHp(w, growth = 1.1) {
  let h = 20;
  for (let i = 1; i < w; i++) h *= i < 50 ? growth : 1.045;
  return h * (1 + 0.02 * (w - 1));
}

// Describe wave w (1-based) for a mode.
export function waveSpec(mode, w) {
  const cycle = mode.cycle || CYCLE;
  const isBoss = w % 10 === 0;
  const type = isBoss ? 'boss' : cycle[(w - 1) % cycle.length];
  // Bosses take on the trait of the wave before them.
  const trait = isBoss ? cycle[(w - 2) % cycle.length] : type;
  const t = CREEPS[type];
  const hpMul = mode.hpMul || 1;
  const countMul = mode.countMul || 1;
  const spec = {
    wave: w, type, trait, boss: isBoss,
    hp: baseHp(w, mode.growth) * t.hp * hpMul,
    speed: t.speed,
    count: Math.max(1, Math.round(t.count * countMul * (1 + (mode.countGrow || 0) * (w - 1)))),
    interval: t.interval,
    reward: t.reward * (1 + (mode.rewardGrow ?? 0.15) * (w - 1)) * (mode.rewardMul ?? 1),
    air: !!t.air, resistant: !!t.resistant, splits: t.splits || 0, gens: t.gens || 0,
  };
  if (isBoss) {
    spec.count = mode.twinBoss && w >= 20 ? 2 : 1;
    if (trait === 'swift') spec.speed *= 1.7;
    if (trait === 'resistant') spec.resistant = true;
    if (trait === 'aerial') spec.air = true;
    if (trait === 'dividing') { spec.splits = 2; spec.gens = 1; }
    if (trait === 'cluster') { spec.count += 2; spec.hp *= 0.55; spec.interval = 0.8; }
  }
  // Escort flyers ride along with later ground waves, so anti-air can't be skipped.
  if (mode.escortFrom && w >= mode.escortFrom && !spec.air && type !== 'aerial') {
    const a = CREEPS.aerial;
    spec.escort = {
      wave: w, type: 'aerial', trait: 'aerial', boss: false, escortOf: type,
      hp: baseHp(w, mode.growth) * a.hp * 0.7 * hpMul, speed: a.speed,
      count: 2 + Math.floor((w - mode.escortFrom) / 8), interval: 1.6,
      reward: a.reward * (1 + (mode.rewardGrow ?? 0.15) * (w - 1)) * (mode.rewardMul ?? 1),
      air: true, resistant: false, splits: 0, gens: 0,
    };
  }
  return spec;
}

export function traitLabel(spec) {
  if (!spec.boss) return CREEPS[spec.type].name + (spec.escort ? ' + air' : '');
  const tr = { swift: 'Swift', resistant: 'Resistant', aerial: 'Aerial', dividing: 'Dividing', cluster: 'Cluster' }[spec.trait];
  return (tr ? `${tr} boss` : 'Boss') + (spec.escort ? ' + air' : '');
}
