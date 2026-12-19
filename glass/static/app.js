/* FounderOS glass surface 1218. Read-only panels + Hermes chat.
   Token: ?t=<token> on first load (stored in a cookie by the gateway flow below),
   every fetch carries the token in the query so the gateway can authorize it. */
(function () {
  var q = new URLSearchParams(location.search);
  var TOKEN = q.get('t') || (document.cookie.match(/(?:^|; )gfs_token=([^;]+)/) || [])[1] || '';
  if (q.get('t')) document.cookie = 'gfs_token=' + encodeURIComponent(q.get('t')) + '; path=/; SameSite=Strict';
  function api(p, opt) {
    var u = p + (p.indexOf('?') >= 0 ? '&' : '?') + 't=' + encodeURIComponent(TOKEN);
    return fetch(u, opt || {}).then(function (r) {
      return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.status); return j; });
    });
  }
  function el(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
  function stat(v, label) { var s = el('div', 'stat'); s.append(el('b', null, String(v == null ? '\u2014' : v)), el('span', null, label)); return s; }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  var money = function (v) { return v == null ? '\u2014' : '$' + Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 }); };

  function loadPS() {
    return api('/api/powersports').then(function (d) {
      var g = document.getElementById('ps-grid'); clear(g);
      var t = d.today || {};
      [['Leads today', t.leads], ['Replies in today', t.replies_in], ['Sent today', t.sent], ['Paid today', t.paid],
       ['Quotes on file', d.quotes_on_file], ['Waiting on us', d.waiting_on_us],
       ['Lanes green', (d.lane_health || {}).green], ['Lanes red', (d.lane_health || {}).red]].forEach(function (x) { g.append(stat(x[1], x[0])); });
      document.getElementById('ps-meta').textContent = (d.client || '') + ' - ' + (d.as_of || '') + ' - ' + (d.note || '');
    });
  }

  function loadClose() {
    return api('/api/close').then(function (d) {
      function fill(id, lane) {
        var g = document.getElementById(id); clear(g);
        [['Created today', lane.created_today], ['Sold today', lane.sold_today],
         ['Open pipeline', lane.pipeline_open], ['Paid total', lane.paid_total]].forEach(function (x) { g.append(stat(x[1], x[0])); });
      }
      fill('close-ps', d.ps || {}); fill('close-rv', d.rv || {});
      document.getElementById('close-meta').textContent = (d.source || '') + ' - ' + (d.as_of || '') + ' - ' + (d.note || '');
    });
  }

  function loadJobs() {
    return api('/api/hermes/jobs').then(function (d) {
      var l = document.getElementById('jobs-list'); clear(l);
      (d.running || []).slice(0, 12).forEach(function (r) {
        var row = el('div', 'row');
        row.append(el('span', 'card', r.card || r.job));
        row.append(el('span', 'lm', [r.lane, String(r.model || '').split(' ')[0], (r.minutes != null ? r.minutes + ' min' : '')].filter(Boolean).join(' - ')));
        l.append(row);
      });
      document.getElementById('jobs-meta').textContent = 'running ' + (d.running_count || 0) + ' / queue ' + (d.queue_len || 0) + ' / cap ' + (d.cap || '?') + ' - ' + (d.as_of || '');
    });
  }

  function loadAds() {
    return api('/api/ads').then(function (d) {
      var g = document.getElementById('ads-grid'); clear(g);
      var m = d.meta || {}, o = d.openrouter || {};
      g.append(stat(money(m.today), 'Meta spend today'));
      g.append(stat(money(m.month_to_date), 'Meta spend month to date'));
      g.append(stat(o.usage_total != null ? money(o.usage_total) : '\u2014', 'OpenRouter usage total'));
      g.append(stat(m.active_ads, 'Active ads'));
      document.getElementById('ads-meta').textContent = (m.as_of ? 'Meta as of ' + m.as_of + ' - ' : '') + (o.note || o.error || '');
    });
  }

  function loadAll() {
    return Promise.all([loadPS().catch(function(){}), loadClose().catch(function(){}), loadJobs().catch(function(){}), loadAds().catch(function(){})]);
  }

  var form = document.getElementById('chat-form');
  function ask(body, wait) {
    return api('/api/hermes/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) {
        if (r.pending && r.ticket) {
          wait.textContent = 'Hermes is working. Checking again in 8s...';
          return new Promise(function (res) { setTimeout(res, 8000); }).then(function () { return ask({ message: 'status', ticket: r.ticket }, wait); });
        }
        return r;
      });
  }
  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var inp = document.getElementById('chat-input');
    var msg = (inp.value || '').trim(); if (!msg) return;
    inp.value = '';
    var log = document.getElementById('chat-log');
    log.append(el('div', 'msg me', msg));
    var wait = el('div', 'msg her', 'Hermes is thinking...'); log.append(wait); log.scrollTop = log.scrollHeight;
    document.getElementById('chat-meta').textContent = '';
    ask({ message: msg }, wait)
      .then(function (r) { wait.textContent = r.reply || r.error || '(no reply)'; document.getElementById('chat-meta').textContent = 'round trip ' + (r.seconds != null ? r.seconds + 's' : ''); })
      .catch(function (e) { wait.className = 'msg her err'; wait.textContent = 'Hermes: ' + e.message; })
      .then(function () { log.scrollTop = log.scrollHeight; });
  });

  document.getElementById('refresh').addEventListener('click', loadAll);
  loadAll();
  setInterval(function () { loadPS().catch(function(){}); loadClose().catch(function(){}); loadJobs().catch(function(){}); loadAds().catch(function(){}); }, 45000);
})();
