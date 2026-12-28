'use strict';

(function expose(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.TokenMonitorQoderDisplay = api;
})(typeof window !== 'undefined' ? window : null, function createQoderDisplay() {
  const IDS = Object.freeze(['qoder', 'qodercn']);
  const isQoder = (id) => IDS.includes(id);

  function trackingState(clients) {
    const selected = new Set(String(clients || '').split(','));
    return { checked: IDS.every(id => selected.has(id)), mixed: IDS.some(id => selected.has(id)) && !IDS.every(id => selected.has(id)) };
  }

  function setTracked(clients, checked) {
    const selected = String(clients || '').split(',').filter(Boolean).filter(id => !isQoder(id));
    return [...selected, ...(checked ? IDS : [])].join(',');
  }

  function healthDetail(editions) {
    const groups = (type) => editions.map(({ detail }) => detail.groups.find(group => group.id === type));
    const sources = groups('source');
    const data = groups('data');
    const checkedCount = sources.reduce((total, group) => total + group.checkedCount, 0);
    const detectedCount = sources.reduce((total, group) => total + group.detectedCount, 0);
    return {
      groups: [
        { ...sources[0], checkedCount, detectedCount, state: checkedCount === 0 ? 'unknown' : detectedCount > 0 ? 'detected' : 'missing', checks: sources.flatMap(group => group.checks) },
        { id: 'collection', key: 'settings.tools.health.sync', editions: editions.map(({ id, detail }) => ({ id, collection: detail.groups.find(group => group.id === 'collection') })) },
        { ...data[0], periods: ['today', 'month', 'allTime'].map(period => ({
          period,
          tokens: data.reduce((total, group) => total + group.periods.find(entry => entry.period === period).tokens, 0),
          cost: data.reduce((total, group) => total + group.periods.find(entry => entry.period === period).cost, 0)
        })), lastActivityDay: data.map(group => group.lastActivityDay).filter(Boolean).sort().at(-1) || '' }
      ],
      notes: editions.flatMap(({ id, detail }) => detail.notes.map(note => ({ ...note, clientId: id })))
    };
  }

  return { IDS, isQoder, trackingState, setTracked, healthDetail };
});
