'use strict';
// Простая проверка движка на реальных данных API.
const engine = require('./build-engine');

(async () => {
  const data = await engine.fetchData();
  const container = data.containers.find(c => c.exbo_id === 'g35n') || data.containers[0];
  const modes = ['sessions', 'open'];
  let failures = 0;
  for (const mode of modes) {
    const build = engine.buildForContainer(data.artifacts, container, { quality: 145, level: 15 }, mode, ['healing', 'speed'], new Map(), 0);
    if (!build) { console.error(`FAIL: сборка ${mode} не получена`); failures++; continue; }
    console.log(`\n[${mode}] ${build.container.name}: ${build.slots.length}/${build.container.capacity} слотов`);
    console.log(build.slots.map(s => `${s.index}. ${s.name}`).join('\n'));
    console.log('regen:', build.rawTotals.stamina_regeneration_bonus, 'EHP:', build.effectiveHealth, 'healing:', build.healingIndex);
    if (build.slots.length !== build.container.capacity) { console.error('FAIL: слоты не заполнены'); failures++; }
    if (!(build.rawTotals.stamina_regeneration_bonus > 0)) { console.error('FAIL: нет регенерации выносливости'); failures++; }
    const harmful = ['radiation_accumulation', 'thermal_accumulation', 'psycho_accumulation', 'biological_accumulation']
      .filter(k => (build.rawTotals[k] || 0) > 0);
    if (harmful.length) console.log('ВНИМАНИЕ накопления:', harmful.map(k => `${k}=${Math.round(build.rawTotals[k])}`).join(', '));
  }
  console.log(failures ? `\nFAILED: ${failures}` : '\nOK');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
