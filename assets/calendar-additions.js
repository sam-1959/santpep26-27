// Partits confirmats pendents d’importació al calendari web.
(function (root) {
  const games = [
    {date:'2026-12-19', dow:6, time:'13:45', team:'Cadet A', fam:'CADET', sex:'M', rival:'UE.MONTGAT - VERMELL', home:false, loc:'POLIESP. MUNICIPAL SILVIA DOMINGUEZ', phase:'Fases de permanència'},
    {date:'2026-12-20', dow:0, time:'18:00', team:'Júnior B', fam:'JÚNIOR', sex:'F', rival:'CB BOET MATARÓ 2010', home:false, loc:'POLIESPORTIU EUSEBI MILLAN', phase:'Fases d’ascens'},
    {date:'2026-12-19', dow:6, time:'17:45', team:'Júnior B', fam:'JÚNIOR', sex:'F', rival:'CB BOET MATARÓ 2010', home:true, loc:'Poliesportiu La Colina', phase:'Fases d’ascens'},
    {date:'2026-12-20', dow:0, time:'17:45', team:'Cadet A', fam:'CADET', sex:'M', rival:'UE.MONTGAT - VERMELL', home:true, loc:'Poliesportiu La Colina', phase:'Fases de permanència'}
  ];
  function normalize(value) {
    return String(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }
  function applyCalendarAdditions(data, importedGames) {
    games.concat(importedGames || []).forEach(function (game) {
      const matches = data.weeks.flatMap(function (week) { return week.games || []; }).filter(function (item) {
        return item.date === game.date && item.team === game.team && item.sex === game.sex &&
          normalize(item.rival) === normalize(game.rival) && !!item.home === !!game.home;
      });
      if (matches.length) {
        if (matches.length === 1 && game.calendarId && game.icalUid &&
            !matches[0].calendarId && !matches[0].icalUid) {
          matches[0].calendarId = game.calendarId;
          matches[0].icalUid = game.icalUid;
        }
        return;
      }
      const date = new Date(game.date + 'T12:00:00Z');
      date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
      const monday = date.toISOString().slice(0, 10);
      let week = data.weeks.find(function (item) { return item.monday === monday; });
      if (!week) {
        week = {monday:monday, games:[]};
        data.weeks.push(week);
        data.weeks.sort(function (a,b) { return a.monday.localeCompare(b.monday); });
      }
      week.games.push(Object.assign({}, game));
      week.games.sort(function (a,b) { return (a.date+'T'+a.time).localeCompare(b.date+'T'+b.time); });
    });
    return data;
  }
  root.applyCalendarAdditions = applyCalendarAdditions;
  if (typeof module !== 'undefined' && module.exports) module.exports = applyCalendarAdditions;
})(typeof window !== 'undefined' ? window : globalThis);
