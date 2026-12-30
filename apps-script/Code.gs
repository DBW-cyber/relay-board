// Relay Board Mailer — admin Gmail sender for Relay Board (AI-8 Gmail plan)
// Template: contains NO secrets. Each deployment admin copies this file into
// their own Google Apps Script project and sets two Script Properties:
//   RELAY_API      e.g. https://<project>.supabase.co/functions/v1/relay
//   MAILER_SECRET  shared secret also set as a Supabase Edge Function secret
// Then run relayMailSetup() once: it requests MailApp send authorization and
// installs a 1-minute time trigger for relayMailTick().

function relayMailSetup() {
  // Touching MailApp forces the authorization flow for the send scope.
  MailApp.getRemainingDailyQuota();
  // Replace any existing tick triggers so setup is idempotent.
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'relayMailTick') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('relayMailTick').timeBased().everyMinutes(1).create();
  Logger.log('Relay Board Mailer setup complete: 1-minute trigger installed.');
}

function relayMailTick() {
  var props = PropertiesService.getScriptProperties();
  var api = props.getProperty('RELAY_API');
  var secret = props.getProperty('MAILER_SECRET');
  if (!api || !secret) {
    Logger.log('RELAY_API / MAILER_SECRET not set in Script Properties.');
    return;
  }
  var deadline = Date.now() + 4.5 * 60 * 1000; // stay inside trigger runtime quota
  var claim = relayMailFetch_(api, secret, { action: 'mail_claim' });
  if (!claim || !claim.items || !claim.items.length) return;
  for (var i = 0; i < claim.items.length; i++) {
    if (Date.now() > deadline) break;
    var item = claim.items[i];
    var ok = true, err = null;
    try {
      MailApp.sendEmail(item.recipient_email, item.subject, item.body);
    } catch (e) {
      ok = false; err = String(e && e.message || e);
    }
    try {
      relayMailFetch_(api, secret, { action: 'mail_ack', id: item.id, ok: ok, error: err });
    } catch (e2) {
      // Ack lost: the server reaps stale 'sending' rows to needs_check.
      Logger.log('ack failed for ' + item.id + ': ' + e2);
    }
  }
}

function relayMailFetch_(api, secret, payload) {
  var res = UrlFetchApp.fetch(api, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'X-Relay-Mailer-Secret': secret },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code < 200 || code >= 300) {
    Logger.log('Relay API ' + payload.action + ' -> HTTP ' + code);
    return null;
  }
  return JSON.parse(res.getContentText());
}
