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
  // Never let two ticks overlap (a slow run must not double-claim).
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) { Logger.log('tick skipped: another run holds the lock'); return; }
  try {
    var props = PropertiesService.getScriptProperties();
    var api = props.getProperty('RELAY_API');
    var secret = props.getProperty('MAILER_SECRET');
    if (!api || !secret) {
      Logger.log('RELAY_API / MAILER_SECRET not set in Script Properties.');
      return;
    }
    var deadline = Date.now() + 4.5 * 60 * 1000; // stay inside trigger runtime quota
    var quota = 0;
    try { quota = MailApp.getRemainingDailyQuota(); } catch (e) { quota = 0; }
    var claim = relayMailFetch_(api, secret, { action: 'mail_claim', script_quota: quota, mailer_version: 2 });
    if (!claim || !claim.items || !claim.items.length) return;
    for (var i = 0; i < claim.items.length; i++) {
      if (Date.now() > deadline) break;
      var item = claim.items[i];
      var ok = true, err = null;
      try {
        if (!Array.isArray(item.cc_emails)) throw new Error('v2 response missing cc_emails');
        var envelope = {to: item.recipient_email, subject: item.subject, body: item.body};
        if (item.cc_emails.length) envelope.cc = item.cc_emails.join(',');
        MailApp.sendEmail(envelope);
      } catch (e) {
        ok = false; err = String(e && e.message || e);
      }
      // The ack MUST be explicit: a non-2xx ack is an error, never silent.
      var ack = relayMailFetch_(api, secret, { action: 'mail_ack', id: item.id, ok: ok, error: err });
      if (!ack || ack.ok !== true) {
        Logger.log('ACK_ERROR id=' + item.id + ' sent=' + ok + ' ack=' + JSON.stringify(ack));
      }
    }
  } finally {
    lock.releaseLock();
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
