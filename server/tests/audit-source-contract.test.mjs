// Source-contract checks. Not runtime UI checks. Assertions are explicit and are
// meant to catch preview-only state/test fixtures that remain in live build.
import fs from 'node:fs';import path from 'node:path';
const root=path.resolve(process.argv[2]||'.'),out=process.argv[3]||'source-contract-results.json';
const read=x=>fs.readFileSync(path.join(root,x),'utf8');
const app=read('myoa/web/src/App.tsx'), ac=read('myoa/web/src/screens/AttendanceScreens.tsx'), ap=read('myoa/web/src/apiClient.ts'), rp=read('myoa/web/src/screens/ReportsAndAuditScreens.tsx'), imp=read('myoa/web/src/components/ImportCsvXlsx.tsx'), rs=read('myoa/server/src/router.ts'), build=read('myoa/web/build.mjs'), pkg=JSON.parse(read('myoa/web/package.json')), pms=read('myoa/server/windows-sync/MyCiti-Integrated-PMS-Sync.ps1');
const ss=fs.readdirSync(path.join(root,'myoa/web/src/screens')).filter(f=>f.endsWith('.tsx')).map(f=>read('myoa/web/src/screens/'+f)).join('\n');
const web=app+'\n'+ss+'\n'+imp;
const results=[];
function t(area,name,expected,actual,evidence){results.push({id:'S'+String(results.length+1).padStart(2,'0'),area,name,expected,actual,status:JSON.stringify(expected)===JSON.stringify(actual)?'PASS':'FAIL',evidence})}
t('Live GPS','Live shift punch uses actual browser geolocation',true,/navigator\.geolocation\.getCurrentPosition/.test(ac),'AttendanceScreens.tsx commitShift');
t('Live GPS','No fixed hotel coordinates fallback in live punch',false,/testGeo\s*\|\|\s*\{\s*lat:/.test(ac),'AttendanceScreens.tsx:194-197');
t('Live identity','No exposed demo role switch button in live code',true,/!liveMode[^\n]*hdr-test-btn/.test(app),'App.tsx:1036,1595-1614; heuristic requiring explicit guard');
t('Live data','Seed initial state not used unconditionally in live build',false,/useState<AppState>\(\(\) => createInitialState\(\)\)/.test(app),'App.tsx:116');
t('Live data','Current staff uses live UID, not role sample fallback',true,/const meId\s*=.*liveUser/.test(app),'App.tsx:216');
t('Live data','Attendance UI consumes authoritative ledger response',true,/const\s+\w+\s*=\s*await apiClock\(/.test(ac),'AttendanceScreens.tsx:197');
t('Live dates','Attendance not pinned to synthetic date',false,/const todayKl\s*=\s*"2026-12-20"/.test(ac),'AttendanceScreens.tsx:153,560');
for(const [area,route] of [['Rooms','/api/rooms'],['OT','/api/ot'],['Leave','/api/leave'],['Roster','/api/rosters'],['Notifications','/api/notifications'],['Backup','/api/backup'],['Sync','/api/sync'],['Operational reports','/api/reports/operational-hours']]){
 // API client routes alone aren't enough: require a corresponding call in screen/app.
 const escaped=route.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 const direct=new RegExp('["\x27`]+(?:[^"\x27`]*?)'+escaped+'(?:["\x27`/?]|$)').test(web);
 const re=/export async function (api\w+)\([\s\S]*?(?=\nexport (?:async )?function|$)/g;
 let wired=false;for(const m of ap.matchAll(re)){if(m[0].includes('"'+route+'"')||m[0].includes('"'+route+'?')||m[0].includes('"'+route+'/')){if(new RegExp('\\b'+m[1]+'\\s*\\(').test(web))wired=true}}
 t('Wiring',area+' screen makes API call for core route (not only demo state)',true,direct||wired,'App.tsx and all screens + apiClient route '+route);
}
t('Build','Web build lacks developer-only absolute paths',false,/\/workspace\/myciti-combined|\/workspace\/myoa/.test(build),'web/build.mjs');
t('Build','Web package declares dependencies for clean install',true,Boolean(pkg.dependencies?.react&&pkg.devDependencies?.esbuild),'web/package.json');
t('PWA','Service worker registration exists',true,/serviceWorker\.register/.test(web),'App + all screens');
t('Imports','Template change remounts importer',true,/<ImportCsvXlsx key=\{tpl\}/.test(rp),'ReportsAndAuditScreens.tsx');
t('Imports','Duplicate header parse errors handled before committing',true,/parsed\.duplicateHeaders[^\n]*return/.test(imp),'ImportCsvXlsx.tsx');
t('PMS','Windows sender uses matching x-ezee-token header',true,/x-ezee-token/i.test(pms),'MyCiti-Integrated-PMS-Sync.ps1 vs router.ts');
t('PMS','Windows sender emits top-level rooms array',true,/\brooms\s*=\s*(?:@\(|\$)/i.test(pms),'PowerShell script vs ezee-sync.ts');
t('Auth','Session cookie contains Secure flag',true,/myoa_session=.*HttpOnly;[^\n]*Secure/.test(rs),'router.ts login');
t('Auth','Frontend uses HttpOnly session without storing token in localStorage',false,/localStorage\.setItem\(TOKEN_KEY/.test(ap),'apiClient.ts TOKEN_KEY');
t('Wiring','OT creation/approval client functions exist (separate from emergency-end API)',true,/export async function api(?:CreateOt|ApplyOt|DecideOt)/.test(ap),'apiClient.ts; only emergency end-time currently present');
t('Wiring','Leave application/approval client functions exist (separate from balance API)',true,/export async function api(?:ApplyLeave|DecideLeave|ApproveLeave)/.test(ap),'apiClient.ts; only balances currently present');
t('Leave','Leave screen header renamed and EA 1955 subtitle removed',true,app.includes('Leave Application and Status')&&!app.includes('EA 1955 Balances, 2-Step Approvals'),'App.tsx');
t('Leave','Leave cancellation is wired to the server',true,/apiCancelLeave\(/.test(web),'LeaveModuleScreen.tsx');
t('Admin','Labor Law Leave Entitled saved through settings',true,web.includes('apiUpdateSetting("labor_law_leave_entitlements"'),'AdminSettingsWizard.tsx');
fs.writeFileSync(out,JSON.stringify(results,null,2));for(const r of results)console.log(r.status,r.id,r.name,JSON.stringify(r.actual));
console.log('TOTAL',results.length,'PASS',results.filter(r=>r.status==='PASS').length,'FAIL',results.filter(r=>r.status==='FAIL').length);
process.exitCode=results.some(x=>x.status==='FAIL')?1:0;
