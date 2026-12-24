// Apps Script Web App — avís immediat dels canvis manuals de Calendaris de partits.
//
// Desplegament:
// 1. Crea un projecte nou a https://script.google.com/ i enganxa-hi aquest fitxer.
// 2. Deploy > New deployment > Web app.
// 3. Execute as: Me.
// 4. Who has access: Anyone.
// 5. Executa `autoritzarAvisosCanvisManualsCalendar()` des de l'editor i
//    autoritza MailApp i UrlFetchApp (no envia cap correu).
// 6. Copia la URL acabada en /exec a CALENDAR_MANUAL_NOTIFY_URL de partits.html.
//
// El servei valida el token de Firebase de l'usuari que desa el canvi i només
// accepta correus inclosos a la taula de contactes de la temporada.

var FIREBASE_DB_URL = "https://coord-fa09e-default-rtdb.europe-west1.firebasedatabase.app";
var FIREBASE_API_KEY = "AIzaSyDge8IFez-I-HhyFDx0ch0Jr1-NYLHDWRU";
// Credencials del compte de servei: desa-les a Project settings > Script
// properties, mai al codi. Són les mateixes dues propietats que fa servir
// l'script de quotes de fisioteràpia.
var FIREBASE_SCOPE = "https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email";
var FIREBASE_ACCESS_TOKEN = "";
var SEASON_CONTACTS_PATH = "seasonContacts/season-26-27";
var CALENDAR_FIREBASE_PATH = "calendarGames/season-26-27";
var GAME_EDITS_FIREBASE_PATH = "calendarGameEdits/season-26-27";
var TABLE_ASSIGNMENTS_FIREBASE_PATH = "miniTablesAssignments/season-26-27";
var TABLE_PEOPLE_FIREBASE_PATH = "miniTablesPeople/season-26-27";
var TABLE_RESTRICTIONS_ALERT_PATH = CALENDAR_FIREBASE_PATH + "/tableRestrictionAlerts";
var OWN_TEAM_CODES = {
  "Infantil A|M": "IAM", "Infantil B|M": "IBM", "Premini B|M": "PBM", "Premini A|M": "PAM",
  "Mini A|M": "MAM", "Mini B|M": "MBM", "Cadet A|M": "CAM", "Cadet B|M": "CBM",
  "Júnior A|M": "JAM", "Júnior B|M": "JBM", "Sènior A|M": "SAM", "Sènior B|M": "SBM",
  "Infantil|F": "IF", "Mini|F": "MF", "Cadet|F": "CF", "Cadet B|F": "CBF",
  "Júnior A|F": "JAF", "Júnior B|F": "JBF", "Sènior A|F": "SAF"
};

function doGet() {
  return respostaJson({ ok: true, service: "calendar-manual-notify" });
}

function doPost(e) {
  try {
    var request = JSON.parse(((e && e.postData && e.postData.contents) || "{}"));
    if (request.action !== "manualCalendarEdit") {
      throw new Error("Acció no permesa.");
    }
    var user = validarUsuariFirebase(request.idToken);
    if (!usuariAutoritzat(user.email)) {
      throw new Error("Aquest usuari no té permís per enviar avisos de calendari.");
    }
    var game = request.game || {};
    if (!game.team || !game.sex || !game.date || !game.time || !game.rival) {
      throw new Error("Falten dades del partit.");
    }
    var changes = Array.isArray(request.changes) ? request.changes.filter(function(change) {
      return change && change.label && String(change.from || "") !== String(change.to || "");
    }) : [];
    if (!changes.length) return respostaJson({ ok: true, skipped: true, reason: "without_changes" });

    var teamLabel = String(game.team) + " " + String(game.sex);
    var change = { type: "changed", game: game, fields: changes };
    var subject = "Canvi de calendari · " + teamLabel;
    var coachEmail = correuPrimerEntrenador(game);
    var coordinationEmail = correuCoordinacioGeneral();
    var destinatari = coachEmail || coordinationEmail;
    if (!destinatari) throw new Error("No hi ha correu de primer entrenador/a ni de Coordinació general configurat.");
    var mailOptions = {
      htmlBody: calendarChangeEmailHtml(teamLabel, [change]),
      name: "CB Sant Josep Badalona",
      from: "dtecnic@cbsantjosep.cat"
    };
    if (coachEmail && coordinationEmail && coachEmail.toLowerCase() !== coordinationEmail.toLowerCase()) {
      mailOptions.cc = coordinationEmail;
    }
    GmailApp.sendEmail(destinatari, subject, construirTextCanvisCalendar(teamLabel, [change]), mailOptions);

    // L'avís intern no pot dependre de Calendar: si la sincronització falla,
    // Coordinació igualment ha de conèixer el canvi i poder actuar.
    var googleSync;
    try {
      googleSync = sincronitzarPartitGoogleCalendar(game, changes);
    } catch (syncError) {
      Logger.log("No s'ha pogut sincronitzar el canvi manual amb Google Calendar: " + syncError);
      googleSync = { ok: false, error: String(syncError) };
    }
    var tableRestrictions;
    try {
      tableRestrictions = verificarRestriccionsTaulesDespresCanviManual(game, changes);
    } catch (restrictionError) {
      Logger.log("No s'han pogut verificar les restriccions de taules després del canvi manual: " + restrictionError);
      tableRestrictions = { checked: false, error: String(restrictionError) };
    }
    return respostaJson({ ok: true, sentTo: destinatari, cc: mailOptions.cc || "", googleSync: googleSync, tableRestrictions: tableRestrictions });
  } catch (error) {
    Logger.log("Error enviant l'avís manual de calendari: " + error);
    return respostaJson({ ok: false, error: String(error) });
  }
}

// Executa aquesta funció una vegada des de l'editor d'Apps Script per
// autoritzar GmailApp i UrlFetchApp. No envia cap correu.
function autoritzarAvisosCanvisManualsCalendar() {
  var aliases = GmailApp.getAliases();
  var response = UrlFetchApp.fetch(FIREBASE_DB_URL + "/.json", { headers: firebaseHeaders(), muteHttpExceptions: true });
  return { ok: true, aliases: aliases, firebaseStatus: response.getResponseCode() };
}

// Comprovació sense enviar correus. Retorna 200 quan les propietats del
// compte de servei permeten llegir el calendari i les seves edicions.
function comprovarAccesFirebaseRecordatoris() {
  var calendar = llegirFirebase(CALENDAR_FIREBASE_PATH) || {};
  var edits = llegirFirebase(GAME_EDITS_FIREBASE_PATH) || {};
  return {
    ok: true,
    weeks: (calendar.weeks || []).length,
    edits: Object.keys(edits).length
  };
}

// Recordatori automàtic de la data límit per demanar canvis de partit.
// Per activar-lo després de desplegar aquesta versió de l'Apps Script, executa
// una vegada `installChangeNeeded15DayReminder()` des de l'editor.
// El trigger de cada divendres a les 8 h revisa els partits marcats amb
// `changeNeeded` i envia a dtecnic@cbsantjosep.cat els que es juguen entre
// 15 i 21 dies vista. Així tots reben avís amb almenys 15 dies de marge.
function installChangeNeeded15DayReminder() {
  var handler = "avisarCanvisPartit15DiesAbans";
  ScriptApp.getProjectTriggers().forEach(function(trigger) {
    if (trigger.getHandlerFunction() === handler) ScriptApp.deleteTrigger(trigger);
  });
  ScriptApp.newTrigger(handler).timeBased().onWeekDay(ScriptApp.WeekDay.FRIDAY).atHour(8).create();
  return { ok: true, handler: handler };
}

function avisarCanvisPartit15DiesAbans() {
  var firstDate = isoMadridAfegintDies(15);
  var lastDate = isoMadridAfegintDies(21);
  var games = partitsAmbEdicionsCanvi();
  var due = games.filter(function(game) {
    var date = String((game && game.date) || "");
    return game && game.changeNeeded === true && date >= firstDate && date <= lastDate;
  });
  if (!due.length) return { ok: true, sent: false, firstDate: firstDate, lastDate: lastDate, games: 0 };

  var store = PropertiesService.getScriptProperties();
  var unsent = due.filter(function(game) {
    return store.getProperty(clauRecordatoriCanvi(game, firstDate)) !== "sent";
  });
  if (!unsent.length) return { ok: true, sent: false, duplicate: true, firstDate: firstDate, lastDate: lastDate, games: due.length };

  var recipient = "dtecnic@cbsantjosep.cat";
  var teamLabel = "partits amb canvi pendent";
  var changes = recordatorisComACanvis(unsent);
  var subject = "Recordatori de calendari · canvi de partit a 15 dies";
  GmailApp.sendEmail(recipient, subject, construirTextCanvisCalendar(teamLabel, changes), {
    htmlBody: calendarChangeEmailHtml(teamLabel, changes),
    name: "CB Sant Josep Badalona",
    from: "dtecnic@cbsantjosep.cat"
  });
  unsent.forEach(function(game) {
    store.setProperty(clauRecordatoriCanvi(game, firstDate), "sent");
  });
  return { ok: true, sent: true, firstDate: firstDate, lastDate: lastDate, games: unsent.length, recipient: recipient };
}

// Prova manual segura: envia un correu identificat com a prova, sense tocar
// l'estat dels recordatoris reals. Executa-la des de l'editor d'Apps Script.
function sendTestChangeNeeded15DayReminder() {
  var games = partitsAmbEdicionsCanvi().filter(function(game) {
    return game && game.changeNeeded === true;
  });
  if (!games.length) return { ok: true, test: true, sent: false, reason: "without_change_needed_games" };
  var recipient = "dtecnic@cbsantjosep.cat";
  var teamLabel = "partits amb canvi pendent";
  var changes = recordatorisComACanvis(games);
  GmailApp.sendEmail(recipient, "[PROVA] Canvi de calendari · partits amb canvi pendent", construirTextCanvisCalendar(teamLabel, changes), {
    htmlBody: calendarChangeEmailHtml(teamLabel, changes),
    name: "CB Sant Josep Badalona",
    from: "dtecnic@cbsantjosep.cat"
  });
  return { ok: true, test: true, recipient: recipient, games: games.length };
}

function partitsAmbEdicionsCanvi() {
  var calendar = llegirFirebase(CALENDAR_FIREBASE_PATH) || {};
  var edits = llegirFirebase(GAME_EDITS_FIREBASE_PATH) || {};
  var games = (calendar.weeks || []).reduce(function(all, week) {
    return all.concat((week && week.games) || []);
  }, []);
  return games.map(function(game) {
    var key = clauEdicioPartit(game);
    var edit = edits[key] || {};
    return Object.assign({}, game, edit);
  });
}

function clauEdicioPartit(game) {
  return [game.date, game.time, game.team, game.sex, game.rival].join("|").replace(/[.#$\[\]\/]/g, "_");
}

function isoMadridAfegintDies(days) {
  var now = new Date();
  var local = Utilities.formatDate(now, "Europe/Madrid", "yyyy-MM-dd").split("-").map(Number);
  var date = new Date(local[0], local[1] - 1, local[2]);
  date.setDate(date.getDate() + Number(days || 0));
  return Utilities.formatDate(date, "Europe/Madrid", "yyyy-MM-dd");
}

function clauRecordatoriCanvi(game, targetDate) {
  return "changeNeeded15d:" + targetDate + ":" + clauEdicioPartit(game);
}

function etiquetaPartitRecordatori(game) {
  var team = String(game.team || "") + " " + String(game.sex || "");
  var matchup = game.home ? team + " vs " + game.rival : game.rival + " vs " + team;
  return matchup + " · " + formatCalendarEmailDate(game.date) + " · " + (game.time || "sense hora") + (game.loc ? " · " + game.loc : "");
}

function recordatorisComACanvis(games) {
  return games.map(function(game) {
    return {
      type: "changed",
      game: game,
      fields: [{ label: "Termini Federació", from: "pendent", to: "tramitar avui (falten 15 dies)" }]
    };
  });
}

function textRecordatoriCanvi15Dies(games) {
  return [
    "Avís de termini de Federació.",
    "",
    "Avui falten 15 dies per als partits següents, marcats com a ‘Cal un canvi de partit’:",
    ""
  ].concat(games.map(function(game) { return "- " + etiquetaPartitRecordatori(game); })).concat([
    "",
    "Cal tramitar avui, si escau, la petició de canvi dins del termini de la Federació.",
    "",
    "Calendaris de Partits: https://sam-1959.github.io/santpep26-27/partits.html"
  ]).join("\n");
}

function htmlRecordatoriCanvi15Dies(games) {
  var rows = games.map(function(game) {
    return '<tr><td style="padding:11px;border-bottom:1px solid #e5e5e5;font-weight:700;color:#4B1D6D;">' + escapeAlertHtml(game.home ? (game.team + " " + game.sex + " vs " + game.rival) : (game.rival + " vs " + game.team + " " + game.sex)) + '</td><td style="padding:11px;border-bottom:1px solid #e5e5e5;">' + escapeAlertHtml(formatCalendarEmailDate(game.date) + " · " + (game.time || "sense hora") + (game.loc ? " · " + game.loc : "")) + '</td></tr>';
  }).join("");
  return '<div style="font-family:Helvetica,Arial,sans-serif;color:#333;max-width:680px;margin:0 auto;border:1px solid #E5E5E5;border-radius:8px;overflow:hidden;"><div style="background:#4B1D6D;padding:24px;text-align:center;border-bottom:4px solid #FFC72C;"><h1 style="color:#FFC72C;margin:0;font-size:22px;text-transform:uppercase;">CB Sant Josep Badalona</h1><p style="color:#fff;margin:5px 0 0;font-size:13px;opacity:.9;">Avís de calendari</p></div><div style="padding:24px;background:#fff;"><h2 style="color:#4B1D6D;margin:0 0 10px;font-size:18px;">Termini de canvi de partit</h2><p style="margin:0 0 16px;line-height:1.45;">Avui falten <strong>15 dies</strong> per als partits següents. Si cal modificar-los, la petició s&#39;ha de tramitar dins del termini de la Federació.</p><table style="border-collapse:collapse;width:100%;"><thead><tr style="background:#F9F6FC;"><th style="padding:9px 11px;text-align:left;color:#4B1D6D;">Partit</th><th style="padding:9px 11px;text-align:left;color:#4B1D6D;">Data i lloc</th></tr></thead><tbody>' + rows + '</tbody></table><div style="text-align:center;margin:24px 0 4px;"><a href="https://sam-1959.github.io/santpep26-27/partits.html" target="_blank" style="background:#4B1D6D;color:#FFC72C;padding:11px 20px;text-decoration:none;font-weight:bold;border-radius:5px;display:inline-block;">Obrir Calendaris de Partits</a></div></div><div style="background:#F4F4F4;padding:14px;text-align:center;border-top:1px solid #EEEEEE;font-size:12px;color:#666;">CB Sant Josep Badalona · Notificació automàtica</div></div>';
}

// Requereix habilitar el servei avançat "Google Calendar API" al projecte
// d'Apps Script. Cerca l'esdeveniment per iCalUID i en manté la durada.
function sincronitzarPartitGoogleCalendar(game, changes) {
  if (!game.calendarId || !game.icalUid) {
    game = completarIdentificadorsCalendar(game, changes);
  }
  var result = Calendar.Events.list(game.calendarId, { iCalUID: game.icalUid, maxResults: 2 });
  var event = result.items && result.items[0];
  if (!event) throw new Error("No s'ha trobat l'esdeveniment original de Google Calendar.");

  var durationMinutes = 90;
  if (event.start && event.start.dateTime && event.end && event.end.dateTime) {
    var duration = new Date(event.end.dateTime).getTime() - new Date(event.start.dateTime).getTime();
    if (duration > 0) durationMinutes = Math.round(duration / 60000);
  }
  var startDate = new Date(game.date + "T" + game.time + ":00");
  var endDate = new Date(startDate.getTime() + durationMinutes * 60000);
  var teamCode = OWN_TEAM_CODES[String(game.team) + "|" + String(game.sex)];
  if (!teamCode) throw new Error("No s'ha identificat el codi de l'equip.");
  var markers = String(event.summary || "").match(/[🏀🤝🍼]/g);
  var summary = (game.home ? teamCode + " Vs " + game.rival : game.rival + " Vs " + teamCode) +
    (markers && markers.length ? " " + markers.join("") : "");
  var patch = {
    summary: summary,
    location: game.loc || "",
    start: { dateTime: formatCalendarDateTime(startDate), timeZone: "Europe/Madrid" },
    end: { dateTime: formatCalendarDateTime(endDate), timeZone: "Europe/Madrid" }
  };
  Calendar.Events.patch(patch, game.calendarId, event.id);
  return { ok: true, calendarId: game.calendarId, eventId: event.id };
}

// La pàgina conserva una còpia local del calendari per si Firebase no està
// disponible. Aquesta còpia antiga no sempre inclou calendarId ni iCalUid.
// Abans de desistir, recuperem aquests identificadors del partit original
// importat, tenint en compte els valors previs que acompanyen el canvi manual.
function completarIdentificadorsCalendar(game, changes) {
  var original = taulaPartitAnterior(game, changes || []);
  var games = taulaTotsElsPartits(llegirFirebase(CALENDAR_FIREBASE_PATH) || { weeks: [] });
  var targetId = taulaIdPartit(original);
  var matches = games.filter(function(candidate) {
    return taulaIdPartit(candidate) === targetId && candidate.calendarId && candidate.icalUid;
  });
  // Si aquest partit ja tenia una edició manual anterior, la data, l'hora o
  // el pavelló del formulari ja no coincideixen amb la importació original.
  // Equip, sexe, rival, condició de local i amistós continuen identificant-lo
  // de manera segura sempre que només n'hi hagi un a la temporada.
  if (matches.length !== 1) {
    var sourceKey = taulaClauPartit(original);
    matches = games.filter(function(candidate) {
      return taulaClauPartit(candidate) === sourceKey && candidate.calendarId && candidate.icalUid;
    });
  }
  if (matches.length !== 1) {
    throw new Error("No s'ha pogut identificar de manera segura el partit original a Google Calendar.");
  }
  return Object.assign({}, game, {
    calendarId: matches[0].calendarId,
    icalUid: matches[0].icalUid
  });
}

function formatCalendarDateTime(date) {
  return Utilities.formatDate(date, "Europe/Madrid", "yyyy-MM-dd'T'HH:mm:ss");
}

// Auditoria de només lectura: compara data i hora entre Calendaris de partits
// (amb els canvis manuals aplicats) i els dos Google Calendars del club.
// No envia correus ni modifica Firebase ni Google Calendar.
function comprovarCoherenciaCalendarisGoogle() {
  var audited = calendariAmbCanvisManualsPerAuditoria();
  var eventsByCalendar = {};
  var calendarIds = [
    "e6e366d49523bee10af33b961767a8c3228b60cb30066e3fdc04704077f65a9f@group.calendar.google.com",
    "6vssihbaio24d4s1220h8km6v8@group.calendar.google.com"
  ];
  calendarIds.forEach(function(calendarId) {
    eventsByCalendar[calendarId] = esdevenimentsGooglePerIcalUid(calendarId);
  });

  var result = { checked:0, matches:0, missing:[], mismatches:[], skipped:[], unresolvedManualChanges:audited.unresolved };
  taulaTotsElsPartits(audited.data).forEach(function(game) {
    if (!game.calendarId || !game.icalUid) {
      result.skipped.push(descripcioPartitAuditoria(game, "sense identificador de Google Calendar"));
      return;
    }
    result.checked++;
    var event = eventsByCalendar[game.calendarId] && eventsByCalendar[game.calendarId][game.icalUid];
    if (!event) {
      result.missing.push(descripcioPartitAuditoria(game, "no trobat a Google Calendar"));
      return;
    }
    var actual = dataHoraEsdevenimentGoogle(event);
    if (actual.date !== game.date || actual.time !== game.time) {
      result.mismatches.push({
        team: taulaEtiquetaEquip(game), rival: game.rival || "rival pendent", calendarId: game.calendarId,
        expected: game.date + " " + game.time, actual: actual.date + " " + actual.time, summary: event.summary || ""
      });
      return;
    }
    result.matches++;
  });
  Logger.log("Auditoria Calendar: " + result.checked + " revisats, " + result.matches + " correctes, " + result.missing.length + " absents, " + result.mismatches.length + " inconsistències.");
  result.mismatches.forEach(function(item) {
    Logger.log("INCONSISTÈNCIA · " + item.team + " vs " + item.rival + " · web: " + item.expected + " · Google: " + item.actual);
  });
  result.missing.forEach(function(item) {
    Logger.log("ABSENT A GOOGLE · " + item.team + " vs " + item.rival + " · web: " + item.expected);
  });
  return result;
}

function calendariAmbCanvisManualsPerAuditoria() {
  var data = JSON.parse(JSON.stringify(llegirFirebase(CALENDAR_FIREBASE_PATH) || { weeks:[] }));
  var changes = Object.keys(data.manualChanges || {}).map(function(key) { return data.manualChanges[key]; }).filter(Boolean)
    .sort(function(a, b) { return String(a.importedAt || "").localeCompare(String(b.importedAt || "")); });
  var unresolved = [];
  changes.forEach(function(change) {
    if (!change || change.type !== "changed" || !change.manual || !change.game) return;
    try {
      aplicarCanviManualAlCalendari(data, change.game, change.fields || []);
    } catch (error) {
      unresolved.push({ game:change.game, error:String(error) });
    }
  });
  return { data:data, unresolved:unresolved };
}

function esdevenimentsGooglePerIcalUid(calendarId) {
  var byUid = {};
  var pageToken = "";
  do {
    var options = {
      timeMin: "2026-08-01T00:00:00+02:00",
      timeMax: "2027-08-01T00:00:00+02:00",
      singleEvents: true,
      maxResults: 2500
    };
    if (pageToken) options.pageToken = pageToken;
    var page = Calendar.Events.list(calendarId, options);
    (page.items || []).forEach(function(event) {
      if (event.iCalUID) byUid[event.iCalUID] = event;
    });
    pageToken = page.nextPageToken || "";
  } while (pageToken);
  return byUid;
}

function dataHoraEsdevenimentGoogle(event) {
  var start = event && event.start || {};
  if (start.dateTime) {
    var date = new Date(start.dateTime);
    return { date:Utilities.formatDate(date, "Europe/Madrid", "yyyy-MM-dd"), time:Utilities.formatDate(date, "Europe/Madrid", "HH:mm") };
  }
  return { date:start.date || "", time:"" };
}

function descripcioPartitAuditoria(game, reason) {
  return { team:taulaEtiquetaEquip(game), rival:game.rival || "rival pendent", expected:(game.date || "") + " " + (game.time || ""), reason:reason };
}

// Executa-la una sola vegada per moure al final les icones de tots els
// partits de la temporada als dos calendaris del club. No toca cap altra dada.
function normalitzarIconesTitolsCalendaris() {
  var calendars = [
    "e6e366d49523bee10af33b961767a8c3228b60cb30066e3fdc04704077f65a9f@group.calendar.google.com",
    "6vssihbaio24d4s1220h8km6v8@group.calendar.google.com"
  ];
  var result = { scanned:0, changed:0, unchanged:0, calendars:{} };
  calendars.forEach(function(calendarId) {
    var pageToken = "";
    var calendarResult = { scanned:0, changed:0, unchanged:0 };
    do {
      var options = {
        timeMin: "2026-08-01T00:00:00+02:00",
        timeMax: "2027-08-01T00:00:00+02:00",
        singleEvents: true,
        maxResults: 2500
      };
      if (pageToken) options.pageToken = pageToken;
      var page = Calendar.Events.list(calendarId, options);
      (page.items || []).forEach(function(event) {
        calendarResult.scanned++;
        var summary = String(event.summary || "");
        var normalized = titolCalendarAmbIconesAlFinal(summary);
        if (normalized === summary) {
          calendarResult.unchanged++;
          return;
        }
        Calendar.Events.patch({ summary: normalized }, calendarId, event.id);
        calendarResult.changed++;
      });
      pageToken = page.nextPageToken || "";
    } while (pageToken);
    result.calendars[calendarId] = calendarResult;
    result.scanned += calendarResult.scanned;
    result.changed += calendarResult.changed;
    result.unchanged += calendarResult.unchanged;
  });
  Logger.log("Títols revisats: " + result.scanned + "; actualitzats: " + result.changed + ".");
  return result;
}

function titolCalendarAmbIconesAlFinal(summary) {
  var markers = String(summary || "").match(/[🏀🤝🍼]/g);
  if (!markers || !markers.length) return String(summary || "");
  var text = String(summary || "").replace(/[🏀🤝🍼]/g, "").replace(/\s+/g, " ").trim();
  return text + " " + markers.join("");
}

// Executa aquesta funció per autoritzar i comprovar l'accés als dos calendaris.
function comprovarPermisosCalendarisGoogle() {
  var calendars = [
    "e6e366d49523bee10af33b961767a8c3228b60cb30066e3fdc04704077f65a9f@group.calendar.google.com",
    "6vssihbaio24d4s1220h8km6v8@group.calendar.google.com"
  ];
  return calendars.map(function(calendarId) {
    var calendar = Calendar.Calendars.get(calendarId);
    return { id: calendar.id, summary: calendar.summary, accessRole: calendar.accessRole };
  });
}

function validarUsuariFirebase(idToken) {
  if (!idToken) throw new Error("Falta l'autenticació de l'usuari.");
  var response = UrlFetchApp.fetch(
    "https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + encodeURIComponent(FIREBASE_API_KEY),
    { method: "post", contentType: "application/json", payload: JSON.stringify({ idToken: idToken }), muteHttpExceptions: true }
  );
  if (response.getResponseCode() !== 200) throw new Error("No s'ha pogut validar l'usuari.");
  var data = JSON.parse(response.getContentText() || "{}");
  var user = data.users && data.users[0];
  if (!user || !user.email) throw new Error("No s'ha identificat cap correu d'usuari.");
  return { email: String(user.email).trim().toLowerCase() };
}

function llegirContactes() {
  var url = FIREBASE_DB_URL + "/" + SEASON_CONTACTS_PATH.split("/").map(encodeURIComponent).join("/") + ".json";
  var response = UrlFetchApp.fetch(url, { headers: firebaseHeaders(), muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) throw new Error("No s'han pogut llegir els contactes.");
  return JSON.parse(response.getContentText() || "{}") || {};
}

function firebaseUrl(pathName) {
  return FIREBASE_DB_URL + "/" + pathName.split("/").map(encodeURIComponent).join("/") + ".json";
}

function firebaseHeaders() {
  return { Authorization: "Bearer " + firebaseAccessToken() };
}

function firebaseAccessToken() {
  if (FIREBASE_ACCESS_TOKEN) return FIREBASE_ACCESS_TOKEN;
  var properties = PropertiesService.getScriptProperties();
  var email = properties.getProperty("FIREBASE_SERVICE_ACCOUNT_EMAIL");
  var privateKey = properties.getProperty("FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY");
  if (!email || !privateKey) {
    throw new Error("Falten FIREBASE_SERVICE_ACCOUNT_EMAIL o FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY a les propietats de l'script.");
  }
  var now = Math.floor(Date.now() / 1000);
  var header = base64Url({ alg: "RS256", typ: "JWT" });
  var claim = base64Url({ iss: email, scope: FIREBASE_SCOPE, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 });
  var unsignedJwt = header + "." + claim;
  var signature = Utilities.computeRsaSha256Signature(unsignedJwt, privateKey.replace(/\\n/g, "\n"));
  var assertion = unsignedJwt + "." + Utilities.base64EncodeWebSafe(signature).replace(/=+$/, "");
  var response = UrlFetchApp.fetch("https://oauth2.googleapis.com/token", {
    method: "post",
    contentType: "application/x-www-form-urlencoded",
    payload: { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: assertion },
    muteHttpExceptions: true
  });
  if (response.getResponseCode() !== 200) {
    throw new Error("No s'ha pogut autenticar el compte de servei: " + response.getContentText());
  }
  FIREBASE_ACCESS_TOKEN = JSON.parse(response.getContentText()).access_token;
  return FIREBASE_ACCESS_TOKEN;
}

function base64Url(value) {
  return Utilities.base64EncodeWebSafe(JSON.stringify(value)).replace(/=+$/, "");
}

function llegirFirebase(pathName) {
  var response = UrlFetchApp.fetch(firebaseUrl(pathName), { headers: firebaseHeaders(), muteHttpExceptions: true });
  if (response.getResponseCode() === 404) return null;
  if (response.getResponseCode() < 200 || response.getResponseCode() >= 300) {
    throw new Error("Firebase GET " + response.getResponseCode() + ": " + response.getContentText());
  }
  var text = response.getContentText();
  return text && text !== "null" ? JSON.parse(text) : null;
}

function escriureFirebase(pathName, value) {
  var response = UrlFetchApp.fetch(firebaseUrl(pathName), {
    method: "put", contentType: "application/json; charset=utf-8", payload: JSON.stringify(value), headers: firebaseHeaders(), muteHttpExceptions: true
  });
  if (response.getResponseCode() < 200 || response.getResponseCode() >= 300) {
    throw new Error("Firebase PUT " + response.getResponseCode() + ": " + response.getContentText());
  }
}

function taulaNormalitza(value) {
  return String(value || "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function taulaEquipCanonical(value) {
  return taulaNormalitza(value) === "cadet-b-f" ? "Cadet F" : String(value || "").trim();
}

function taulaEtiquetaEquip(game) {
  return taulaEquipCanonical([game.team || "", game.sex || ""].join(" ").trim());
}

function taulaIdPartit(game) {
  return [game.date, game.time, game.team, game.sex, game.rival, game.loc || "", game.home ? "home" : "away", game.friendly ? "friendly" : "official"]
    .map(taulaNormalitza).join("_");
}

function taulaClauPartit(game) {
  return [game.team, game.sex || "", game.rival || "", game.home ? "home" : "away", game.friendly ? "friendly" : "official"]
    .map(taulaNormalitza).join("_");
}

function taulaDilluns(dateValue) {
  var date = new Date(String(dateValue) + "T12:00:00");
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return Utilities.formatDate(date, "Europe/Madrid", "yyyy-MM-dd");
}

function taulaFranja(game) {
  var match = String(game.time || "").match(/(\d{1,2})/);
  return match ? (Number(match[1]) < 14 ? "morning" : "afternoon") : "";
}

function taulaEsPistaClub(game) {
  var loc = taulaNormalitza(game.loc || "");
  return !!game.home || loc.indexOf("la-colina") !== -1 || loc.indexOf("montigala") !== -1 || loc.indexOf("bufala") !== -1 || loc.indexOf("pomar") !== -1;
}

function taulaNecessitaExperiencia(game) {
  return ["mini-a-m", "mini-b-m", "mini-f"].indexOf(taulaNormalitza(taulaEtiquetaEquip(game))) !== -1;
}

function taulaLlistaEquips(value) {
  return Array.isArray(value) ? value.filter(Boolean) : String(value || "").split(",").map(function(item) { return item.trim(); }).filter(Boolean);
}

function taulaTotsElsPartits(calendarData) {
  return (calendarData.weeks || []).reduce(function(all, week) { return all.concat(week.games || []); }, []);
}

function taulaPartitAnterior(game, changes) {
  var previous = {
    date: game.date, time: game.time, rival: game.rival, loc: game.loc || "", home: !!game.home, friendly: !!game.friendly,
    team: game.team, sex: game.sex, calendarId: game.calendarId || "", icalUid: game.icalUid || ""
  };
  (changes || []).forEach(function(change) {
    if (!change) return;
    if (change.label === "Data") previous.date = change.from;
    if (change.label === "Hora") previous.time = change.from;
    if (change.label === "Rival") previous.rival = change.from;
    if (change.label === "Lloc") previous.loc = change.from;
    if (change.label === "Casa/fora") previous.home = change.from === "casa";
    if (change.label === "Amistós") previous.friendly = change.from === "sí";
  });
  return previous;
}

function aplicarCanviManualAlCalendari(calendarData, game, changes) {
  var previous = taulaPartitAnterior(game, changes);
  var targetKey = taulaIdPartit(previous);
  var matched = false;
  var fallback = [];
  (calendarData.weeks || []).forEach(function(week) {
    (week.games || []).forEach(function(existing) {
      if (taulaClauPartit(existing) === taulaClauPartit(previous)) fallback.push(existing);
      var sameSourceEvent = previous.icalUid && existing.icalUid === previous.icalUid && (!previous.calendarId || existing.calendarId === previous.calendarId);
      if (!sameSourceEvent && taulaIdPartit(existing) !== targetKey) return;
      ["date", "time", "rival", "loc", "home", "friendly"].forEach(function(field) { existing[field] = game[field]; });
      matched = true;
    });
  });
  // Les edicions manuals viuen en un node separat del calendari importat.
  // Si aquest partit ja s'havia editat abans o canvia el text del pavelló,
  // la clau exacta pot no coincidir. Equip, sexe, rival i casa/fora identifiquen
  // l'enfrontament sense confondre una possible tornada contra el mateix rival.
  if (!matched && fallback.length === 1) {
    ["date", "time", "rival", "loc", "home", "friendly"].forEach(function(field) { fallback[0][field] = game[field]; });
    matched = true;
  }
  if (!matched) throw new Error("No s'ha trobat el partit original per verificar les taules.");
  return calendarData;
}

function aplicarEdicionsManualsDesades(calendarData) {
  var edits = Object.keys(calendarData.manualChanges || {}).map(function(key) { return calendarData.manualChanges[key]; })
    .filter(function(edit) { return edit && edit.manual && edit.type === "changed" && edit.game; })
    .sort(function(a, b) { return String(a.importedAt || "").localeCompare(String(b.importedAt || "")); });
  edits.forEach(function(edit) {
    try {
      aplicarCanviManualAlCalendari(calendarData, edit.game, edit.fields || []);
    } catch (error) {
      Logger.log("No s'ha pogut aplicar una edició manual prèvia per verificar les taules: " + error);
    }
  });
  return calendarData;
}

function aliasesAssignacionsTaulesPerCanvisManuals(calendarData, extraEdit) {
  var edits = Object.keys(calendarData.manualChanges || {}).map(function(key) { return calendarData.manualChanges[key]; })
    .filter(function(edit) { return edit && edit.manual && edit.type === "changed" && edit.game; });
  if (extraEdit && extraEdit.game) edits.push(extraEdit);
  edits.sort(function(a, b) { return String(a.importedAt || "").localeCompare(String(b.importedAt || "")); });
  var aliases = {};
  edits.forEach(function(edit) {
    var previous = taulaPartitAnterior(edit.game, edit.fields || []);
    var previousId = taulaIdPartit(previous);
    var targetId = taulaIdPartit(edit.game);
    Object.keys(aliases).forEach(function(assignmentId) {
      if (taulaIdPartit(aliases[assignmentId]) === previousId) aliases[assignmentId] = edit.game;
    });
    aliases[previousId] = edit.game;
    aliases[targetId] = edit.game;
  });
  return aliases;
}

function incidenciesRestriccionsTaules(calendarData, assignments, rawProfiles, extraEdit) {
  var all = taulaTotsElsPartits(calendarData);
  var tableGames = all.filter(function(game) { return taulaEsPistaClub(game) && (game.fam === "MINI" || game.fam === "PREMINI" || game.friendly); });
  var gamesById = {};
  tableGames.forEach(function(game) { gamesById[taulaIdPartit(game)] = game; });
  var aliases = aliasesAssignacionsTaulesPerCanvisManuals(calendarData, extraEdit);
  var profiles = {};
  Object.keys(rawProfiles || {}).forEach(function(key) {
    var profile = rawProfiles[key];
    if (profile && profile.name) profiles[taulaNormalitza(profile.name)] = profile;
  });
  var issues = [];
  Object.keys(assignments || {}).forEach(function(assignmentId) {
    var assignment = assignments[assignmentId] || {};
    if (!assignment.table1 && !assignment.table2) return;
    var game = gamesById[assignmentId];
    if (!game && assignment.game) {
      var candidates = tableGames.filter(function(candidate) {
        return taulaClauPartit(candidate) === taulaClauPartit(assignment.game);
      });
      game = candidates.length === 1 ? candidates[0] : null;
    }
    if (!game && aliases[assignmentId]) {
      game = gamesById[taulaIdPartit(aliases[assignmentId])] || null;
    }
    if (!game) {
      if (assignment.restrictionsAcceptedAt || taulaDataPassada(assignment.game && assignment.game.date)) return;
      issues.push({ fingerprint:"assignment-not-mapped|" + assignmentId, text:"Assignació sense partit mini coincident al calendari actual: " + assignmentId + "." });
      return;
    }
    if (assignment.restrictionsAcceptedAt || taulaDataPassada(game.date)) return;
    var people = [assignment.table1 || "", assignment.table2 || ""].filter(Boolean);
    var gameText = game.date + " " + (game.time || "hora pendent") + " · " + taulaEtiquetaEquip(game) + " vs " + (game.rival || "rival pendent");
    if (assignment.table1 && assignment.table2 && assignment.table1 === assignment.table2) {
      issues.push({ fingerprint:"duplicate|" + taulaIdPartit(game) + "|" + taulaNormalitza(assignment.table1), text:gameText + ": " + assignment.table1 + " està assignada dues vegades." });
    }
    people.forEach(function(person) {
      var profile = profiles[taulaNormalitza(person)] || { active:true, experienced:false, playerTeams:[], assistantTeams:[] };
      var blockedTeams = taulaLlistaEquips(profile.playerTeams).concat(taulaLlistaEquips(profile.assistantTeams)).map(taulaEquipCanonical).map(taulaNormalitza);
      if (profile.active === false) issues.push({ fingerprint:"inactive|" + taulaIdPartit(game) + "|" + taulaNormalitza(person), text:gameText + ": " + person + " no està activa." });
      if (blockedTeams.indexOf(taulaNormalitza(taulaEtiquetaEquip(game))) !== -1) issues.push({ fingerprint:"own-team|" + taulaIdPartit(game) + "|" + taulaNormalitza(person), text:gameText + ": " + person + " juga o ajuda en aquest equip." });
      var part = taulaFranja(game);
      if (part) all.some(function(otherGame) {
        if (otherGame.date !== game.date || taulaFranja(otherGame) !== part || blockedTeams.indexOf(taulaNormalitza(taulaEtiquetaEquip(otherGame))) === -1) return false;
        issues.push({ fingerprint:"same-day|" + taulaIdPartit(game) + "|" + taulaNormalitza(person) + "|" + taulaIdPartit(otherGame), text:gameText + ": " + person + " té partit amb " + taulaEtiquetaEquip(otherGame) + " el mateix dia i franja de " + (part === "morning" ? "matí" : "tarda") + "." });
        return true;
      });
    });
    if (taulaNecessitaExperiencia(game) && !people.some(function(person) { return profiles[taulaNormalitza(person)] && profiles[taulaNormalitza(person)].experienced === true; })) {
      issues.push({ fingerprint:"experience|" + taulaIdPartit(game), text:gameText + ": aquest partit mini necessita almenys una persona amb experiència a la taula." });
    }
  });
  return issues;
}

function taulaDataPassada(dateValue) {
  if (!dateValue) return false;
  return String(dateValue) < Utilities.formatDate(new Date(), "Europe/Madrid", "yyyy-MM-dd");
}

function htmlRestriccionsTaules(issues) {
  var rows = issues.map(function(issue, index) {
    return '<tr><td style="padding:10px;border-bottom:1px solid #E5E5E5;color:#4B1D6D;font-weight:bold;vertical-align:top;">' + (index + 1) + '</td><td style="padding:10px;border-bottom:1px solid #E5E5E5;line-height:1.45;">' + escapeAlertHtml(issue.text) + '</td></tr>';
  }).join("");
  return '<div style="font-family:Helvetica,Arial,sans-serif;color:#333;max-width:620px;margin:0 auto;border:1px solid #E5E5E5;border-radius:8px;overflow:hidden;"><div style="background:#4B1D6D;padding:24px;text-align:center;border-bottom:4px solid #FFC72C;"><h1 style="color:#FFC72C;margin:0;font-size:22px;">CB SANT JOSEP BADALONA</h1><p style="color:#fff;margin:5px 0 0;font-size:13px;">Alerta de planificació de taules</p></div><div style="padding:24px;"><h2 style="color:#4B1D6D;margin:0 0 10px;font-size:18px;">Restriccions detectades</h2><p style="line-height:1.45;">S’ha verificat la planificació de taules després d’un canvi manual de calendari.</p><table style="width:100%;border-collapse:collapse;"><thead><tr style="background:#4B1D6D;color:#FFC72C;"><th style="padding:9px;text-align:left;">#</th><th style="padding:9px;text-align:left;">Incidència</th></tr></thead><tbody>' + rows + '</tbody></table><p style="text-align:center;margin:24px 0 0;"><a href="https://sam-1959.github.io/santpep26-27/taules-planificacio.html" style="background:#4B1D6D;color:#FFC72C;padding:11px 18px;text-decoration:none;font-weight:bold;border-radius:5px;">Revisar les restriccions</a></p></div></div>';
}

// Inclou les importacions publicades que encara no han arribat a Firebase.
// Només modifica la còpia en memòria usada per comprovar les restriccions.
function completarCalendariPerRestriccions(calendarData) {
  calendarData = calendarData || { weeks: [] };
  var response = UrlFetchApp.fetch("https://sam-1959.github.io/santpep26-27/partits.html?tables=" + Date.now(), {
    muteHttpExceptions: true
  });
  if (response.getResponseCode() !== 200) throw new Error("No s'han pogut carregar els partits importats per verificar les taules.");
  var block = response.getContentText().match(/<script id="partitsData"[^>]*>([\s\S]*?)<\/script>/);
  if (!block) throw new Error("No s'han trobat les dades dels partits importats.");
  var additions = JSON.parse(block[1]).calendarAdditions || [];
  additions.forEach(function(game) {
    var existing = taulaTotsElsPartits(calendarData).filter(function(candidate) {
      var sameUid = game.calendarId && game.icalUid && candidate.calendarId === game.calendarId && candidate.icalUid === game.icalUid;
      return sameUid || (candidate.date === game.date && taulaClauPartit(candidate) === taulaClauPartit(game));
    });
    if (existing.length) return;
    var monday = taulaDilluns(game.date);
    var week = calendarData.weeks.filter(function(item) { return item.monday === monday; })[0];
    if (!week) {
      week = { monday: monday, games: [] };
      calendarData.weeks.push(week);
    }
    week.games.push(Object.assign({}, game));
  });
  calendarData.weeks.sort(function(a, b) { return a.monday.localeCompare(b.monday); });
  return calendarData;
}

function verificarRestriccionsTaulesDespresCanviManual(game, changes) {
  var calendarData = completarCalendariPerRestriccions(llegirFirebase(CALENDAR_FIREBASE_PATH));
  calendarData = aplicarEdicionsManualsDesades(calendarData);
  calendarData = aplicarCanviManualAlCalendari(calendarData, game, changes);
  var issues = incidenciesRestriccionsTaules(
    calendarData,
    llegirFirebase(TABLE_ASSIGNMENTS_FIREBASE_PATH) || {},
    llegirFirebase(TABLE_PEOPLE_FIREBASE_PATH) || {},
    { type:"changed", manual:true, game:game, fields:changes, importedAt:new Date().toISOString() }
  );
  var signature = issues.map(function(issue) { return issue.fingerprint; }).sort().join("\n");
  var previous = llegirFirebase(TABLE_RESTRICTIONS_ALERT_PATH) || {};
  var now = new Date().toISOString();
  var status = { checkedAt:now, changesDetected:1, issueCount:issues.length, lastIssueSignature:issues.length ? signature : "", lastIssues:issues.map(function(issue) { return issue.text; }) };
  if (!issues.length) {
    if (previous.lastIssueSignature) status.resolvedAt = now;
    escriureFirebase(TABLE_RESTRICTIONS_ALERT_PATH, status);
    return { checked:true, issues:0, emailed:false };
  }
  if (previous.lastIssueSignature === signature) {
    status.lastAlertAt = previous.lastAlertAt || "";
    escriureFirebase(TABLE_RESTRICTIONS_ALERT_PATH, status);
    return { checked:true, issues:issues.length, emailed:false, duplicate:true };
  }
  var recipient = correuCoordinacioGeneral();
  if (!recipient) throw new Error("No hi ha correu de Coordinació general configurat per a les restriccions de taules.");
  var body = ["S'han detectat " + issues.length + " incidència(es) de planificació després d'un canvi manual de calendari.", ""].concat(issues.map(function(issue) { return "- " + issue.text; })).join("\n");
  GmailApp.sendEmail(recipient, "Alerta: restriccions de taules després d'un canvi manual", body, { htmlBody:htmlRestriccionsTaules(issues), name:"CB Sant Josep Badalona", from:"dtecnic@cbsantjosep.cat" });
  status.lastAlertAt = now;
  escriureFirebase(TABLE_RESTRICTIONS_ALERT_PATH, status);
  return { checked:true, issues:issues.length, emailed:true };
}

function usuariAutoritzat(email) {
  var contacts = llegirContactes();
  function contactList(group) {
    if (Array.isArray(group)) return group;
    if (group && typeof group === "object") return Object.keys(group).map(function(key) { return group[key]; });
    return [];
  }
  var authorized = []
    .concat(contactList(contacts.coordinators))
    .concat(contactList(contacts.headCoaches))
    .concat(contactList(contacts.physicalTrainers));
  return authorized.some(function(contact) {
    return contact && String(contact.email || "").trim().toLowerCase() === email;
  });
}

function correuCoordinacioGeneral() {
  var contacts = llegirContactes();
  var contact = (contacts.coordinators || []).filter(function(item) {
    return item && item.role === "general" && item.receivesTeamEmails !== false && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(item.email || "").trim());
  })[0];
  return contact ? String(contact.email).trim() : "";
}

function correuPrimerEntrenador(game) {
  var teamCode = OWN_TEAM_CODES[String(game.team || "") + "|" + String(game.sex || "")];
  if (!teamCode) return "";
  var contacts = llegirContactes();
  var contact = contacts.headCoaches && contacts.headCoaches[teamCode];
  var email = contact && String(contact.email || "").trim();
  if (!contact || contact.receivesTeamEmails === false || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "";
  return email;
}

function formatCalendarEmailDate(value) {
  var iso = String(value || "").trim();
  var match = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? match[3] + "/" + match[2] + "/" + match[1] : (iso || "sense data");
}

function calendarChangeDescription(change) {
  var game = change.game || {};
  var matchup = game.home ? game.team + " vs " + game.rival : game.rival + " vs " + game.team;
  var base = formatCalendarEmailDate(game.date) + " " + (game.time || "sense hora") + " · " + matchup;
  var details = (change.fields || []).map(function(field) {
    return field.label + ": " + (field.label === "Data" ? formatCalendarEmailDate(field.from) + " → " + formatCalendarEmailDate(field.to) : field.from + " → " + field.to);
  }).join(" · ");
  return "Partit modificat: " + base + (details ? "\n" + details : "");
}

function construirTextCanvisCalendar(teamLabel, changes) {
  return [
    "S'han detectat " + changes.length + " canvi(s) en el calendari de " + teamLabel + ".",
    ""
  ].concat(changes.map(function(change) { return "- " + calendarChangeDescription(change); })).concat([
    "",
    "Calendari de partits: https://sam-1959.github.io/santpep26-27/partits.html"
  ]).join("\n");
}

function escapeAlertHtml(value) {
  return String(value == null ? "" : value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

function calendarChangeEmailHtml(teamLabel, changes) {
  var rows = changes.map(function(change) {
    var game = change.game || {};
    var matchup = game.home ? game.team + " vs " + game.rival : game.rival + " vs " + game.team;
    var details = (change.fields || []).map(function(field) {
      var from = field.label === "Data" ? formatCalendarEmailDate(field.from) : field.from;
      var to = field.label === "Data" ? formatCalendarEmailDate(field.to) : field.to;
      return '<div style="margin-top:4px;"><strong>' + escapeAlertHtml(field.label) + ':</strong> <span style="color:#777;text-decoration:line-through;">' + escapeAlertHtml(from) + '</span> <span style="color:#4B1D6D;font-weight:700;">→ ' + escapeAlertHtml(to) + '</span></div>';
    }).join("");
    return '<tr><td style="padding:13px 10px;border-bottom:1px solid #E5E5E5;color:#333;line-height:1.45;vertical-align:top;"><div style="font-weight:700;color:#4B1D6D;font-size:15px;">' + escapeAlertHtml(matchup) + '</div><div style="color:#666;font-size:12px;margin-top:3px;">' + escapeAlertHtml(formatCalendarEmailDate(game.date) + " · " + (game.time || "sense hora")) + '</div></td><td style="padding:13px 10px;border-bottom:1px solid #E5E5E5;color:#333;line-height:1.45;vertical-align:top;"><span style="display:inline-block;padding:2px 6px;border-radius:4px;background:#F9F6FC;color:#4B1D6D;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.03em;">Partit modificat</span>' + details + '</td></tr>';
  }).join("");
  return '<div style="font-family:Helvetica,Arial,sans-serif;color:#333;max-width:680px;margin:0 auto;border:1px solid #E5E5E5;border-radius:8px;overflow:hidden;"><div style="background:#4B1D6D;padding:24px;text-align:center;border-bottom:4px solid #FFC72C;"><h1 style="color:#FFC72C;margin:0;font-size:22px;text-transform:uppercase;">CB Sant Josep Badalona</h1><p style="color:#fff;margin:5px 0 0;font-size:13px;opacity:.9;">Actualització de calendari</p></div><div style="padding:24px;background:#fff;"><h2 style="color:#4B1D6D;margin:0 0 10px;font-size:18px;">Canvis per a ' + escapeAlertHtml(teamLabel) + '</h2><p style="margin:0 0 16px;line-height:1.45;">S’han detectat ' + changes.length + ' canvi(s) en el calendari de l’equip.</p><table style="border-collapse:collapse;width:100%;"><thead><tr style="background:#F9F6FC;"><th style="padding:9px 10px;text-align:left;color:#4B1D6D;">Partit</th><th style="padding:9px 10px;text-align:left;color:#4B1D6D;">Canvi</th></tr></thead><tbody>' + rows + '</tbody></table><div style="text-align:center;margin:24px 0 4px;"><a href="https://sam-1959.github.io/santpep26-27/partits.html" target="_blank" style="background:#4B1D6D;color:#FFC72C;padding:11px 20px;text-decoration:none;font-weight:bold;border-radius:5px;display:inline-block;">Calendari de partits</a></div></div><div style="background:#F4F4F4;padding:14px;text-align:center;border-top:1px solid #EEEEEE;font-size:12px;color:#666;">CB Sant Josep Badalona · Notificació automàtica</div></div>';
}

function respostaJson(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
