/** Static page; all data is fetched from /lab/stats.json and rendered with textContent (no HTML injection). */
export const DASHBOARD_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>DeceptionLab</title>
<style>
:root{--bg:#0b1020;--card:#141b30;--fg:#e5e7eb;--mut:#94a3b8;--acc:#38bdf8;--bad:#f87171;--warn:#fbbf24}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,sans-serif}
main{max-width:980px;margin:0 auto;padding:24px 16px}h1{margin:0 0 4px}p.s{color:var(--mut);margin:0 0 20px}
.g{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.c{background:var(--card);border-radius:10px;padding:14px}.c b{display:block;font-size:24px;color:var(--acc)}
h2{font-size:15px;margin:24px 0 8px;color:var(--mut)}table{width:100%;border-collapse:collapse;background:var(--card);border-radius:10px;overflow:hidden}
td,th{padding:8px 10px;text-align:left;border-bottom:1px solid #1f2a48;word-break:break-all}.bars{display:flex;align-items:flex-end;gap:2px;height:80px}
.bars i{flex:1;background:var(--acc);min-height:1px}.HIGH,.CRITICAL{color:var(--bad)}.MEDIUM{color:var(--warn)}
</style></head><body><main>
<h1>DeceptionLab</h1><p class="s">Live, sanitized telemetry from a synthetic honeypot. Unique sources are hashed IPs, not unique attackers.</p>
<div class="g" id="tiles"></div>
<h2>Requests, last 24h</h2><div class="c"><div class="bars" id="bars"></div></div>
<h2>Recent incidents</h2><table id="inc"></table>
<h2>Most targeted endpoints (24h)</h2><table id="paths"></table>
<h2>Most common User-Agents (24h)</h2><table id="uas"></table>
</main><script>
const $=id=>document.getElementById(id);
function row(t,cells,cls){const tr=document.createElement('tr');cells.forEach((v,i)=>{const td=document.createElement(t);td.textContent=v;if(cls&&i===0)td.className=cls;tr.appendChild(td)});return tr}
fetch('/lab/stats.json').then(r=>r.json()).then(d=>{
  const T=d.totals,tiles=[['Total requests',T.requests],['Honeypot triggers',T.honeypot_triggers],['Unique sources',T.unique_sources],['Decoy logins',T.decoy_login_attempts],['Active incidents',T.active_incidents_30m]];
  tiles.forEach(([k,v])=>{const c=document.createElement('div');c.className='c';const b=document.createElement('b');b.textContent=v;c.append(b,k);$('tiles').appendChild(c)});
  const max=Math.max(1,...d.hourly_24h.map(h=>h.requests));
  d.hourly_24h.forEach(h=>{const i=document.createElement('i');i.style.height=(h.requests/max*100)+'%';i.title=new Date(h.hour).toISOString()+': '+h.requests;$('bars').appendChild(i)});
  $('inc').appendChild(row('th',['Ref','Severity','Type','Events','Country','State','GitHub']));
  d.recent_incidents.forEach(r=>$('inc').appendChild(row('td',[r.ref,r.severity,r.classification,r.events,r.country,r.state,r.tracked_on_github?'tracked':'-'])));
  $('paths').appendChild(row('th',['Path','Hits']));d.top_endpoints_24h.forEach(r=>$('paths').appendChild(row('td',[r.path,r.count])));
  $('uas').appendChild(row('th',['User-Agent','Hits']));d.top_user_agents_24h.forEach(r=>$('uas').appendChild(row('td',[r.ua,r.count])));
});
</script></body></html>`;
